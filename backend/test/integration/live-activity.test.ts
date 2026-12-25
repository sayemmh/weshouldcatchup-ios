import { expect, test } from "vitest";
import { MINUTE, SECOND, toIso } from "../../src/domain/timing.js";
import { createWorld, START, type World } from "../support/world.js";

const unix = (ms: number) => ms / 1000;

async function anaWithActivity(world: World) {
  await world.people("ana", "ben");
  const pair = await world.friends("ana", "ben");
  await world.as("ana").post("/around/start", { durationMinutes: 30 });
  const stored = await world.as("ana").post("/around/activity-token", { token: "activity-1" });
  expect(stored).toEqual({ status: 200, body: { ok: true } });
  return pair;
}

const activity = (world: World, who = "ana") =>
  world.notifier.to(who, "live_activity").map(({ activityToken, event, state, alert }) => ({
    activityToken,
    event,
    ...state,
    alert,
  }));

test("needs a session, and a new token replaces the old one", async () => {
  const world = await createWorld();
  await world.people("ana");
  const store = (token: string) => world.as("ana").post("/around/activity-token", { token });
  expect((await store("early")).body.error.code).toBe("not_around");
  await world.as("ana").post("/around/start", { durationMinutes: 30 });
  await store("one");
  await store("two");
  await world.as("ana").post("/around/extend", { minutes: 15 });
  expect(activity(world).map(({ activityToken }) => activityToken)).toEqual(["two"]);
  // It belongs to the session, so the next one starts without it.
  await world.as("ana").post("/around/stop");
  await world.as("ana").post("/around/start", { durationMinutes: 30 });
  await world.as("ana").post("/around/extend", { minutes: 15 });
  expect(activity(world)).toHaveLength(2);
});

test("follows a session from extending through a call to the end", async () => {
  const world = await createWorld();
  const pair = await anaWithActivity(world);
  const base = { activityToken: "activity-1", friendName: null, alert: false };

  await world.as("ana").post("/around/extend", { minutes: 15 });
  const endsAt = unix(START + 45 * MINUTE);
  expect(activity(world)).toEqual([{ ...base, event: "update", phase: "around", endsAt }]);

  const { callId } = (await world.as("ben").post(`/friends/${pair}/talk`)).body.call;
  expect(activity(world).at(-1)).toEqual({
    ...base,
    event: "update",
    phase: "talking",
    endsAt,
    friendName: "Ben",
  });
  // Extending during the call keeps showing who it is with.
  await world.as("ana").post("/around/extend", { minutes: 15 });
  const later = unix(START + 60 * MINUTE);
  expect(activity(world).at(-1)).toMatchObject({ phase: "talking", endsAt: later, friendName: "Ben" });

  await world.as("ben").post(`/calls/${callId}/end`);
  expect(activity(world).at(-1)).toEqual({ ...base, event: "update", phase: "around", endsAt: later });

  await world.run(60 * MINUTE);
  expect(activity(world).at(-1)).toEqual({
    ...base,
    event: "update",
    phase: "checkIn",
    endsAt: unix(START + 61 * MINUTE),
    alert: true,
  });
  // The notification with the Extend and Stop buttons still comes as well.
  expect(world.notifier.to("ana", "check_in")).toHaveLength(1);

  await world.run(MINUTE);
  expect(activity(world).at(-1)).toMatchObject({ event: "end", phase: "around", endsAt: later });
  expect(activity(world)).toHaveLength(6);
  expect(activity(world, "ben")).toEqual([]);
});

test("ends however being around ends", async () => {
  const endings: Record<string, (world: World, pair: string) => Promise<unknown>> = {
    stopping: (world) => world.as("ana").post("/around/stop"),
    "signing out": (world) => world.as("ana").post("/device-token/remove"),
    "deleting the account": (world) => world.as("ana").post("/delete-account"),
    "a call that outlasts the time": async (world, pair) => {
      const { callId } = (await world.as("ben").post(`/friends/${pair}/talk`)).body.call;
      for (const who of ["ana", "ben"]) await world.as(who).post(`/calls/${callId}/joined`);
      world.clock.time += 31 * MINUTE;
      await world.as("ben").post(`/calls/${callId}/end`);
    },
  };
  for (const [name, end] of Object.entries(endings)) {
    const world = await createWorld();
    const pair = await anaWithActivity(world);
    await end(world, pair);
    expect(activity(world).at(-1), name).toMatchObject({ event: "end", activityToken: "activity-1" });
    expect(activity(world).filter(({ event }) => event === "end"), name).toHaveLength(1);
  }
});

test("a failing Live Activity push changes nothing else, and a dead token is dropped", async () => {
  const world = await createWorld({ log: false });
  await anaWithActivity(world);
  world.notifier.failing.add("activity-1");
  expect((await world.as("ana").post("/around/extend", { minutes: 15 })).status).toBe(200);
  expect((await world.user("ana")).around!.activityToken).toBe("activity-1");

  world.notifier.failing.clear();
  world.notifier.dead.add("activity-1");
  const reply = await world.as("ana").post("/around/extend", { minutes: 15 });
  expect(reply.body.around.endsAt).toBe(toIso(START + 60 * MINUTE));
  const ana = await world.user("ana");
  expect(ana.around!.activityToken).toBeNull();
  expect(ana.fcmToken).toBe("phone-ana"); // the phone itself is still reachable
});

test("/me lists open offers in both directions", async () => {
  const world = await createWorld();
  await world.people("ana", "ben", "cat");
  await world.friends("ana", "ben", { acceptedAt: toIso(START - MINUTE) });
  await world.friends("ana", "cat");
  const { body } = await world.as("ana").post("/around/start", { durationMinutes: 30 });
  expect(body.around.openOffers).toEqual([]);
  await world.run(15 * SECOND);

  const [first, second] = await world.offers();
  const me = (await world.as("ana").get("/me")).body;
  expect(me.around.openOffers).toEqual([
    {
      offerId: first!.id,
      user: { id: "cat", name: "Cat" },
      sentAt: toIso(START),
      closesAt: toIso(START + 45 * SECOND),
    },
    {
      offerId: second!.id,
      user: { id: "ben", name: "Ben" },
      sentAt: toIso(START + 15 * SECOND),
      closesAt: toIso(START + 60 * SECOND),
    },
  ]);
  expect(me.incomingOffers).toEqual([]);
  expect((await world.as("ben").get("/me")).body).toMatchObject({
    around: null,
    incomingOffers: [
      {
        offerId: second!.id,
        from: { id: "ana", name: "Ana" },
        sentAt: toIso(START + 15 * SECOND),
        closesAt: toIso(START + 60 * SECOND),
        aroundUntil: toIso(START + 30 * MINUTE),
      },
    ],
  });
  // Once an offer has run out it is gone from both, even before its timer fires.
  world.clock.time = START + 45 * SECOND;
  const later = (await world.as("ana").post("/around/extend", { minutes: 15 })).body.around;
  expect(later.openOffers.map((offer: { user: { id: string } }) => offer.user.id)).toEqual(["ben"]);
  expect((await world.as("cat").get("/me")).body.incomingOffers).toEqual([]);
});
