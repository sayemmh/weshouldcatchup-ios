import { DocumentReference, type WriteResult } from "firebase-admin/firestore";
import { describe, expect, test, vi } from "vitest";
import { DAY, HOUR, MINUTE, SECOND, toIso } from "../../src/domain/timing.js";
import { createWorld, START, TICK, type World } from "../support/world.js";

/** Ana is around and Ben has her offer. */
async function anaOffersBen(world: World, ...others: string[]) {
  await world.people("ana", "ben", ...others);
  const pair = await world.friends("ana", "ben", { acceptedAt: toIso(START - 99 * DAY) });
  await world.as("ana").post("/around/start", { durationMinutes: 60 });
  await world.tick();
  const { offerId } = world.notifier.to("ben", "offer")[0]!;
  return { pair, offerId };
}

const accept = (world: World, who: string, offerId: string) =>
  world.as(who).post(`/offers/${offerId}/accept`);

async function connected(world: World) {
  const { pair, offerId } = await anaOffersBen(world);
  const { callId } = (await accept(world, "ben", offerId)).body.call;
  for (const who of ["ben", "ana"]) await world.as(who).post(`/calls/${callId}/joined`);
  return { pair, callId };
}

/** Nobody may be left pointing at a call that is over. */
async function expectFree(world: World, ...ids: string[]) {
  for (const id of ids) expect((await world.user(id)).currentCallId, id).toBeNull();
}

