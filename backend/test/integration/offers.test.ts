import { describe, expect, test } from "vitest";
import { DAY, HOUR, MINUTE, SECOND, toIso } from "../../src/domain/timing.js";
import { createWorld, START, TICK, type World } from "../support/world.js";

const start = (world: World, id: string, minutes = 60) =>
  world.as(id).post("/around/start", { durationMinutes: minutes });

/** [who, seconds after the start] for every offer sent so far. */
const offersSent = (world: World) =>
  world.notifier.pushes.flatMap((push) =>
    push.type === "offer" ? [[push.to, (push.at - START) / SECOND]] : [],
  );

describe("rule 1: pacing", () => {
  test("one every 15 seconds, three open at most, each open for 45 seconds", async () => {
    const world = await createWorld();
    const friends = ["ben", "cat", "dan", "eve", "fay"];
    await world.people("ana", ...friends);
    for (const [i, friend] of friends.entries()) {
      await world.friends("ana", friend, { acceptedAt: toIso(START - (10 - i) * DAY) });
    }

    await start(world, "ana");
    for (let t = 0; t <= 3 * MINUTE; t += TICK) {
      world.clock.time = START + t;
      await world.tick();
      const { around } = (await world.as("ana").get("/me")).body;
      expect(around.openOffers.length).toBeLessThanOrEqual(3);
    }

    expect(offersSent(world)).toEqual([
      ["ben", 0],
      ["cat", 15],
      ["dan", 30],
      ["eve", 45], // as Ben's closes
      ["fay", 60],
    ]);
    for (const friend of friends) {
      const [offer] = world.notifier.to(friend, "offer");
      const [closed] = world.notifier.to(friend, "offer_closed");
      expect(Date.parse(offer!.closesAt) - offer!.at).toBe(45 * SECOND);
      expect(closed).toMatchObject({ offerId: offer!.offerId, at: offer!.at + 45 * SECOND });
    }
    // Nobody left to ask, so nothing keeps running except the end of the session.
    expect((await world.jobs()).map((job) => job.type)).toEqual(["around_end"]);
  });

  test("a decline frees the slot early, but the 15 seconds still hold", async () => {
    const world = await createWorld();
    await world.people("ana", "ben", "cat", "dan", "eve");
    for (const [i, friend] of ["ben", "cat", "dan", "eve"].entries()) {
      await world.friends("ana", friend, { acceptedAt: toIso(START - (10 - i) * DAY) });
    }
    await start(world, "ana");
    await world.run(30 * SECOND);
    const { offerId } = world.notifier.to("ben", "offer")[0]!;
    expect((await world.as("ben").post(`/offers/${offerId}/decline`)).status).toBe(200);
    expect((await world.as("ben").post(`/offers/${offerId}/decline`)).status).toBe(200);
    await world.run(15 * SECOND);
    expect(offersSent(world).at(-1)).toEqual(["eve", 45]);
    // The app that declined does not need to be told.
    expect(world.notifier.to("ben", "offer_closed")).toEqual([]);
  });
});

describe("rule 2: order", () => {
  test("around too, never talked, then longest since you talked", async () => {
    const world = await createWorld();
    await world.people("ana", "recent", "old", "never", "around");
    await world.friends("ana", "recent", { lastCallAt: toIso(START - 40 * DAY), callCount: 1 });
    await world.friends("ana", "old", { lastCallAt: toIso(START - 90 * DAY), callCount: 1 });
    await world.friends("ana", "never");
    await world.friends("ana", "around", { lastCallAt: toIso(START - 31 * DAY), callCount: 1 });
    await start(world, "around");
    await world.setUser("ana", { fcmToken: null }); // so that only Ana sends
    await start(world, "ana");
    await world.run(MINUTE);
    expect(offersSent(world).map(([who]) => who)).toEqual(["around", "never", "old", "recent"]);
  });
});

