import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { DAY, MINUTE, SECOND, toIso } from "../../src/domain/timing.js";
import { createWorld, START, type World } from "../support/world.js";

const sha = (number: string) => createHash("sha256").update(number).digest("hex");
const friendsOf = async (world: World, who: string) => (await world.as(who).get("/friends")).body;
const names = (list: { user: { name: string } }[]) => list.map(({ user }) => user.name).sort();

async function invite(world: World, who: string, body: object = {}): Promise<string> {
  const reply = await world.as(who).post("/invites", body);
  expect(reply.status).toBe(200);
  expect(reply.body.url).toBe(`https://weshouldcatchup.app/invite/${reply.body.token}`);
  return reply.body.token as string;
}

describe("personal invites", () => {
  test("make two people friends, once", async () => {
    const world = await createWorld();
    await world.people("ana", "ben", "cat");
    const token = await invite(world, "ana", { name: "Benny\u0000 " });
    expect(token).toMatch(/^[\w-]{24}$/);
    expect((await friendsOf(world, "ana")).invites).toEqual([
      {
        token,
        url: `https://weshouldcatchup.app/invite/${token}`,
        name: "Benny",
        createdAt: toIso(START),
        expiresAt: toIso(START + 60 * DAY),
      },
    ]);
    expect(await world.anyone.get(`/public/invites/${token}`)).toEqual({
      status: 200,
      body: { inviterName: "Ana", kind: "personal" },
    });

    const own = await world.as("ana").post(`/invites/${token}/accept`);
    expect(own.body.error.code).toBe("own_invite");
    const accepted = await world.as("ben").post(`/invites/${token}/accept`);
    expect(accepted.body).toEqual({ status: "friends", catchupId: expect.any(String) });
    expect(world.notifier.to("ana", "invite_accepted")).toMatchObject([{ fromName: "Ben" }]);
    expect(names((await friendsOf(world, "ana")).friends)).toEqual(["Ben"]);
    expect((await friendsOf(world, "ana")).invites).toEqual([]);
    expect(names((await friendsOf(world, "ben")).friends)).toEqual(["Ana"]);

    // Again is fine for Ben, and useless to Cat.
    expect((await world.as("ben").post(`/invites/${token}/accept`)).body).toEqual(accepted.body);
    expect(world.notifier.to("ana", "invite_accepted")).toHaveLength(1);
    expect(await world.as("cat").post(`/invites/${token}/accept`)).toMatchObject({
      status: 410,
      body: { error: { code: "invite_used" } },
    });
    expect((await world.anyone.get(`/public/invites/${token}`)).status).toBe(410);
    // What Ana typed about Ben is gone.
    const stored = (await world.db.collection("invites").doc(token).get()).data();
    expect(stored).toMatchObject({ name: null, phoneKey: null });
  });

  test("work for one person when two accept at once", async () => {
    const world = await createWorld();
    await world.people("ana", "ben", "cat");
    const token = await invite(world, "ana");
    const replies = await Promise.all(
      ["ben", "cat"].map((who) => world.as(who).post(`/invites/${token}/accept`)),
    );
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 410]);
    expect((await friendsOf(world, "ana")).friends).toHaveLength(1);
  });

  test("two people accepting each other's invites at once become friends once", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    const [fromAna, fromBen] = [await invite(world, "ana"), await invite(world, "ben")];
    const replies = await Promise.all([
      world.as("ben").post(`/invites/${fromAna}/accept`),
      world.as("ana").post(`/invites/${fromBen}/accept`),
    ]);
    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    expect((await world.db.collection("catchups").get()).size).toBe(1);
  });

  test("expire after 60 days, and can be cancelled only by the inviter", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    const [old, cancelled] = [await invite(world, "ana"), await invite(world, "ana")];
    expect((await world.as("ben").post(`/invites/${cancelled}/cancel`)).status).toBe(404);
    expect((await world.as("ana").post(`/invites/${cancelled}/cancel`)).status).toBe(200);
    expect((await world.as("ana").post(`/invites/${cancelled}/cancel`)).status).toBe(200);
    expect((await world.as("ben").post(`/invites/${cancelled}/accept`)).status).toBe(404);
    expect((await world.anyone.get(`/public/invites/${cancelled}`)).status).toBe(404);

    world.clock.time += 60 * DAY;
    expect((await friendsOf(world, "ana")).invites).toEqual([]);
    for (const reply of [
      await world.as("ben").post(`/invites/${old}/accept`),
      await world.anyone.get(`/public/invites/${old}`),
    ]) {
      expect(reply).toMatchObject({ status: 410, body: { error: { code: "invite_expired" } } });
    }
  });

  test("addressed to a number are found by whoever verified it", async () => {
    const world = await createWorld();
    await world.people("ana");
    const ben = world.as("ben+15551234567");
    await ben.post("/settings", { displayName: "Ben" });
    const token = await invite(world, "ana", { name: "Benny", phoneHash: sha("+15551234567") });
    expect((await ben.get("/invites/incoming")).body.invites).toEqual([
      {
        token,
        inviterName: "Ana",
        createdAt: toIso(START),
        expiresAt: toIso(START + 60 * DAY),
      },
    ]);
    expect((await world.as("cat+15550000000").get("/invites/incoming")).body.invites).toEqual([]);
    expect((await world.as("cat").get("/invites/incoming")).body.invites).toEqual([]);
    expect((await ben.post("/invites", { phoneHash: sha("+15551234567") })).status).toBe(400);

    // Neither the number nor the hash the app sent is anywhere in the database.
    for (const collection of await world.db.listCollections()) {
      const everything = JSON.stringify((await collection.get()).docs.map((doc) => doc.data()));
      expect(everything).not.toContain("5551234567");
      expect(everything).not.toContain(sha("+15551234567"));
    }
    await ben.post(`/invites/${token}/accept`);
    expect((await ben.get("/invites/incoming")).body.invites).toEqual([]);
  });

  test("a new friend can be offered in a session that is already running", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    await world.as("ana").post("/around/start", { durationMinutes: 60 });
    await world.run(10 * MINUTE);
    await world.as("ben").post(`/invites/${await invite(world, "ana")}/accept`);
    await world.run(3 * SECOND);
    expect(world.notifier.to("ben", "offer")).toHaveLength(1);
  });

  test("are deleted a week after they run out, with the name in them", async () => {
    const world = await createWorld();
    await world.people("ana");
    const personal = await invite(world, "ana", { name: "Benny" });
    const reusable = (await world.as("ana").get("/my-link")).body.token;
    const stored = async (token: string) => (await world.db.collection("invites").doc(token).get()).data();
    expect((await stored(personal))?.purgeAt.toMillis()).toBe(START + 67 * DAY);
    expect(await stored(reusable)).not.toHaveProperty("purgeAt");
  });
});