describe("accepting", () => {
  test("puts both in one call and tells the friend who was around", async () => {
    const world = await createWorld();
    const { offerId } = await anaOffersBen(world);
    const { status, body } = await accept(world, "ben", offerId);
    expect(status).toBe(200);
    expect(body.call).toEqual({
      callId: expect.any(String),
      state: "connecting",
      otherUser: { id: "ana", name: "Ana" },
    });
    const { callId } = body.call;
    expect(world.notifier.to("ana", "call_ready")).toMatchObject([
      { callId, fromName: "Ben", expiresAt: toIso(START + MINUTE) },
    ]);
    expect((await world.as("ana").get("/me")).body.call).toEqual({
      callId,
      state: "connecting",
      otherUser: { id: "ben", name: "Ben" },
    });
    // A second tap, or a retry after a lost reply, gets the same call.
    expect((await accept(world, "ben", offerId)).body.call.callId).toBe(callId);
    expect(world.notifier.to("ana", "call_ready")).toHaveLength(1);

    // Two different Agora uids, neither of them 0, and a token for two hours.
    const [a, b] = [
      (await world.as("ana").post(`/calls/${callId}/join`)).body,
      (await world.as("ben").post(`/calls/${callId}/join`)).body,
    ];
    expect(a).toEqual({
      callId,
      agoraChannel: `wscu_${callId}`,
      agoraToken: `agora:wscu_${callId}:1:7200`,
      uid: 1,
      expiresAt: toIso(START + 2 * HOUR),
      otherUser: { id: "ben", name: "Ben" },
    });
    expect(b).toMatchObject({ uid: 2, agoraChannel: a.agoraChannel });
  });

  test("a rule 5 race: two friends accept one person at once", async () => {
    const world = await createWorld();
    const { offerId } = await anaOffersBen(world, "cat");
    await world.friends("ana", "cat");
    await world.run(15 * SECOND);
    const catOffer = world.notifier.to("cat", "offer")[0]!.offerId;

    const replies = await Promise.all([accept(world, "ben", offerId), accept(world, "cat", catOffer)]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
    const loser = replies.find((reply) => reply.status === 409)!;
    expect(loser.body).toEqual({ error: { code: "just_missed", message: expect.any(String) } });
    expect((await world.db.collection("calls").get()).size).toBe(1);
    expect(world.notifier.to("ana", "call_ready")).toHaveLength(1);
  });

  test("both around and tapping each other's offer at once get the same call", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    await world.friends("ana", "ben");
    for (const who of ["ana", "ben"]) {
      await world.as(who).post("/around/start", { durationMinutes: 60 });
    }
    await world.tick();
    const toBen = world.notifier.to("ben", "offer")[0]!.offerId;
    const toAna = world.notifier.to("ana", "offer")[0]!.offerId;
    const [a, b] = await Promise.all([accept(world, "ana", toAna), accept(world, "ben", toBen)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.call.callId).toBe(b.body.call.callId);
    expect((await world.db.collection("calls").get()).size).toBe(1);
    // Neither is left holding an offer.
    for (const who of ["ana", "ben"]) {
      expect(await world.user(who)).toMatchObject({ holding: null, around: { open: [] } });
    }
  });

  test("at the instant an offer runs out, it still connects while the friend is around", async () => {
    const world = await createWorld();
    const { offerId } = await anaOffersBen(world);
    world.clock.time = START + 45 * SECOND;
    const [reply] = await Promise.all([accept(world, "ben", offerId), world.tick()]);
    expect(reply.status).toBe(200);
    expect(await world.user("ben")).toMatchObject({ holding: null });
    expect((await world.user("ana")).around!.open).toEqual([]);
  });

  test("a late tap connects while the friend is still around, and just misses after", async () => {
    const world = await createWorld();
    const { offerId } = await anaOffersBen(world, "cat");
    await world.friends("ana", "cat");
    await world.run(20 * MINUTE);
    expect(world.notifier.to("ben", "offer_closed")).toHaveLength(1);
    expect((await world.as("ben").get("/me")).body.incomingOffers).toEqual([]);
    expect((await accept(world, "ben", offerId)).status).toBe(200);

    // Cat taps too, but Ana is talking now.
    const catOffer = world.notifier.to("cat", "offer")[0]!.offerId;
    expect(await accept(world, "cat", catOffer)).toMatchObject({
      status: 409,
      body: { error: { code: "just_missed" } },
    });
    const { callId } = (await world.as("ben").get("/me")).body.call;
    await world.as("ben").post(`/calls/${callId}/end`);
    await world.as("ana").post("/around/stop");
    expect((await accept(world, "cat", catOffer)).body.error.code).toBe("just_missed");
    expect((await accept(world, "ben", offerId)).body.error.code).toBe("just_missed");
  });

  test("someone already in a call is told so, and their call goes on", async () => {
    const world = await createWorld();
    const { offerId } = await anaOffersBen(world, "cat");
    const pair = await world.friends("ben", "cat");
    await world.as("cat").post("/around/start", { durationMinutes: 60 });
    const talk = await world.as("ben").post(`/friends/${pair}/talk`);
    expect(await accept(world, "ben", offerId)).toMatchObject({
      status: 409,
      body: { error: { code: "already_in_call" } },
    });
    expect((await world.as("ben").get("/me")).body.call.callId).toBe(talk.body.call.callId);
    expect((await world.as("ana").get("/me")).body.call).toBeNull();
  });

  test("stopping closes what is open, for both sides", async () => {
    const world = await createWorld();
    const { offerId } = await anaOffersBen(world);
    expect((await world.as("ana").post("/around/stop")).body).toEqual({ around: null });
    expect(world.notifier.to("ben", "offer_closed")).toMatchObject([{ offerId }]);
    expect(await world.user("ben")).toMatchObject({ holding: null });
    expect(await world.jobs()).toMatchObject([{ type: "friend_free", ref: "ben" }]);
    expect((await accept(world, "ben", offerId)).body.error.code).toBe("just_missed");
    expect((await world.as("ana").post("/around/stop")).status).toBe(200);
  });
});

describe("talking to a friend who shows as around", () => {
  test("works only while they are around and free", async () => {
    const world = await createWorld();
    await world.people("ana", "ben", "cat");
    const pair = await world.friends("ana", "ben");
    const other = await world.friends("ana", "cat");
    const talk = (who: string, id: string) => world.as(who).post(`/friends/${id}/talk`);
    const friend = async (who: string) => (await world.as(who).get("/friends")).body.friends[0];

    expect((await talk("ben", pair)).body.error.code).toBe("just_missed");
    expect(await friend("ben")).toMatchObject({ isAround: false, aroundUntil: null });
    await world.as("ana").post("/around/start", { durationMinutes: 30 });
    expect(await friend("ben")).toMatchObject({
      isAround: true,
      aroundUntil: toIso(START + 30 * MINUTE),
    });
    const reply = await talk("ben", pair);
    expect(reply).toMatchObject({ status: 200, body: { call: { otherUser: { name: "Ana" } } } });
    expect(world.notifier.to("ana", "call_ready")).toHaveLength(1);

    // On a call, she is not there to be tapped.
    expect(await friend("cat")).toMatchObject({ isAround: false });
    expect((await talk("cat", other)).body.error.code).toBe("just_missed");
  });
});

describe("rule 6: what counts as talking", () => {
  test("only a call that both joined", async () => {
    const world = await createWorld();
    const { pair, offerId } = await anaOffersBen(world);
    const { callId } = (await accept(world, "ben", offerId)).body.call;
    const joined = (who: string) => world.as(who).post(`/calls/${callId}/joined`);

    world.clock.time += 10 * SECOND;
    expect((await joined("ben")).body.state).toBe("connecting");
    expect((await joined("ben")).body.state).toBe("connecting"); // twice is still one person
    expect(await world.pair(pair)).toMatchObject({ callCount: 0, lastCallAt: null });

    world.clock.time += 10 * SECOND;
    expect((await joined("ana")).body.state).toBe("connected");
    expect(await world.pair(pair)).toMatchObject({
      callCount: 1,
      lastCallAt: toIso(START + 20 * SECOND),
    });
    await joined("ana"); // rejoining after a drop does not count again
    expect(await world.pair(pair)).toMatchObject({ callCount: 1 });

    world.clock.time += 5 * MINUTE;
    const ended = await world.as("ana").post(`/calls/${callId}/end`);
    expect(ended.body).toEqual({ callId, state: "ended", durationSeconds: 300 });
    world.clock.time += 5 * SECOND;
    expect((await world.as("ben").post(`/calls/${callId}/end`)).body).toEqual(ended.body);

    for (const [me, other] of [["ana", "Ben"], ["ben", "Ana"]] as const) {
      expect((await world.as(me).get("/calls/history")).body.calls).toEqual([
        {
          callId,
          otherUser: { id: other.toLowerCase(), name: other },
          startedAt: toIso(START + 20 * SECOND),
          durationSeconds: 300,
        },
      ]);
    }
  });

  test("a missed call leaves no trace on the pair or in the history", async () => {
    const world = await createWorld();
    const { pair, offerId } = await anaOffersBen(world);
    const { callId } = (await accept(world, "ben", offerId)).body.call;
    await world.as("ben").post(`/calls/${callId}/joined`);
    await world.run(MINUTE);
    expect(await world.call(callId)).toMatchObject({ state: "missed", durationSeconds: 0 });
    expect(await world.pair(pair)).toMatchObject({ callCount: 0, lastCallAt: null });
    expect((await world.as("ben").get("/calls/history")).body.calls).toEqual([]);
    await expectFree(world, "ana", "ben");
    for (const who of ["ana", "ben"]) {
      expect(world.notifier.to(who, "state_changed")).toMatchObject([
        { reason: "call_missed", callId },
      ]);
    }
    // Too late to join it now.
    expect((await world.as("ana").post(`/calls/${callId}/joined`)).body.error.code).toBe("call_over");
    expect((await world.as("ana").post(`/calls/${callId}/join`)).body.error.code).toBe("call_over");
  });

  test("a minute is a minute, even if the timer is a little late", async () => {
    const world = await createWorld();
    const { offerId } = await anaOffersBen(world);
    const { callId } = (await accept(world, "ben", offerId)).body.call;
    await world.as("ben").post(`/calls/${callId}/joined`);
    world.clock.time += MINUTE;
    expect((await world.as("ana").post(`/calls/${callId}/joined`)).body.error.code).toBe("call_over");
  });
});

test("rule 7: a call closes every other offer of either person, and frees those friends", async () => {
  const world = await createWorld();
  await world.people("ana", "ben", "cat", "dan", "eve", "fay");
  await world.friends("ana", "ben", { acceptedAt: toIso(START - 9 * DAY) });
  await world.friends("ana", "cat", { acceptedAt: toIso(START - 8 * DAY) });
  await world.friends("dan", "ana");
  await world.friends("eve", "cat");
  await world.as("ana").post("/around/start", { durationMinutes: 60 });
  await world.tick();
  world.clock.time += 15 * SECOND;
  await world.tick(); // Ana now has offers open to Ben and Cat.
  await world.as("dan").post("/around/start", { durationMinutes: 60 });
  await world.as("eve").post("/around/start", { durationMinutes: 60 });
  await world.tick(); // Dan offers Ana. Eve has to wait for Cat.
  expect(world.notifier.to("ana", "offer")).toMatchObject([{ fromId: "dan" }]);
  expect(world.notifier.to("cat", "offer")).toMatchObject([{ fromId: "ana" }]);

  const { offerId } = world.notifier.to("ben", "offer")[0]!;
  await accept(world, "ben", offerId);
  expect(world.notifier.to("cat", "offer_closed")).toHaveLength(1);
  expect(world.notifier.to("ana", "offer_closed")).toMatchObject([{ fromId: "dan" }]);
  expect((await world.user("dan")).around!.open).toEqual([]);
  expect((await world.offers()).filter((offer) => offer.status === "open")).toEqual([]);
  expect(world.notifier.to("ben", "offer_closed")).toEqual([]);

  // Eve does not wait for the 45 seconds that Cat's offer had left.
  await world.run(2 * TICK);
  expect(world.notifier.to("cat", "offer")).toMatchObject([{ fromId: "ana" }, { fromId: "eve" }]);
});

describe("rule 8: after a call", () => {
  test("whoever has time left is around again, and nobody is offered twice", async () => {
    const world = await createWorld();
    await world.people("ana", "ben", "cat");
    await world.friends("ana", "ben", { acceptedAt: toIso(START - 9 * DAY) });
    await world.friends("ana", "cat");
    await world.as("ana").post("/around/start", { durationMinutes: 60 });
    await world.tick();
    const { offerId } = world.notifier.to("ben", "offer")[0]!;
    const { callId } = (await accept(world, "ben", offerId)).body.call;
    for (const who of ["ben", "ana"]) await world.as(who).post(`/calls/${callId}/joined`);
    for (let i = 0; i < 20; i++) {
      await world.run(30 * SECOND);
      for (const who of ["ben", "ana"]) await world.as(who).post(`/calls/${callId}/heartbeat`);
    }
    expect(world.notifier.to("cat", "offer")).toEqual([]); // nothing goes out during the call
    await world.as("ben").post(`/calls/${callId}/end`);

    const { around } = (await world.as("ana").get("/me")).body;
    expect(around).toMatchObject({ endsAt: toIso(START + HOUR), checkInExpiresAt: null });
    expect((await world.as("ben").get("/me")).body.around).toBeNull();
    await world.run(10 * MINUTE);
    expect(world.notifier.to("cat", "offer")).toHaveLength(1);
    expect(world.notifier.to("ben", "offer")).toHaveLength(1);
  });

  test("whoever tapped is not offered the same friend right after hanging up", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    const pair = await world.friends("ana", "ben", { rhythm: { ana: 0, ben: 0 } });
    await world.as("ana").post("/around/start", { durationMinutes: 60 });
    const { callId } = (await world.as("ben").post(`/friends/${pair}/talk`)).body.call;
    for (const who of ["ben", "ana"]) await world.as(who).post(`/calls/${callId}/joined`);
    await world.as("ben").post(`/calls/${callId}/end`);
    await world.run(5 * MINUTE);
    expect(world.notifier.to("ben", "offer")).toEqual([]);
  });
});

