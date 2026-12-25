import { expect, test } from "vitest";
import { DAY, HOUR, MINUTE, SECOND, toIso, toMs } from "../../src/domain/timing.js";
import { friendObstacles, pairObstacles } from "../../src/domain/matching.js";
import {
  Calls,
  Offers,
  Pairs,
  Users,
  parseCall,
  parseOffer,
  parsePair,
  parseUser,
  type Call,
  type Offer,
  type Pair,
  type User,
} from "../../src/store/model.js";
import { JOBS } from "../../src/store/unit.js";
import { ReadCounter } from "../support/reads.js";
import { createWorld, TICK, type World } from "../support/world.js";

/*
 * 41 people live through a day in which the clocks change in New York. They come around, answer
 * or ignore offers, tap late, talk, lose their connection, block, and sign out. After every tick
 * the rules in docs/REBUILD.md must hold. Offers are checked here from first principles, not
 * with the code under test.
 */

const PEOPLE = 41;
const BEGIN = Date.parse("2026-10-31T10:00:00.000Z");
const END = BEGIN + 26 * HOUR;
const SEED = 20261031;

/** A small seeded generator (mulberry32), so a failure can be repeated. */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (probability: number) => next() < probability,
    between: (low: number, high: number) => low + next() * (high - low),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
  };
}

interface Plan {
  id: string;
  timezone: string;
  dailyLimit: number;
  quiet: { startMinute: number; endMinute: number; days: number[] }[];
}

const localParts = (at: number, timezone: string) => {
  // Deliberately a different route to the local time than the code under test uses.
  const [date, time] = new Date(at).toLocaleString("sv-SE", { timeZone: timezone }).split(" ");
  const [hour, minute] = time!.split(":").map(Number);
  return { date: date!, minute: hour! * 60 + minute!, weekday: new Date(`${date}T12:00:00Z`).getUTCDay() };
};

