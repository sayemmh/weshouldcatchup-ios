import { describe, expect, inject, test, vi } from "vitest";
import { MINUTE } from "../../src/domain/timing.js";
import { createWorld } from "../support/world.js";

const HASH = "a".repeat(64);

/** Every route that needs sign-in, with a body that passes validation. */
const SIGNED_IN: ["GET" | "POST", string, object?][] = [
  ["GET", "/me"],
  ["POST", "/settings", { displayName: "X" }],
  ["POST", "/device-token", { token: "t" }],
  ["POST", "/device-token/remove"],
  ["POST", "/delete-account"],
  ["POST", "/around/start", { durationMinutes: 30 }],
  ["POST", "/around/extend", { minutes: 30 }],
  ["POST", "/around/stop"],
  ["POST", "/around/activity-token", { token: "t" }],
  ["GET", "/friends"],
  ["POST", "/friends/x/rhythm", { days: 7 }],
  ["POST", "/friends/x/remove"],
  ["POST", "/friends/x/talk"],
  ["POST", "/friends/x/report", { reason: "x", block: true }],
  ["POST", "/friends/request", { userId: "x" }],
  ["POST", "/requests/x/approve"],
  ["POST", "/requests/x/decline"],
  ["POST", "/blocks", { userId: "x" }],
  ["GET", "/blocks"],
  ["POST", "/blocks/x/remove"],
  ["POST", "/offers/x/accept"],
  ["POST", "/offers/x/decline"],
  ["POST", "/calls/x/join"],
  ["POST", "/calls/x/joined"],
  ["POST", "/calls/x/heartbeat"],
  ["POST", "/calls/x/end"],
  ["GET", "/calls/history"],
  ["POST", "/invites", { name: "X", phoneHash: HASH }],
  ["POST", "/invites/x/cancel"],
  ["POST", "/invites/x/accept"],
  ["GET", "/invites/incoming"],
  ["GET", "/my-link"],
  ["POST", "/my-link/reset"],
  ["POST", "/contacts/match", { hashes: [HASH] }],
];

describe("signing in", () => {
  test("is needed for everything but health, waitlist and the public invite page", async () => {
    const world = await createWorld();
    // If a route is added, it has to be added to the list above, and so be tested here.
    const listed = new Set(SIGNED_IN.map(([method, url]) => `${method} ${url.replaceAll(/\/x\b/g, "/:")}`));
    const existing = world.server.app
      .printRoutes({ commonPrefix: false, includeHooks: false })
      .split("\n")
      .filter((line) => line.includes("("));
    const open = 3;
    expect(existing.length).toBe(listed.size + open);

    for (const [method, url, payload] of SIGNED_IN) {
      for (const headers of [{}, { authorization: "Bearer bad" }, { authorization: "ana" }, { authorization: "Bearer anon:ana" }]) {
        const response = await world.server.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
        expect(response.statusCode, `${method} ${url}`).toBe(401);
        expect(response.json()).toEqual({
          error: { code: "unauthorized", message: expect.any(String) },
        });
      }
    }
    expect((await world.db.listCollections()).length).toBe(0);
    expect((await world.anyone.get("/health")).body).toEqual({ status: "ok" });
  });

  test("anonymous accounts work only when that is switched on", async () => {
    const world = await createWorld({ allowAnonymousAuth: true });
    expect((await world.as("anon:sim").get("/me")).status).toBe(200);
  });
});