describe("rule 9: nobody can be stuck in a call", () => {
  test("both apps killed mid-call: it ends 90 seconds after the last sign of life", async () => {
    const world = await createWorld();
    const { callId } = await connected(world);
    await world.run(30 * SECOND);
    for (const who of ["ben", "ana"]) {
      expect((await world.as(who).post(`/calls/${callId}/heartbeat`)).body.state).toBe("connected");
    }
    await world.run(89 * SECOND);
    expect((await world.call(callId)).state).toBe("connected");
    await world.run(2 * SECOND);
    expect(await world.call(callId)).toMatchObject({ state: "ended", durationSeconds: 30 });
    await expectFree(world, "ana", "ben");
    expect((await world.as("ana").get("/me")).body).toMatchObject({ call: null, around: {} });
    expect((await world.as("ana").post(`/calls/${callId}/heartbeat`)).body.error.code).toBe("call_over");
  });

  test("one app killed: the call ends too, though the other keeps reporting in", async () => {
    const world = await createWorld();
    const { callId } = await connected(world);
    for (let i = 0; i < 4; i++) {
      await world.run(30 * SECOND);
      await world.as("ana").post(`/calls/${callId}/heartbeat`);
    }
    expect((await world.call(callId)).state).toBe("ended");
    await expectFree(world, "ana", "ben");
  });

  test("a long call with heartbeats is left alone", async () => {
    const world = await createWorld();
    const { callId } = await connected(world);
    for (let i = 0; i < 60; i++) {
      await world.run(30 * SECOND);
      for (const who of ["ben", "ana"]) await world.as(who).post(`/calls/${callId}/heartbeat`);
    }
    expect((await world.call(callId)).state).toBe("connected");
  });

  test("two phones that beat at the same instant do not hold each other up", async () => {
    const world = await createWorld();
    const { callId } = await connected(world);
    const started = performance.now();
    for (let i = 0; i < 20; i++) {
      world.clock.time += 30 * SECOND;
      const beats = await Promise.all(
        ["ana", "ben"].map((who) => world.as(who).post(`/calls/${callId}/heartbeat`)),
      );
      expect(beats.map((beat) => beat.status)).toEqual([200, 200]);
    }
    // As transactions, a single pair of beats took over two seconds on the emulator.
    expect(performance.now() - started).toBeLessThan(2000);
    const now = toIso(world.clock.time);
    expect((await world.call(callId)).lastSeenAt).toEqual({ ana: now, ben: now });
  });

  test("a beat that arrives while the call ends does not bring it back", async () => {
    const world = await createWorld();
    const { callId } = await connected(world);
    world.clock.time += 30 * SECOND;
    // Ben hangs up after Ana's beat has read the call, but before it is written.
    const write = DocumentReference.prototype.update;
    const spy = vi.spyOn(DocumentReference.prototype, "update").mockImplementation(async function (
      this: DocumentReference,
      ...change: unknown[]
    ) {
      await world.as("ben").post(`/calls/${callId}/end`);
      return (write as (...args: unknown[]) => Promise<WriteResult>).apply(this, change);
    });
    expect((await world.as("ana").post(`/calls/${callId}/heartbeat`)).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    expect(await world.call(callId)).toMatchObject({ state: "ended", durationSeconds: 30 });
    await expectFree(world, "ana", "ben");
    expect((await world.as("ana").post(`/calls/${callId}/heartbeat`)).body.error.code).toBe("call_over");
  });

  test("a beat is not lost to a transaction that rewrites the call at the same time", async () => {
    const world = await createWorld();
    const { callId } = await connected(world);
    for (let i = 0; i < 5; i++) {
      world.clock.time += 30 * SECOND;
      // Joining again, as after a dropped connection, rewrites everyone's "last seen".
      const replies = await Promise.all([
        world.as("ben").post(`/calls/${callId}/joined`),
        world.as("ana").post(`/calls/${callId}/heartbeat`),
      ]);
      expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
      const now = toIso(world.clock.time);
      expect((await world.call(callId)).lastSeenAt).toEqual({ ana: now, ben: now });
    }
    await world.run(89 * SECOND);
    expect((await world.call(callId)).state).toBe("connected");
  });

  test("a call id that points nowhere is repaired when the app opens", async () => {
    const world = await createWorld();
    await world.people("ana");
    await world.setUser("ana", { currentCallId: "gone" });
    expect((await world.as("ana").get("/me")).body.call).toBeNull();
    await expectFree(world, "ana");
  });
});

describe("rule 10: when the time is up", () => {
  test("ask, stop sending offers, wait a minute, then turn off", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    await world.as("ana").post("/around/start", { durationMinutes: 15 });
    await world.run(15 * MINUTE);
    const expiresAt = toIso(START + 16 * MINUTE);
    expect(world.notifier.to("ana", "check_in")).toMatchObject([
      { at: START + 15 * MINUTE, expiresAt },
    ]);
    expect((await world.as("ana").get("/me")).body.around.checkInExpiresAt).toBe(expiresAt);

    // A new friend in the last minute is not offered any more.
    await world.friends("ana", "ben");
    await world.as("ben").post("/settings", { dailyLimit: 5 });
    await world.run(59 * SECOND);
    expect(world.notifier.to("ben", "offer")).toEqual([]);
    expect((await world.as("ana").get("/me")).body.around).not.toBeNull();

    await world.run(SECOND);
    expect((await world.as("ana").get("/me")).body.around).toBeNull();
    expect((await world.user("ana")).around).toBeNull();
    expect(world.notifier.to("ana", "check_in")).toHaveLength(1);
    expect(world.notifier.to("ana", "state_changed")).toMatchObject([{ reason: "around_ended" }]);
    expect((await world.as("ana").post("/around/extend", { minutes: 15 })).body.error.code).toBe(
      "not_around",
    );
  });

  test("extending answers the question, and it is asked again at the new end", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    await world.friends("ana", "ben");
    await world.as("ben").post("/settings", { dailyLimit: 0 });
    await world.as("ana").post("/around/start", { durationMinutes: 15 });
    await world.run(15 * MINUTE + 30 * SECOND);
    const { body } = await world.as("ana").post("/around/extend", { minutes: 15 });
    expect(body.around).toMatchObject({
      endsAt: toIso(START + 30 * MINUTE + 30 * SECOND),
      checkInExpiresAt: null,
      openOffers: [],
    });
    // Offers go out again.
    await world.as("ben").post("/settings", { dailyLimit: 4 });
    await world.run(MINUTE);
    expect(world.notifier.to("ben", "offer")).toHaveLength(1);
    await world.run(14 * MINUTE);
    expect(world.notifier.to("ana", "check_in")).toHaveLength(2);
    await world.run(MINUTE + TICK);
    expect((await world.user("ana")).around).toBeNull();
  });

  test("extending early adds to the time left, up to four hours from now", async () => {
    const world = await createWorld();
    await world.people("ana");
    const extend = (minutes: number) => world.as("ana").post("/around/extend", { minutes });
    await world.as("ana").post("/around/start", { durationMinutes: 60 });
    expect((await extend(15)).body.around.endsAt).toBe(toIso(START + 75 * MINUTE));
    expect((await extend(120)).body.around.endsAt).toBe(toIso(START + 195 * MINUTE));
    expect((await extend(240)).body.around.endsAt).toBe(toIso(START + 240 * MINUTE));
    for (const minutes of [0, 14, 241, 15.5, "30"]) {
      expect((await extend(minutes as number)).status).toBe(400);
    }
    await world.run(75 * MINUTE);
    expect(world.notifier.to("ana", "check_in")).toEqual([]);
  });

  test("a friend who taps in the last minute still gets through", async () => {
    const world = await createWorld();
    const { offerId } = await anaOffersBen(world);
    await world.run(HOUR + 30 * SECOND);
    expect((await accept(world, "ben", offerId)).status).toBe(200);
  });

  test("during a call nothing is asked, and being around ends with the call", async () => {
    const world = await createWorld();
    const { callId } = await connected(world);
    for (let i = 0; i < 122; i++) {
      await world.run(30 * SECOND);
      for (const who of ["ben", "ana"]) await world.as(who).post(`/calls/${callId}/heartbeat`);
    }
    expect(world.notifier.to("ana", "check_in")).toEqual([]);
    expect((await world.call(callId)).state).toBe("connected");
    await world.as("ben").post(`/calls/${callId}/end`);
    expect((await world.as("ana").get("/me")).body).toMatchObject({ around: null, call: null });
    await world.run(5 * MINUTE);
    expect(world.notifier.to("ana", "check_in")).toEqual([]);
  });
});
