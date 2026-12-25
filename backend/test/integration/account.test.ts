import { describe, expect, test } from "vitest";
import { MINUTE, SECOND } from "../../src/domain/timing.js";
import { createWorld, type World } from "../support/world.js";

async function talking(world: World) {
  await world.people("ana", "ben");
  const pair = await world.friends("ana", "ben");
  await world.as("ana").post("/around/start", { durationMinutes: 60 });
  const { callId } = (await world.as("ben").post(`/friends/${pair}/talk`)).body.call;
  for (const who of ["ana", "ben"]) await world.as(who).post(`/calls/${callId}/joined`);
  return { pair, callId };
}

describe("settings", () => {
  test("are kept, tidied and bounded", async () => {
    const world = await createWorld();
    const save = (body: object) => world.as("ana").post("/settings", body);
    const quietTimes = [{ startMinute: 1320, endMinute: 420, days: [0, 6] }];
    const saved = await save({
      displayName: "  Ana\u0007 María ",
      dailyLimit: 0,
      quietTimes,
      timezone: "America/Los_Angeles",
      discoverable: false,
      isAdmin: true,
    });
    const user = {
      id: "ana",
      displayName: "Ana María",
      dailyLimit: 0,
      quietTimes,
      timezone: "America/Los_Angeles",
      lastDurationMinutes: 60,
      discoverable: false,
    };
    expect(saved).toEqual({ status: 200, body: { user } });
    expect((await world.as("ana").get("/me")).body).toEqual({
      user,
      around: null,
      call: null,
      incomingOffers: [],
    });
    expect((await world.db.collection("users").doc("ana").get()).get("isAdmin")).toBeUndefined();

    for (const body of [
      { displayName: "" },
      { displayName: " \n " },
      { displayName: "x".repeat(41) },
      { displayName: 5 },
      { dailyLimit: 21 },
      { dailyLimit: -1 },
      { dailyLimit: 2.5 },
      { timezone: "Mars/Olympus" },
      { quietTimes: [{ startMinute: 1440, endMinute: 0, days: [1] }] },
      { quietTimes: [{ startMinute: 0, endMinute: 60, days: [7] }] },
      { quietTimes: [{ startMinute: 0, endMinute: 60, days: [] }] },
      { quietTimes: [{ startMinute: 0, endMinute: 60 }] },
      { quietTimes: Array(21).fill(quietTimes[0]) },
    ]) {
      const reply = await save(body);
      expect(reply, JSON.stringify(body)).toMatchObject({
        status: 400,
        body: { error: { code: "invalid_request", message: expect.any(String) } },
      });
    }
    expect((await world.as("ana").get("/me")).body.user).toEqual(user);
  });

  test("the last duration is remembered", async () => {
    const world = await createWorld();
    await world.people("ana");
    for (const durationMinutes of [14, 241, 30.5]) {
      expect((await world.as("ana").post("/around/start", { durationMinutes })).status).toBe(400);
    }
    await world.as("ana").post("/around/start", { durationMinutes: 45 });
    expect((await world.as("ana").get("/me")).body.user.lastDurationMinutes).toBe(45);
  });
});

describe("devices", () => {
  test("a phone belongs to whoever signed in last", async () => {
    const world = await createWorld();
    await world.people("ana");
    await world.as("ben").post("/device-token", { token: "phone-ana" });
    expect((await world.user("ana")).fcmToken).toBeNull();
    expect((await world.user("ben")).fcmToken).toBe("phone-ana");
  });

  test("signing out on an old phone leaves the new one alone", async () => {
    const world = await createWorld();
    await world.people("ana");
    await world.as("ana").post("/device-token", { token: "new-phone" });
    await world.as("ana").post("/around/start", { durationMinutes: 60 });
    await world.as("ana").post("/device-token/remove", { token: "phone-ana" });
    expect(await world.user("ana")).toMatchObject({ fcmToken: "new-phone", around: {} });
    await world.as("ana").post("/device-token/remove", { token: "new-phone" });
    expect(await world.user("ana")).toMatchObject({ fcmToken: null, around: null });
  });

  test("signing out ends being around and lets go of an open offer", async () => {
    const world = await createWorld();
    await world.people("ana", "ben", "cat");
    await world.friends("ana", "ben");
    const pair = await world.friends("ben", "cat");
    await world.as("ana").post("/around/start", { durationMinutes: 60 });
    await world.as("cat").post("/around/start", { durationMinutes: 60 });
    await world.run(3 * SECOND);
    await world.as("ben").post("/around/start", { durationMinutes: 60 });
    const [held] = world.notifier.to("ben", "offer");
    expect(held).toBeDefined();

    expect((await world.as("ben").post("/device-token/remove")).status).toBe(200);
    expect(await world.user("ben")).toMatchObject({ fcmToken: null, around: null, holding: null });
    const sender = await world.user(held!.fromId);
    expect(sender.around!.open).toEqual([]);
    world.notifier.clear();
    await world.run(5 * MINUTE);
    expect(world.notifier.pushes.filter((push) => push.to === "ben")).toEqual([]);
    expect((await world.as("cat").post(`/friends/${pair}/talk`)).body.error.code).toBe("just_missed");

    // Signing in again makes Ben reachable for whoever is still waiting.
    await world.as("ben").post("/device-token", { token: "phone-ben-2" });
    await world.run(15 * SECOND);
    expect(world.notifier.to("ben", "offer")).toHaveLength(1);
  });
});

