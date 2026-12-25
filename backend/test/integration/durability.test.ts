import { expect, test, vi } from "vitest";
import { DAY, HOUR, MINUTE, SECOND, toIso } from "../../src/domain/timing.js";
import type { Push } from "../../src/services/push.js";
import { createWorld, START, TICK, type World } from "../support/world.js";

/** Rule 11: everything lives in Firestore. */

const start = (world: World, id: string, minutes = 60) =>
  world.as(id).post("/around/start", { durationMinutes: minutes });

const keyOf = (push: Push): string =>
  [push.type, push.to, "offerId" in push ? push.offerId : ""].join(" ");

test("a restart in the middle of a session changes nothing", async () => {
  const world = await createWorld();
  const friends = ["ben", "cat", "dan", "eve"];
  await world.people("ana", ...friends);
  for (const [i, friend] of friends.entries()) {
    await world.friends("ana", friend, { acceptedAt: toIso(START - (10 - i) * DAY) });
  }
  await start(world, "ana", 15);
  await world.run(16 * SECOND);
  expect(world.notifier.pushes.filter((push) => push.type === "offer")).toHaveLength(2);
  await world.server.app.close();

  // The next server knows only what is in the database. It takes over from here.
  const next = await world.anotherServer();
  for (let t = 18 * SECOND; t <= 17 * MINUTE; t += TICK) {
    world.clock.time = START + t;
    await next.tick();
  }
  await next.idle();
  const seconds = (type: Push["type"]) =>
    world.notifier.pushes
      .filter((push) => push.type === type)
      .map((push) => [push.to, (push.at - START) / SECOND]);
  expect(seconds("offer")).toEqual([
    ["ben", 0],
    ["cat", 15],
    ["dan", 30],
    ["eve", 45],
  ]);
  expect(seconds("offer_closed")).toEqual([
    ["ben", 45],
    ["cat", 60],
    ["dan", 75],
    ["eve", 90],
  ]);
  expect(seconds("check_in")).toEqual([["ana", 15 * 60]]);
  expect((await world.user("ana")).around).toBeNull();
});

test("a server that was down at the end time does not ask in the middle of the night", async () => {
  const world = await createWorld();
  await world.people("ana", "ben");
  await world.friends("ana", "ben");
  await start(world, "ana", 60);
  await world.tick();
  world.clock.time += 5 * HOUR;
  // Nobody can reach her even before the first tick.
  expect((await world.as("ben").get("/friends")).body.friends[0].isAround).toBe(false);
  await world.tick();
  expect(world.notifier.to("ana", "check_in")).toEqual([]);
  expect((await world.user("ana")).around).toBeNull();
});

test("two instances ticking at the same time send nothing twice", async () => {
  const world = await createWorld({ jobsAtOnce: 8 });
  const other = await world.anotherServer();
  await world.people("ana", "ben", "cat", "dan");
  for (const friend of ["ben", "cat", "dan"]) await world.friends("ana", friend);
  await world.friends("ben", "cat");
  await start(world, "ana", 15);
  await start(world, "ben", 15);

  const tickBoth = () => Promise.all([world.server.tick(), other.tick(), other.tick()]);
  for (const t of [0, 3, 15, 18, 30, 45, 48, 60, 63, 75, 90, 105, 900, 960]) {
    world.clock.time = START + t * SECOND;
    await tickBoth();
  }
  await Promise.all([world.server.idle(), other.idle()]);

  const keys = world.notifier.pushes.map(keyOf);
  expect(keys.length).toBeGreaterThan(12);
  expect(new Set(keys).size).toBe(keys.length);
  const offers = await world.offers();
  expect(new Set(offers.map(({ fromId, toId }) => `${fromId}>${toId}`)).size).toBe(offers.length);
  for (const who of ["ana", "ben"]) {
    const sent = offers.filter((offer) => offer.fromId === who).map((offer) => Date.parse(offer.sentAt));
    for (let i = 1; i < sent.length; i++) {
      expect(sent[i]! - sent[i - 1]!).toBeGreaterThanOrEqual(15 * SECOND);
    }
    expect((await world.user(who)).around).toBeNull();
  }
}, 180_000);