describe("the reusable link", () => {
  test("asks its owner about every person", async () => {
    const world = await createWorld();
    await world.people("ana", "ben", "cat");
    const link = (await world.as("ana").get("/my-link")).body;
    expect((await world.as("ana").get("/my-link")).body).toEqual(link);
    expect((await world.anyone.get(`/public/invites/${link.token}`)).body).toEqual({
      inviterName: "Ana",
      kind: "reusable",
    });
    const accept = (who: string) => world.as(who).post(`/invites/${link.token}/accept`);
    const asked = await accept("ben");
    expect(asked.body).toEqual({ status: "requested", catchupId: expect.any(String) });
    await accept("ben");
    expect((await accept("cat")).body.status).toBe("requested");
    expect(world.notifier.to("ana", "friend_request").map((push) => push.fromName)).toEqual(["Ben", "Cat"]);

    // Not friends yet: Ben cannot see her, or be offered.
    await world.as("ana").post("/around/start", { durationMinutes: 60 });
    await world.run(MINUTE);
    expect(world.notifier.to("ben", "offer")).toEqual([]);
    const { catchupId } = asked.body;
    expect(await friendsOf(world, "ben")).toMatchObject({
      friends: [],
      requests: [{ catchupId, user: { id: "ana", name: "Ana" }, direction: "outgoing" }],
    });
    expect((await world.as("ben").post(`/friends/${catchupId}/talk`)).status).toBe(404);
    expect((await friendsOf(world, "ana")).requests).toContainEqual({
      catchupId,
      user: { id: "ben", name: "Ben" },
      direction: "incoming",
    });
    expect((await friendsOf(world, "ana")).requests).toHaveLength(2);

    // Ben cannot approve himself.
    expect((await world.as("ben").post(`/requests/${catchupId}/approve`)).status).toBe(404);
    const approved = await world.as("ana").post(`/requests/${catchupId}/approve`);
    expect(approved.body).toEqual({ status: "friends", catchupId });
    expect((await world.as("ana").post(`/requests/${catchupId}/approve`)).status).toBe(200);
    expect(world.notifier.to("ben", "invite_accepted")).toMatchObject([{ fromName: "Ana" }]);
    await world.run(3 * SECOND);
    expect(world.notifier.to("ben", "offer")).toHaveLength(1);
  });

  test("a declined request stays quiet when it is repeated", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    const { token } = (await world.as("ana").get("/my-link")).body;
    const accept = () => world.as("ben").post(`/invites/${token}/accept`);
    const { catchupId } = (await accept()).body;
    expect((await world.as("ana").post(`/requests/${catchupId}/decline`)).status).toBe(200);
    expect((await world.as("ana").post(`/requests/${catchupId}/decline`)).status).toBe(200);
    expect((await accept()).body.status).toBe("requested");
    expect((await friendsOf(world, "ana")).requests).toEqual([]);
    expect(world.notifier.to("ana", "friend_request")).toHaveLength(1);
    world.clock.time += 31 * DAY;
    await accept();
    expect(world.notifier.to("ana", "friend_request")).toHaveLength(2);
  });

  test("stops working when it is reset", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    const { token } = (await world.as("ana").get("/my-link")).body;
    const fresh = (await world.as("ana").post("/my-link/reset")).body.token;
    expect(fresh).not.toBe(token);
    expect((await world.as("ana").get("/my-link")).body.token).toBe(fresh);
    expect((await world.as("ben").post(`/invites/${token}/accept`)).status).toBe(404);
    expect((await world.as("ben").post(`/invites/${fresh}/accept`)).status).toBe(200);
  });
});