describe("rule 3: always skipped", () => {
  test("blocked, removed, pending, resting, without a device, or already offered", async () => {
    const world = await createWorld();
    await world.people("ana", "blocked", "blocker", "removed", "asked", "resting", "yes");
    await world.as("tokenless").post("/settings", { displayName: "No phone" });
    for (const friend of ["blocked", "blocker", "tokenless", "yes"]) await world.friends("ana", friend);
    await world.friends("ana", "removed", { status: "removed" });
    await world.friends("ana", "asked", { status: "requested", requestedBy: "asked" });
    await world.friends("ana", "resting", { lastCallAt: toIso(START - 5 * DAY), callCount: 1 });
    await world.as("ana").post("/blocks", { userId: "blocked" });
    await world.as("blocker").post("/blocks", { userId: "ana" });

    await start(world, "ana", 30);
    await world.run(20 * MINUTE);
    expect(offersSent(world)).toEqual([["yes", 0]]);
  });

  test("in a call, or holding someone else's offer until it closes", async () => {
    const world = await createWorld();
    await world.people("ana", "ben", "cat", "dan", "eve");
    await world.friends("ana", "ben");
    await world.friends("cat", "ben");
    await world.friends("ana", "dan");
    await world.friends("dan", "eve");
    // Dan and Eve are talking.
    await start(world, "eve");
    const talk = await world.as("dan").post(`/friends/${await world.friends("dan", "eve")}/talk`);
    expect(talk.status).toBe(200);
    // Cat asked Ben a moment before Ana came around.
    await start(world, "cat");
    await world.tick();
    world.clock.time += TICK;
    await start(world, "ana");
    await world.run(40 * SECOND);
    expect(offersSent(world)).toEqual([["ben", 0]]);

    // Ana's turn comes the moment Cat's offer runs out.
    await world.run(5 * SECOND);
    expect(world.notifier.to("ben", "offer")).toMatchObject([
      { fromId: "cat" },
      { fromId: "ana", at: START + 45 * SECOND },
    ]);

    // Dan becomes free when the call ends, and Ana hears about it without polling.
    await world.as("dan").post(`/calls/${talk.body.call.callId}/end`);
    await world.run(6 * SECOND + 15 * SECOND);
    expect(world.notifier.to("dan", "offer")).toMatchObject([{ fromId: "ana" }]);
  });

  test("nobody is offered twice in one session, even after coming around", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    await world.friends("ana", "ben");
    await start(world, "ana");
    await world.run(5 * MINUTE);
    expect(world.notifier.to("ben", "offer")).toHaveLength(1);
    await start(world, "ben");
    await world.run(5 * MINUTE);
    expect(world.notifier.to("ben", "offer")).toHaveLength(1);
    // But now Ben is around, so Ana hears from him.
    expect(world.notifier.to("ana", "offer")).toHaveLength(1);
    // Starting again while still around keeps the same session.
    await start(world, "ana");
    await world.run(5 * MINUTE);
    expect(world.notifier.to("ben", "offer")).toHaveLength(1);
  });
});

describe("rule 4: people who are not around", () => {
  test("hear at most their daily limit, across all friends", async () => {
    const world = await createWorld();
    const senders = ["a1", "a2", "a3", "a4", "a5", "a6"];
    await world.people("ben", ...senders);
    for (const sender of senders) {
      await world.friends(sender, "ben");
      await start(world, sender, 15);
    }
    await world.run(10 * MINUTE);
    expect(world.notifier.to("ben", "offer")).toHaveLength(4);

    // Raising the limit takes effect for whoever is still waiting.
    await world.as("ben").post("/settings", { dailyLimit: 5 });
    await world.run(2 * MINUTE);
    expect(world.notifier.to("ben", "offer")).toHaveLength(5);

    // Coming around lifts it.
    await start(world, "ben", 15);
    await world.run(MINUTE);
    expect(world.notifier.to("ben", "offer")).toHaveLength(6);
  });

  test("a limit of zero means never, unless around", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    await world.friends("ana", "ben");
    await world.as("ben").post("/settings", { dailyLimit: 0 });
    await start(world, "ana");
    await world.run(30 * MINUTE);
    expect(world.notifier.to("ben", "offer")).toHaveLength(0);
    await start(world, "ben");
    await world.run(9 * SECOND);
    expect(world.notifier.to("ben", "offer")).toHaveLength(1);
  });

  test("hear from the same friend once a day, on their own calendar", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    await world.friends("ana", "ben");
    // 17:00 UTC is 22:30 in Kolkata, so midnight there is an hour and a half away.
    await world.as("ben").post("/settings", { timezone: "Asia/Kolkata" });
    await start(world, "ana", 30);
    await world.run(5 * MINUTE);
    expect(world.notifier.to("ben", "offer")).toHaveLength(1);
    await world.as("ana").post("/around/stop");

    await start(world, "ana", 240);
    await world.run(80 * MINUTE);
    expect(world.notifier.to("ben", "offer")).toHaveLength(1);
    await world.run(6 * MINUTE);
    expect(world.notifier.to("ben", "offer")).toMatchObject([
      {},
      { at: Date.parse("2026-12-25T18:30:00Z") },
    ]);
  });

  test("the daily count starts over at local midnight", async () => {
    const world = await createWorld();
    await world.people("ben", "ana", "cat");
    await world.friends("ana", "ben");
    await world.friends("cat", "ben");
    await world.as("ben").post("/settings", { timezone: "Asia/Kolkata", dailyLimit: 1 });
    await start(world, "ana", 30);
    await world.run(MINUTE);
    await start(world, "cat", 240);
    await world.run(80 * MINUTE);
    expect(world.notifier.to("ben", "offer")).toHaveLength(1);
    await world.run(10 * MINUTE);
    expect(world.notifier.to("ben", "offer")).toMatchObject([
      { fromId: "ana" },
      { fromId: "cat", at: Date.parse("2026-12-25T18:30:00Z") },
    ]);
  });

  test("hear nothing in their quiet times, and get the offer when those end", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    await world.friends("ana", "ben");
    // Quiet from 11pm Thursday until 5:30pm on Friday, across midnight.
    await world.as("ben").post("/settings", {
      quietTimes: [{ startMinute: 23 * 60, endMinute: 17 * 60 + 30, days: [4] }],
    });
    await start(world, "ana", 120);
    await world.run(29 * MINUTE);
    expect(world.notifier.to("ben", "offer")).toHaveLength(0);
    await world.run(2 * MINUTE);
    expect(world.notifier.to("ben", "offer")).toMatchObject([
      { at: Date.parse("2026-12-25T17:30:00Z") },
    ]);
  });
});