describe("deleting an account", () => {
  test("frees the other person and leaves nothing of them behind", async () => {
    const world = await createWorld();
    const ana = world.as("ana+15551234567");
    await ana.post("/settings", { displayName: "Anastasia" });
    const { pair, callId } = await talking(world);
    await world.people("cat", "dan");
    await world.friends("ana", "cat");
    await world.as("ana").post(`/friends/${pair}/report`, { reason: "Rude", details: "About Ben" });
    await world.as("ben").post(`/friends/${pair}/report`, { reason: "Rude", details: "About Ana" });
    await world.as("dan").post("/blocks", { userId: "ana" });
    await world.as("cat").post("/around/start", { durationMinutes: 60 });
    await world.as("ana").get("/my-link");
    await world.as("ana").post("/invites", { name: "Someone" });
    const { token } = (await world.as("cat").post("/invites", { name: "Annie" })).body;
    await world.as("ana").post(`/invites/${token}/accept`);
    await world.db.collection("catchups").add({
      userA: "ana",
      userB: "",
      status: "pending",
      invitedName: "Grandma",
    });
    await world.as("ben").post("/settings", { displayName: "Ben" });

    expect((await ana.post("/delete-account")).status).toBe(200);

    expect(await world.user("ben")).toMatchObject({ currentCallId: null });
    expect(world.notifier.to("ben", "state_changed")).toMatchObject([{ callId, reason: "call_ended" }]);
    const history = (await world.as("ben").get("/calls/history")).body.calls;
    expect(history).toMatchObject([{ callId, otherUser: { id: "", name: "Deleted account" } }]);
    expect((await world.as("ben").get("/friends")).body.friends).toEqual([]);

    await world.run(5 * MINUTE);
    for (const collection of await world.db.listCollections()) {
      for (const doc of (await collection.get()).docs) {
        const everything = `${doc.ref.path} ${JSON.stringify(doc.data())}`;
        expect(everything).not.toMatch(/\bana\b|ana_|_ana|Anastasia|About Ana|Grandma|phone-ana|Annie/);
        expect(everything).not.toContain(pair);
      }
    }
    expect(world.auth.deleted.has("ana")).toBe(true);
    // The old token is still valid for a while, but must not bring the account back.
    expect((await ana.get("/me")).status).toBe(401);
    expect((await ana.post("/device-token", { token: "phone-ana" })).status).toBe(401);
    expect((await world.db.collection("users").doc("ana").get()).exists).toBe(false);
  });

  test("closes an open offer in both directions", async () => {
    const world = await createWorld();
    await world.people("ana", "ben", "cat");
    await world.friends("ana", "ben");
    await world.friends("cat", "ana");
    for (const who of ["ana", "cat"]) await world.as(who).post("/around/start", { durationMinutes: 60 });
    await world.run(15 * SECOND);
    const { offerId } = world.notifier.to("ben", "offer")[0]!;
    expect((await world.user("cat")).around!.open).toHaveLength(1);
    await world.as("ana").post("/delete-account");
    expect(world.notifier.to("ben", "offer_closed")).toMatchObject([{ offerId }]);
    expect(await world.user("ben")).toMatchObject({ holding: null });
    expect(await world.user("cat")).toMatchObject({ around: { open: [], offered: [] } });
    expect((await world.as("ben").post(`/offers/${offerId}/accept`)).status).toBe(404);
  });

  test("is finished later when it is cut short", async () => {
    const world = await createWorld({ log: false });
    await world.people("ana", "ben");
    const pair = await world.friends("ana", "ben");
    world.auth.failDelete = true;
    expect((await world.as("ana").post("/delete-account")).status).toBe(200);
    // Not gone yet, but nobody can reach her and she cannot come back halfway.
    expect((await world.as("ana").get("/me")).status).toBe(401);
    expect((await world.as("ben").post(`/friends/${pair}/talk`)).status).toBe(404);
    world.auth.failDelete = false;
    await world.run(2 * MINUTE);
    expect(world.auth.deleted.has("ana")).toBe(true);
    expect((await world.db.collection("users").doc("ana").get()).exists).toBe(false);
    expect(await world.jobs()).toEqual([]);
  });
});