test("an outsider gets nowhere with someone else's ids", async () => {
  const world = await createWorld();
  await world.people("ana", "ben", "cat", "eve");
  const pair = await world.friends("ana", "ben");
  const requested = await world.friends("ana", "cat", { status: "requested", requestedBy: "cat" });
  const { token } = (await world.as("ana").post("/invites", {})).body;
  await world.as("ana").post("/around/start", { durationMinutes: 60 });
  await world.tick();
  const { offerId } = world.notifier.to("ben", "offer")[0]!;
  const { callId } = (await world.as("ben").post(`/offers/${offerId}/accept`)).body.call;
  await world.as("ben").post("/blocks", { userId: "cat" });
  const before = await snapshot();

  async function snapshot() {
    const all: Record<string, unknown> = {};
    for (const name of ["catchups", "offers", "calls", "invites", "blocks", "reports"]) {
      for (const doc of (await world.db.collection(name).get()).docs) all[doc.ref.path] = doc.data();
    }
    return all;
  }

  for (const [url, body] of [
    [`/friends/${pair}/rhythm`, { days: 0 }],
    [`/friends/${pair}/remove`],
    [`/friends/${pair}/talk`],
    [`/friends/${pair}/report`, { reason: "x", block: true }],
    [`/requests/${requested}/approve`],
    [`/requests/${requested}/decline`],
    [`/offers/${offerId}/accept`],
    [`/offers/${offerId}/decline`],
    [`/calls/${callId}/join`],
    [`/calls/${callId}/joined`],
    [`/calls/${callId}/heartbeat`],
    [`/calls/${callId}/end`],
    [`/invites/${token}/cancel`],
  ] as [string, object?][]) {
    const reply = await world.as("eve").post(url, body);
    // The same answer as for an id that does not exist.
    expect(reply, url).toEqual({
      status: 404,
      body: { error: { code: "not_found", message: expect.any(String) } },
    });
  }
  // The sender cannot answer their own offer either.
  expect((await world.as("ana").post(`/offers/${offerId}/accept`)).status).toBe(404);
  expect((await world.as("eve").post("/blocks/cat/remove")).status).toBe(200);
  expect(await snapshot()).toEqual(before);
  expect((await world.as("eve").get("/calls/history")).body.calls).toEqual([]);
  expect((await world.as("eve").get("/friends")).body).toEqual({ friends: [], invites: [], requests: [] });
});

describe("errors", () => {
  test("have one shape and say nothing about the inside", async () => {
    const world = await createWorld({ log: false });
    await world.people("ana");
    const send = (options: object) =>
      world.server.app.inject({
        method: "POST",
        url: "/settings",
        headers: { authorization: "Bearer ana", "content-type": "application/json" },
        ...options,
      });
    const cases = [
      { response: await send({ payload: "{" }), status: 400, code: "invalid_request" },
      { response: await send({ payload: "[1]" }), status: 400, code: "invalid_request" },
      { response: await send({ payload: '{"__proto__":{"a":1}}' }), status: 400, code: "invalid_request" },
      { response: await send({ payload: `{"displayName":"${"x".repeat(200_000)}"}` }), status: 413, code: "too_large" },
      { response: await send({ url: "/nope", payload: "{}" }), status: 404, code: "not_found" },
      { response: await send({ url: "/friends/..%2Fusers%2Fana/talk", payload: "{}" }), status: 400, code: "invalid_request" },
    ];
    for (const { response, status, code } of cases) {
      expect(response.statusCode, response.body).toBe(status);
      expect(response.json()).toEqual({ error: { code, message: expect.any(String) } });
    }

    vi.spyOn(world.db, "collection").mockImplementation(() => {
      throw new Error("7 PERMISSION_DENIED: projects/secret-project");
    });
    const broken = await send({ payload: "{}" });
    expect(broken.statusCode).toBe(500);
    expect(broken.json()).toEqual({
      error: { code: "internal", message: "Something went wrong. Please try again." },
    });
    vi.restoreAllMocks();
  });

  test("a POST without a body may still say it is JSON", async () => {
    const world = await createWorld();
    await world.people("ana");
    const response = await world.server.app.inject({
      method: "POST",
      url: "/around/stop",
      headers: { authorization: "Bearer ana", "content-type": "application/json" },
      payload: "",
    });
    expect(response.statusCode).toBe(200);
  });
});

test("rate limits: per person where it matters, by the address Cloud Run adds", async () => {
  const world = await createWorld({ rateLimits: true });
  const hashes = [HASH];
  for (let i = 0; i < 10; i++) {
    expect((await world.as("ana").post("/contacts/match", { hashes })).status).toBe(200);
  }
  const limited = await world.as("ana").post("/contacts/match", { hashes });
  expect(limited).toEqual({
    status: 429,
    body: { error: { code: "rate_limited", message: expect.any(String) } },
  });
  expect((await world.as("ben").post("/contacts/match", { hashes })).status).toBe(200);

  const lookUp = (forwarded: string) =>
    world.server.app.inject({ url: "/public/invites/x", headers: { "x-forwarded-for": forwarded } });
  for (let i = 0; i < 60; i++) {
    // Whatever the caller puts in front does not get them a new allowance.
    expect((await lookUp(`10.0.0.${i}, 203.0.113.7`)).statusCode).toBe(404);
  }
  expect((await lookUp("10.9.9.9, 203.0.113.7")).statusCode).toBe(429);
  expect((await lookUp("203.0.113.8")).statusCode).toBe(404);
});