test("a simulated day with 41 people", async () => {
  const world = await createWorld();
  world.clock.time = BEGIN;
  const { db, clock, notifier } = world;
  const rng = random(SEED);

  // ---------- People and friendships ----------

  const plans: Plan[] = Array.from({ length: PEOPLE }, (_, i) => ({
    id: `p${String(i).padStart(2, "0")}`,
    timezone: rng.pick(["America/New_York", "America/New_York", "America/Los_Angeles", "Europe/London"]),
    dailyLimit: rng.pick([4, 4, 4, 4, 4, 2, 0, 8]),
    quiet: rng.chance(0.35)
      ? [{ startMinute: 22 * 60, endMinute: 8 * 60, days: [0, 1, 2, 3, 4, 5, 6] }]
      : [],
  }));
  const planOf = new Map(plans.map((plan) => [plan.id, plan]));
  for (const { id, timezone, dailyLimit, quiet } of plans) {
    await db.collection(Users.name).doc(id).set({
      displayName: `Person ${id}`,
      fcmToken: rng.chance(0.95) ? `phone-${id}` : null,
      timezone,
      dailyLimit,
      quietTimes: quiet,
    });
  }
  const callCounts = new Map<string, number>();
  const lastTalked = new Map<string, number>();
  let friendships = 0;
  for (let i = 0; i < PEOPLE; i++) {
    for (let j = i + 1; j < PEOPLE; j++) {
      if (!rng.chance(0.2)) continue;
      friendships++;
      const talked = rng.chance(0.4) ? BEGIN - rng.between(1, 90) * DAY : null;
      const id = await world.friends(plans[i]!.id, plans[j]!.id, {
        lastCallAt: talked === null ? null : toIso(talked),
        callCount: 0,
        acceptedAt: toIso(BEGIN - rng.between(1, 200) * DAY),
      });
      callCounts.set(id, 0);
      if (talked !== null) lastTalked.set(id, talked);
    }
  }

  // ---------- What people do ----------

  const agenda: { at: number; act: () => Promise<void> }[] = [];
  const plan = (at: number, act: () => Promise<void>) => {
    agenda.push({ at, act });
    agenda.sort((a, b) => a.at - b.at);
  };
  const blocked = new Set<string>();
  const counts = { sessions: 0, offers: 0, connected: 0, missed: 0, justMissed: 0, dropped: 0, lateTaps: 0 };

  const entered = new Set<string>();
  const enterCall = async (who: string, other: string, callId: string, pairId: string) => {
    if (entered.has(callId)) return; // both tapped, and got the same call
    entered.add(callId);
    plan(clock.time + rng.between(1, 4) * SECOND, async () => {
      await world.as(who).post(`/calls/${callId}/joined`);
    });
    if (rng.chance(0.15)) return; // the friend never opens the notification
    plan(clock.time + rng.between(3, 70) * SECOND, async () => {
      const reply = await world.as(other).post(`/calls/${callId}/joined`);
      if (reply.body.state !== "connected") return;
      counts.connected++;
      callCounts.set(pairId, callCounts.get(pairId)! + 1);
      lastTalked.set(pairId, clock.time);
      const hangUpAt = clock.time + rng.between(1, 25) * MINUTE;
      const dropsAt = rng.chance(0.15) ? clock.time + rng.between(0, 5) * MINUTE : Infinity;
      if (dropsAt < hangUpAt) counts.dropped++;
      const beat = (person: string, at: number) =>
        plan(at, async () => {
          if (at >= dropsAt || at >= hangUpAt) return;
          const alive = await world.as(person).post(`/calls/${callId}/heartbeat`);
          if (alive.status === 200) beat(person, at + 30 * SECOND);
        });
      beat(who, clock.time + 30 * SECOND);
      beat(other, clock.time + 30 * SECOND);
      if (hangUpAt < dropsAt) {
        plan(hangUpAt, async () => void (await world.as(who).post(`/calls/${callId}/end`)));
      }
    });
  };

  const comeAround = async (id: string) => {
    counts.sessions++;
    const durationMinutes = rng.pick([30, 60, 60, 120]);
    expect((await world.as(id).post("/around/start", { durationMinutes })).status).toBe(200);
    if (rng.chance(0.2)) {
      plan(clock.time + rng.between(1, durationMinutes) * MINUTE, async () => {
        await world.as(id).post("/around/stop");
      });
    }
    // Some friends happen to open the app, see them, and tap.
    if (rng.chance(0.3)) {
      plan(clock.time + rng.between(1, 30) * MINUTE, async () => {
        const { friends } = (await world.as(id).get("/friends")).body;
        if (friends.length === 0) return;
        const { user, catchupId } = rng.pick<{ user: { id: string }; catchupId: string }>(friends);
        const reply = await world.as(user.id).post(`/friends/${catchupId}/talk`);
        if (reply.status === 200) await enterCall(user.id, id, reply.body.call.callId, catchupId);
      });
    }
  };

  for (const { id, timezone } of plans) {
    for (let hour = 0; hour < 26; hour++) {
      const at = BEGIN + (hour + rng.between(0, 1)) * HOUR;
      const local = localParts(at, timezone).minute / 60;
      const likely = local >= 17 && local < 23 ? 0.13 : local >= 8 && local < 23 ? 0.05 : 0.004;
      if (rng.chance(likely)) plan(at, () => comeAround(id));
    }
  }
  for (let i = 0; i < 3; i++) {
    plan(BEGIN + rng.between(8, 20) * HOUR, async () => {
      const { id } = rng.pick(plans);
      const { friends } = (await world.as(id).get("/friends")).body;
      if (friends.length === 0) return;
      const { user } = rng.pick<{ user: { id: string } }>(friends);
      await world.as(id).post("/blocks", { userId: user.id });
      blocked.add([id, user.id].sort().join());
    });
    plan(BEGIN + rng.between(8, 20) * HOUR, async () => {
      const { id } = rng.pick(plans);
      await world.as(id).post("/device-token/remove");
      plan(clock.time + HOUR, async () => {
        await world.as(id).post("/device-token", { token: `phone-${id}-again` });
      });
    });
  }

  let seen = 0;
  /** People react to whatever arrived on their phone. */
  const react = async () => {
    for (; seen < notifier.pushes.length; seen++) {
      const push = notifier.pushes[seen]!;
      const { to: id } = push;
      if (push.type === "offer") {
        counts.offers++;
        const around = (await reads.uncounted(() => world.user(id))).around !== null;
        const { offerId, fromId, catchupId } = push;
        if (rng.chance(around ? 0.45 : 0.12)) {
          const delay = rng.chance(0.75) ? rng.between(3, 44) : rng.between(45, 900);
          plan(clock.time + delay * SECOND, async () => {
            if (delay > 45) counts.lateTaps++;
            const reply = await world.as(id).post(`/offers/${offerId}/accept`);
            if (reply.status === 200) await enterCall(id, fromId, reply.body.call.callId, catchupId);
            else counts.justMissed++;
          });
        } else if (rng.chance(0.1)) {
          plan(clock.time + rng.between(3, 40) * SECOND, async () => {
            await world.as(id).post(`/offers/${offerId}/decline`);
          });
        }
      } else if (push.type === "check_in") {
        const answer = rng.between(0, 1);
        if (answer < 0.35) {
          plan(clock.time + rng.between(2, 70) * SECOND, async () => {
            await world.as(id).post("/around/extend", { minutes: rng.pick([15, 30, 60]) });
          });
        } else if (answer < 0.5) {
          plan(clock.time + rng.between(2, 50) * SECOND, async () => {
            await world.as(id).post("/around/stop");
          });
        }
      }
    }
  };

  // ---------- The rules ----------

  const received = new Map<string, { at: number; from: string }[]>();
  const sentIn = new Map<string, { at: number; to: string }[]>();
  const waitingSince = new Map<string, number>();
  let checkedOffers = 0;
  let aroundMs = 0;
  let previousCheck = BEGIN;

  const load = async <T>(
    collection: { name: string; parse: (id: string, data: Record<string, unknown>) => T },
    filter?: [string, "==" | "in", unknown],
  ): Promise<T[]> => {
    const all = db.collection(collection.name);
    const snap = await (filter ? all.where(...filter) : all).get();
    return snap.docs.map((doc) => collection.parse(doc.id, doc.data()));
  };

  /** Rules 2 to 4, for one offer that just went out, from the test's own records. */
  const checkOffer = (offer: Offer, users: Map<string, User>, usersBefore: Map<string, User>) => {
    const at = toMs(offer.sentAt);
    const label = `${offer.fromId} to ${offer.toId} at ${offer.sentAt}`;
    const friend = planOf.get(offer.toId)!;
    expect(toMs(offer.closesAt) - at, label).toBe(45 * SECOND);

    const session = users.get(offer.fromId)?.around ?? usersBefore.get(offer.fromId)?.around;
    expect(session, label).toBeTruthy();
    const inSession = sentIn.get(session!.sessionId) ?? [];
    expect(inSession.some(({ to }) => to === offer.toId), `twice: ${label}`).toBe(false);
    for (const other of inSession) expect(at - other.at, label).toBeGreaterThanOrEqual(15 * SECOND);
    expect(inSession.filter((other) => at - other.at < 45 * SECOND).length, label).toBeLessThan(3);
    sentIn.set(session!.sessionId, [...inSession, { at, to: offer.toId }]);

    expect(blocked.has([offer.fromId, offer.toId].sort().join()), label).toBe(false);
    const talked = lastTalked.get(offer.pairId);
    if (talked !== undefined) expect(at - talked, `resting: ${label}`).toBeGreaterThanOrEqual(30 * DAY);

    const today = localParts(at, friend.timezone);
    const history = received.get(offer.toId) ?? [];
    if (!usersBefore.get(offer.toId)?.around && !users.get(offer.toId)?.around) {
      const sameDay = history.filter((one) => localParts(one.at, friend.timezone).date === today.date);
      expect(sameDay.length, `limit: ${label}`).toBeLessThan(friend.dailyLimit);
      expect(sameDay.some((one) => one.from === offer.fromId), `again today: ${label}`).toBe(false);
      if (friend.quiet.length > 0) {
        expect(today.minute >= 22 * 60 || today.minute < 8 * 60, `quiet: ${label}`).toBe(false);
      }
    }
    received.set(offer.toId, [...history, { at, from: offer.fromId }]);
  };

  let usersBefore = new Map<string, User>();
  const checkEverything = async () => {
    const now = clock.time;
    const [userList, open, calls, pairs, newOffers]: [User[], Offer[], Call[], Pair[], Offer[]] = await Promise.all([
      load({ name: Users.name, parse: parseUser }),
      load({ name: Offers.name, parse: parseOffer }, ["status", "==", "open"]),
      load({ name: Calls.name, parse: parseCall }, ["state", "in", ["connecting", "connected"]]),
      load({ name: Pairs.name, parse: parsePair }),
      load({ name: Offers.name, parse: parseOffer }, ["sentAt", "==", toIso(now)]),
    ]);
    const users = new Map(userList.map((user) => [user.id, user]));
    for (const offer of newOffers) checkOffer(offer, users, usersBefore);
    checkedOffers += newOffers.length;

    // Open offers are exactly what senders list and recipients hold: rules 1, 3 and 7.
    const held = new Set<string>();
    for (const offer of open) {
      const label = `offer ${offer.id} at ${toIso(now)}`;
      expect(now, label).toBeLessThan(toMs(offer.closesAt));
      expect(held.has(offer.toId), label).toBe(false);
      held.add(offer.toId);
      expect(users.get(offer.toId)!.holding?.offerId, label).toBe(offer.id);
      expect(users.get(offer.fromId)!.around?.open.map((o) => o.offerId), label).toContain(offer.id);
      for (const id of [offer.fromId, offer.toId]) expect(users.get(id)!.currentCallId, label).toBeNull();
    }

    const inCall = new Set<string>();
    for (const call of calls) {
      const label = `call ${call.id} at ${toIso(now)}`;
      expect(new Set(call.participants).size, label).toBe(2);
      for (const id of call.participants) {
        expect(inCall.has(id), label).toBe(false); // rule 5
        inCall.add(id);
        expect(users.get(id)!.currentCallId, label).toBe(call.id);
      }
      // Rule 9
      if (call.state === "connecting") expect(now - toMs(call.createdAt), label).toBeLessThan(MINUTE);
      else for (const at of Object.values(call.lastSeenAt)) expect(now - toMs(at), label).toBeLessThan(90 * SECOND);
    }

    for (const user of userList) {
      const label = `${user.id} at ${toIso(now)}`;
      if (user.currentCallId) expect(inCall.has(user.id), label).toBe(true);
      if (user.holding) expect(held.has(user.id), label).toBe(true);
      const { around } = user;
      if (!around) continue;
      aroundMs += now - Math.max(previousCheck, toMs(around.startedAt));
      expect(around.open.length, label).toBeLessThanOrEqual(3);
      expect(around.open.every(({ offerId }) => open.some((offer) => offer.id === offerId)), label).toBe(true);
      // Rule 10
      if (!user.currentCallId && now >= toMs(around.endsAt)) {
        expect(around.checkInExpiresAt, label).not.toBeNull();
        expect(now, label).toBeLessThan(toMs(around.checkInExpiresAt!));
        expect(now - toMs(around.endsAt), label).toBeLessThanOrEqual(MINUTE + TICK);
      }
    }

    // Rule 6
    for (const pair of pairs) expect(pair.callCount, pair.id).toBe(callCounts.get(pair.id));

    // Rule 1, the other half: whoever could be offered is, without anyone polling for it.
    for (const user of userList) {
      const { around } = user;
      const ready =
        around &&
        !around.checkInExpiresAt &&
        now < toMs(around.endsAt) &&
        !user.currentCallId &&
        around.open.length < 3 &&
        (!around.lastOfferAt || now - toMs(around.lastOfferAt) >= 15 * SECOND) &&
        pairs.some((pair) => {
          if (pair.userA !== user.id && pair.userB !== user.id) return false;
          const friendId = pair.userA === user.id ? pair.userB : pair.userA;
          const isBlocked = blocked.has([user.id, friendId].sort().join());
          return (
            pairObstacles(user, pair, isBlocked, now).length === 0 &&
            friendObstacles(user, users.get(friendId)!, now).length === 0
          );
        });
      if (!ready) waitingSince.delete(user.id);
      else if (!waitingSince.has(user.id)) waitingSince.set(user.id, now);
      else {
        const waited = now - waitingSince.get(user.id)!;
        expect(waited, `${user.id} waits at ${toIso(now)}`).toBeLessThanOrEqual(3 * TICK);
      }
    }
    usersBefore = users;
    previousCheck = now;
  };

  // ---------- The day ----------

  const reads = new ReadCounter(db);
  let ticks = 0;
  let readsInTicks = 0;
  for (;;) {
    const next = await reads.uncounted(() => db.collection(JOBS).orderBy("dueAt").limit(1).get());
    const dueAt = next.empty ? Infinity : toMs(next.docs[0]!.get("dueAt") as string);
    const wanted = Math.min(dueAt, agenda[0]?.at ?? Infinity);
    const at = Math.max(
      clock.time + TICK,
      BEGIN + Math.ceil((wanted - BEGIN) / TICK) * TICK,
    );
    if (at > END) break;
    while (agenda[0] && agenda[0].at <= at) {
      const { at: actAt, act } = agenda.shift()!;
      clock.time = Math.max(clock.time, Math.floor(actAt));
      await act();
    }
    clock.time = at;
    const before = reads.total;
    await world.tick();
    readsInTicks += reads.total - before;
    ticks++;
    await reads.uncounted(checkEverything);
    await react();
  }

  // ---------- What it looked like ----------

  expect(checkedOffers).toBe(counts.offers);
  const offerIds = notifier.pushes.flatMap((push) => (push.type === "offer" ? [push.offerId] : []));
  expect(new Set(offerIds).size).toBe(offerIds.length);
  for (const { id } of plans) expect(notifier.to(id, "just_missed").length).toBeLessThanOrEqual(1);
  expect(counts.connected).toBeGreaterThan(10);
  expect(counts.offers).toBeGreaterThan(100);
  const calls = await load({ name: Calls.name, parse: parseCall });
  expect(calls.filter((call) => call.connectedAt).length).toBe(counts.connected);
  counts.missed = calls.filter((call) => call.state === "missed").length;
  await report(world);

  async function report({ notifier: { pushes } }: World) {
    const shown = new Set(["offer", "call_ready", "check_in", "just_missed"]);
    const perPerson = plans
      .map(({ id }) => pushes.filter((push) => push.to === id && shown.has(push.type)).length)
      .sort((a, b) => a - b);
    const perType = new Map<string, number>();
    for (const { type } of pushes) perType.set(type, (perType.get(type) ?? 0) + 1);
    const offersEach = plans.map(({ id }) => received.get(id)?.length ?? 0).sort((a, b) => a - b);
    const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
    const summary = (values: number[]) =>
      `mean ${mean(values).toFixed(1)}, median ${values[values.length >> 1]}, most ${values.at(-1)}`;
    const hours = aroundMs / HOUR;
    process.stdout.write(
      [
        "",
        `Simulated day: ${PEOPLE} people, ${friendships} friendships (${((2 * friendships) / PEOPLE).toFixed(1)} each), ${ticks} busy ticks`,
        `  sessions ${counts.sessions}, around ${hours.toFixed(1)} person-hours`,
        `  offers ${counts.offers}, late taps ${counts.lateTaps}, taps that just missed ${counts.justMissed}`,
        `  calls connected ${counts.connected}, never connected ${counts.missed}, dropped mid-call ${counts.dropped}`,
        `  visible notifications per person: ${summary(perPerson)}`,
        `  offers received per person: ${summary(offersEach)}`,
        `  pushes by type: ${[...perType].map(([type, n]) => `${type} ${n}`).join(", ")}`,
        `  Firestore reads: ${reads.total} (${readsInTicks} in ticks), ${Math.round(reads.total / hours)} per around-hour`,
        `  plus ${(HOUR / TICK).toLocaleString("en")} per hour in total for the timer query, however many people are around`,
        "",
      ].join("\n"),
    );
  }
}, 600_000);