describe("contacts", () => {
  test("show who is here, except people who opted out or are blocked", async () => {
    const world = await createWorld();
    const numbers = { ben: "+15550000001", cat: "+15550000002", dan: "+15550000003" };
    for (const [id, number] of Object.entries(numbers)) {
      await world.as(id + number).post("/settings", { displayName: id });
    }
    await world.people("ana");
    await world.as("cat+15550000002").post("/settings", { discoverable: false });
    await world.as("dan").post("/blocks", { userId: "ana" });
    const strangers = Array.from({ length: 200 }, (_, i) => sha(`+1666${i}`));
    const hashes = [...strangers, ...Object.values(numbers).map(sha)];
    expect((await world.as("ana").post("/contacts/match", { hashes })).body).toEqual({
      matches: [{ hash: sha(numbers.ben), userId: "ben", name: "ben" }],
    });

    expect((await world.as("ana").post("/friends/request", { userId: "cat" })).status).toBe(404);
    expect((await world.as("ana").post("/friends/request", { userId: "dan" })).status).toBe(404);
    expect((await world.as("ana").post("/friends/request", { userId: "ana" })).status).toBe(400);
    const asked = await world.as("ana").post("/friends/request", { userId: "ben" });
    expect(asked.body.status).toBe("requested");
    // Ben asking her as well is a yes from both.
    const mutual = await world.as("ben").post("/friends/request", { userId: "ana" });
    expect(mutual.body).toEqual({ status: "friends", catchupId: asked.body.catchupId });
  });
});