test("browsers may call this only from the website", async () => {
  const world = await createWorld();
  for (const origin of ["https://weshouldcatchup.app", "https://evil.example"]) {
    const response = await world.server.app.inject({ url: "/health", headers: { origin } });
    expect(response.headers["access-control-allow-origin"]).toBe("https://weshouldcatchup.app");
  }
});

test("logs hold no names, numbers, tokens or emails", async () => {
  const lines: string[] = [];
  const world = await createWorld({ log: { level: "trace", stream: { write: (line) => lines.push(line) } } });
  const ana = world.as("ana+15551234567");
  await ana.post("/settings", { displayName: "Anastasia" });
  await world.people("ben");
  await ana.post("/device-token", { token: "device-secret-1" });
  const pair = await world.friends("ana", "ben");
  const { token } = (await ana.post("/invites", { name: "Grandma" })).body;
  await world.anyone.get(`/public/invites/${token}`);
  await world.anyone.get(`/nothing/${token}`);
  await world.anyone.post("/waitlist-signup", { email: "someone@example.com", comment: "Hello there" });
  await ana.post("/around/start", { durationMinutes: 30 });
  await ana.post("/around/activity-token", { token: "activity-secret-1" });
  world.notifier.failing.add("device-secret-1");
  world.notifier.dead.add("activity-secret-1");
  await world.as("ben").post(`/friends/${pair}/talk`);
  await ana.post(`/friends/${pair}/report`, { reason: "Rude words", details: "Private details" });
  await ana.get("/me");
  await world.as("bad-token-value").get("/me");
  await world.run(MINUTE);

  const log = lines.join("\n");
  expect(lines.length).toBeGreaterThan(20);
  expect(log).toContain('"route":"/public/invites/:token"');
  expect(log).not.toMatch(
    /Anastasia|Ben\b|Grandma|5551234567|secret|someone@|Hello there|bad-token|Rude|Private|agora:/,
  );
  expect(log).not.toContain(token);
});

describe("the waitlist", () => {
  test("stores a signup once, tells the owner, and cannot be read", async () => {
    const world = await createWorld();
    const signUp = (body: object) => world.anyone.post("/waitlist-signup", body);
    expect(await signUp({ email: " Me@Example.com ", wantTestFlight: true, comment: "<b>hi</b>" })).toEqual({
      status: 200,
      body: { success: true },
    });
    expect((await signUp({ email: "me@example.com" })).body).toEqual({
      duplicate: true,
      message: "Already signed up",
    });
    expect(world.email.sent).toHaveLength(1);
    expect(world.email.sent[0]!.html).toContain("&lt;b&gt;hi&lt;/b&gt;");
    // The website shows these strings as they are, so this route keeps its old error shape.
    expect(await signUp({})).toEqual({ status: 400, body: { error: "Email is required" } });
    expect(await signUp({ email: "nope" })).toEqual({ status: 400, body: { error: "Invalid email" } });

    for (const url of ["/waitlist-signup", "/waitlist", "/waitlist-signups", "/signups"]) {
      expect((await world.as("ana").get(url)).status).toBe(404);
    }
  });
});

test("Firestore itself refuses the app and everyone else", async () => {
  const world = await createWorld();
  await world.people("ana");
  const project = (world.db as unknown as { projectId: string }).projectId;
  const documents = `http://${inject("firestoreHost")}/v1/projects/${project}/databases/(default)/documents`;
  const read = await fetch(`${documents}/users/ana`);
  expect(read.status).toBe(403);
  const write = await fetch(`${documents}/users/ana`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ fields: { displayName: { stringValue: "x" } } }),
  });
  expect(write.status).toBe(403);
});