describe("people the old app left half set up", () => {
  test("a push token saved before the name still makes you reachable", async () => {
    const world = await createWorld();
    await world.people("ana");
    // The first thing Ben's app ever sends is his token.
    expect((await world.as("ben").post("/device-token", { token: "phone-ben" })).status).toBe(200);
    // And Cat's document predates every new field.
    await world.db.collection("users").doc("cat").set({
      fcmToken: "phone-cat",
      status: "live",
      liveTTL: null,
      displayName: "Cat",
    });
    await world.friends("ana", "ben");
    await world.db.collection("catchups").doc("legacy").set({
      userA: "cat",
      userB: "ana",
      status: "active",
      caughtUp: true,
      lastCallAt: toIso(START - 200 * DAY),
    });
    await start(world, "ana");
    await world.run(30 * SECOND);
    expect(offersSent(world)).toEqual([
      ["ben", 0],
      ["cat", 15],
    ]);
    expect((await world.as("ben").get("/me")).body.user).toEqual({
      id: "ben",
      displayName: null,
      dailyLimit: 4,
      quietTimes: [],
      timezone: "UTC",
      lastDurationMinutes: 60,
      discoverable: true,
    });
    const { offerId } = world.notifier.to("ben", "offer")[0]!;
    await world.as("ben").post(`/offers/${offerId}/accept`);
    expect(world.notifier.to("ana", "call_ready")).toMatchObject([{ fromName: "A friend" }]);
  });
});

test("documents from the previous version, as they are in production", async () => {
  const world = await createWorld();
  const { db } = world;
  const user = (displayName: string, status: string) => ({
    phone: "+15551234567",
    displayName,
    fcmToken: `phone-${displayName.toLowerCase()}`,
    status,
    liveSince: toIso(START - 90 * DAY),
    liveTTL: null,
    queueOrder: ["pair-1"],
    resumeAroundAfterCall: true,
    createdAt: toIso(START - 100 * DAY),
    updatedAt: toIso(START - 90 * DAY),
  });
  // Left "live" and "in a call" for good when the old server went away.
  await db.collection("users").doc("ana").set(user("Ana", "live"));
  await db.collection("users").doc("ben").set(user("Ben", "in_call"));
  const pair = { userA: "ana", removedBy: null, createdAt: toIso(START - 95 * DAY) };
  await db.collection("catchups").doc("pair-1").set({
    ...pair,
    userB: "ben",
    status: "active",
    invitedName: "Benny",
    acceptedAt: toIso(START - 94 * DAY),
    lastCallAt: toIso(START - 90 * DAY),
    callCount: 2,
    caughtUp: true,
    recatchRequestedBy: "ben",
  });
  await db.collection("catchups").doc("never-answered").set({
    ...pair,
    userB: "",
    status: "pending",
    invitedName: "Grandma",
    acceptedAt: null,
    lastCallAt: null,
    callCount: 0,
  });
  await db.collection("calls").doc("old-call").set({
    catchupId: "pair-1",
    participants: ["ana", "ben"],
    agoraChannel: "wscu_old",
    startedAt: toIso(START - 90 * DAY),
    endedAt: null,
    duration: null,
  });

  const ana = world.as("ana");
  expect((await ana.get("/me")).body).toMatchObject({ around: null, call: null });
  expect((await ana.get("/friends")).body).toMatchObject({
    friends: [
      {
        catchupId: "pair-1",
        user: { id: "ben", name: "Ben" },
        lastTalkedAt: toIso(START - 90 * DAY),
        callCount: 2,
        rhythmDays: 30,
        returnsAt: null,
      },
    ],
    invites: [],
    requests: [],
  });
  expect((await ana.get("/calls/history")).body.calls).toEqual([]);
  expect((await ana.post("/calls/old-call/join")).body.error.code).toBe("call_over");
  expect((await world.as("ben").post("/invites/never-answered/accept")).status).toBe(404);

  await start(world, "ana");
  await world.tick();
  expect(offersSent(world)).toEqual([["ben", 0]]);

  await ana.post("/delete-account");
  for (const name of ["users", "catchups", "calls"]) {
    for (const doc of (await db.collection(name).get()).docs) {
      expect(doc.id).not.toBe("ana");
      expect(JSON.stringify(doc.data())).not.toMatch(/"ana"|Grandma|Benny/);
    }
  }
});