describe("removing and blocking", () => {
  test("removing closes an open offer and ends the friendship on both sides", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    const pair = await world.friends("ana", "ben");
    await world.as("ana").post("/around/start", { durationMinutes: 60 });
    await world.tick();
    const { offerId } = world.notifier.to("ben", "offer")[0]!;
    expect((await world.as("ana").post(`/friends/${pair}/remove`)).status).toBe(200);
    expect((await world.as("ben").post(`/friends/${pair}/remove`)).status).toBe(200);
    expect(world.notifier.to("ben", "offer_closed")).toHaveLength(1);
    expect((await world.as("ben").post(`/offers/${offerId}/accept`)).body.error.code).toBe("just_missed");
    expect((await world.as("ben").post(`/friends/${pair}/talk`)).status).toBe(404);
    for (const who of ["ana", "ben"]) expect((await friendsOf(world, who)).friends).toEqual([]);

    // A new invite brings back the same pair with its history.
    const token = await invite(world, "ben");
    expect((await world.as("ana").post(`/invites/${token}/accept`)).body.catchupId).toBe(pair);
  });

  test("a block hides two people from each other everywhere, until the blocker lifts it", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    const pair = await world.friends("ana", "ben");
    await world.as("ana").post("/around/start", { durationMinutes: 60 });
    await world.tick();
    const { offerId } = world.notifier.to("ben", "offer")[0]!;
    const benInvite = await invite(world, "ben");
    const anaLink = (await world.as("ana").get("/my-link")).body.token;

    expect((await world.as("ana").post("/blocks", { userId: "ben" })).status).toBe(200);
    expect(world.notifier.to("ben", "offer_closed")).toMatchObject([{ offerId }]);
    expect((await world.as("ben").post(`/offers/${offerId}/accept`)).body.error.code).toBe("just_missed");
    expect((await world.as("ben").post(`/friends/${pair}/talk`)).status).toBe(404);
    expect((await world.as("ana").post(`/invites/${benInvite}/accept`)).status).toBe(404);
    expect((await world.as("ben").post(`/invites/${anaLink}/accept`)).status).toBe(404);
    expect((await world.as("ben").post("/friends/request", { userId: "ana" })).status).toBe(404);
    for (const who of ["ana", "ben"]) expect((await friendsOf(world, who)).friends).toEqual([]);

    // Ben is not told, and cannot lift it.
    expect((await world.as("ben").get("/blocks")).body.blocks).toEqual([]);
    await world.as("ben").post("/blocks/ana/remove");
    expect((await friendsOf(world, "ben")).friends).toEqual([]);
    expect((await world.as("ana").get("/blocks")).body.blocks).toEqual([
      { id: "ben", name: "Ben", blockedAt: toIso(START) },
    ]);

    // If he blocks her too, both have to lift it.
    await world.as("ben").post("/blocks", { userId: "ana" });
    await world.as("ana").post("/blocks/ben/remove");
    expect((await friendsOf(world, "ana")).friends).toEqual([]);
    await world.as("ben").post("/blocks/ana/remove");
    expect((await friendsOf(world, "ana")).friends).toHaveLength(1);
  });

  test("a block from the first version still counts, and its author can lift it", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    await world.friends("ana", "ben");
    await world.db.collection("blocks").doc("ana_ben").set({
      users: ["ana", "ben"],
      blockerId: "ben",
      blockedId: "ana",
      createdAt: toIso(START - DAY),
    });
    expect((await friendsOf(world, "ana")).friends).toEqual([]);
    await world.as("ana").post("/blocks", { userId: "ben" });
    await world.as("ben").post("/blocks/ana/remove");
    expect((await friendsOf(world, "ana")).friends).toEqual([]);
    await world.as("ana").post("/blocks/ben/remove");
    expect((await friendsOf(world, "ana")).friends).toHaveLength(1);
  });

  test("blocking someone during a call hangs up", async () => {
    const world = await createWorld();
    await world.people("ana", "ben");
    const pair = await world.friends("ana", "ben");
    await world.as("ana").post("/around/start", { durationMinutes: 60 });
    await world.as("ben").post(`/friends/${pair}/talk`);
    await world.as("ana").post("/blocks", { userId: "ben" });
    for (const who of ["ana", "ben"]) {
      expect((await world.as(who).get("/me")).body.call).toBeNull();
    }
    expect(world.notifier.to("ben", "state_changed")).toHaveLength(1);
  });

  test("a report reaches the owner safely, and blocks only if asked", async () => {
    const world = await createWorld();
    await world.people("ana");
    await world.as("ben").post("/settings", { displayName: "<img src=x>" });
    const pair = await world.friends("ana", "ben");
    const report = (body: object) => world.as("ana").post(`/friends/${pair}/report`, body);

    expect((await report({ reason: "Rude", details: "He said\n<script>alert(1)</script>" })).status).toBe(200);
    expect((await friendsOf(world, "ana")).friends).toHaveLength(1);
    const [email] = world.email.sent;
    expect(email).toMatchObject({ to: "owner@example.com", subject: "[WSCU] Someone was reported" });
    expect(email!.html).toContain("He said<br>&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(email!.html).toContain("&lt;img src=x&gt; (ben)");
    expect(email!.html).not.toContain("<script>");
    const [stored] = (await world.db.collection("reports").get()).docs;
    expect(stored!.data()).toMatchObject({
      reporterId: "ana",
      reportedUserId: "ben",
      reason: "Rude",
      status: "pending",
    });

    expect((await report({ reason: "Rude", block: true })).status).toBe(200);
    expect((await friendsOf(world, "ana")).friends).toEqual([]);
    expect((await world.as("ana").get("/blocks")).body.blocks).toHaveLength(1);
    expect((await report({ reason: " " })).status).toBe(400);
    expect((await report({})).status).toBe(400);
  });
});