test("ticking again at the same moment does nothing", async () => {
  const world = await createWorld();
  await world.people("ana", "ben");
  await world.friends("ana", "ben");
  await start(world, "ana");
  await world.tick();
  const before = world.notifier.pushes.length;
  await world.tick();
  await world.tick();
  expect(world.notifier.pushes).toHaveLength(before);
});

test("two friends coming around at once never both hold the same person", async () => {
  const world = await createWorld({ jobsAtOnce: 8 });
  await world.people("ana", "ben", "cat");
  await world.friends("ana", "cat");
  await world.friends("ben", "cat");
  await Promise.all([start(world, "ana"), start(world, "ben")]);
  await world.tick();
  expect(world.notifier.to("cat", "offer")).toHaveLength(1);
  await world.run(MINUTE);
  expect(world.notifier.to("cat", "offer").map((push) => push.at - START)).toEqual([0, 45 * SECOND]);
});

test("a job that fails is tried again and does not hold up the others", async () => {
  const world = await createWorld({ log: false });
  await world.people("ana", "ben");
  await world.friends("ana", "ben");
  await world.db.collection("jobs").doc("strange").set({
    type: "from_a_newer_version",
    ref: "x",
    dueAt: toIso(START - HOUR),
    nonce: "n",
    attempts: 0,
  });
  await start(world, "ana");
  await world.tick();
  expect(world.notifier.to("ben", "offer")).toHaveLength(1);
  const strange = () => world.db.collection("jobs").doc("strange").get();
  expect((await strange()).data()).toMatchObject({ attempts: 1, dueAt: toIso(START + 3 * SECOND) });
  await world.run(HOUR);
  expect((await strange()).get("attempts")).toBeGreaterThan(5);
});

test("a push that fails never fails the request, and a dead token is dropped", async () => {
  const world = await createWorld({ log: false });
  await world.people("ana", "ben");
  const pair = await world.friends("ana", "ben");
  await start(world, "ana");

  world.notifier.failing.add("phone-ana");
  const talk = await world.as("ben").post(`/friends/${pair}/talk`);
  expect(talk.status).toBe(200);
  expect((await world.as("ana").get("/me")).body.call.callId).toBe(talk.body.call.callId);
  expect((await world.user("ana")).fcmToken).toBe("phone-ana"); // a glitch is not a dead token
  await world.as("ben").post(`/calls/${talk.body.call.callId}/end`);

  // Removing a friend sends the other one a silent refresh.
  world.notifier.dead.add("phone-ben");
  await world.as("ana").post(`/friends/${pair}/remove`);
  expect((await world.user("ben")).fcmToken).toBeNull();
});

test("a new token that arrives while the old one is found dead survives", async () => {
  const world = await createWorld();
  await world.people("ana", "ben");
  const pair = await world.friends("ana", "ben");
  vi.spyOn(world.notifier, "send").mockImplementation(async () => {
    await world.setUser("ben", { fcmToken: "phone-ben-2" });
    return "dead_token";
  });
  await world.as("ana").post(`/friends/${pair}/remove`);
  expect((await world.user("ben")).fcmToken).toBe("phone-ben-2");
});

test("a slow push service does not slow down requests", async () => {
  const world = await createWorld();
  await world.people("ana", "ben");
  const pair = await world.friends("ana", "ben");
  await start(world, "ana");
  let release = () => {};
  vi.spyOn(world.notifier, "send").mockImplementation(
    () => new Promise((resolve) => (release = () => resolve("sent"))),
  );
  const response = await world.server.app.inject({
    method: "POST",
    url: `/friends/${pair}/talk`,
    headers: { authorization: "Bearer ben" },
  });
  expect(response.statusCode).toBe(200);
  release();
});