describe("two friends who missed each other", () => {
  test("hear about it when they stop, once a week at most", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    const id = await world.friends("ana", "ben");
    await start(world, "ana", 15);
    await start(world, "ben", 15);
    await world.run(5 * MINUTE);
    await world.as("ana").post("/around/stop");
    expect(world.notifier.to("ana", "just_missed")).toMatchObject([{ catchupId: id, fromName: "Ben" }]);
    await world.run(20 * MINUTE); // Ben's time runs out.
    expect(world.notifier.to("ben", "just_missed")).toHaveLength(1);

    const again = async () => {
      await start(world, "ana", 15);
      await start(world, "ben", 15);
      await world.run(20 * MINUTE);
    };
    await again();
    expect(world.notifier.to("ana", "just_missed")).toHaveLength(1);
    world.clock.time += 7 * DAY;
    await again();
    expect(world.notifier.to("ana", "just_missed")).toHaveLength(2);
  });

  test("not if only one was around, if they talked after all, or in a quiet time", async () => {
    const world = await createWorld();
    await world.people("ana", "ben", "cat", "dan");
    await world.friends("ana", "ben");
    await start(world, "ana", 15);
    await world.run(20 * MINUTE);
    expect(world.notifier.to("ana", "just_missed")).toEqual([]);

    const pair = await world.friends("cat", "dan");
    await start(world, "cat", 30);
    await start(world, "dan", 30);
    await world.run(MINUTE);
    const { callId } = (await world.as("dan").post(`/friends/${pair}/talk`)).body.call;
    for (const who of ["cat", "dan"]) await world.as(who).post(`/calls/${callId}/joined`);
    await world.as("dan").post(`/calls/${callId}/end`);
    await world.as("cat").post("/around/stop");
    expect(world.notifier.to("cat", "just_missed")).toEqual([]);

    await world.as("ana").post("/settings", {
      quietTimes: [{ startMinute: 0, endMinute: 0, days: [0, 1, 2, 3, 4, 5, 6] }],
    });
    await start(world, "ana", 15);
    await start(world, "ben", 15);
    await world.run(20 * MINUTE);
    expect(world.notifier.to("ana", "just_missed")).toEqual([]);
    expect(world.notifier.to("ben", "just_missed")).toHaveLength(1);
  });
});

test("rhythm: friends come back by themselves, and a change counts right away", async () => {
  const world = await createWorld();
  await world.people("ana", "ben");
  const id = await world.friends("ana", "ben", { lastCallAt: toIso(START - 10 * DAY), callCount: 1 });
  await start(world, "ana", 240);
  await world.run(HOUR);
  expect(world.notifier.to("ben", "offer")).toHaveLength(0);

  const [friend] = (await world.as("ana").get("/friends")).body.friends;
  expect(friend).toMatchObject({ rhythmDays: 30, returnsAt: toIso(START + 20 * DAY) });
  expect((await world.as("ben").post(`/friends/${id}/rhythm`, { days: 14 })).body).toMatchObject({
    rhythmDays: 14,
    returnsAt: toIso(START + 4 * DAY),
  });
  await world.as("ana").post(`/friends/${id}/rhythm`, { days: 0 });
  await world.run(MINUTE);
  expect(world.notifier.to("ben", "offer")).toHaveLength(0); // Ben's longer choice wins.
  await world.as("ben").post(`/friends/${id}/rhythm`, { days: 0 });
  await world.run(3 * SECOND);
  expect(world.notifier.to("ben", "offer")).toHaveLength(1);
});
