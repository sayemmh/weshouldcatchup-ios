import { expect, onTestFinished, test, vi } from "vitest";
import { TEST_FRIEND_ID as ROBOT } from "../../src/domain/testFriend.js";
import { MINUTE, SECOND } from "../../src/domain/timing.js";
import type { Voice, VoiceCall } from "../../src/services/voice.js";
import { createWorld, type World } from "../support/world.js";

const LINK = "testfriendlink12345678";
/** The test friend acts on its own, and the emulator can take seconds if we act at the same time. */
const soon = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 15_000, interval: 20 });

/** Joins at once and talks until the test says the friend left. */
class FakeVoice implements Voice {
  calls: VoiceCall[] = [];
  leave = () => {};
  broken = false;
  async talk(call: VoiceCall, onJoined: () => void): Promise<void> {
    this.calls.push(call);
    if (this.broken) throw new Error("no voice today");
    onJoined();
    await new Promise<void>((resolve) => (this.leave = resolve));
  }
}

async function meet(): Promise<{ world: World; voice: FakeVoice; waits: number[]; catchupId: string }> {
  const voice = new FakeVoice();
  const waits: number[] = [];
  const world = await createWorld({
    testFriend: { voice, linkToken: LINK, wait: async (ms) => void waits.push(ms) },
  });
  onTestFinished(async () => {
    voice.leave();
    await world.server.testFriend!.idle();
  });
  await world.server.testFriend!.start();
  await world.people("ana");
  expect((await world.as("ana").post(`/invites/${LINK}/accept`)).status).toBe(200);
  const catchupId = await soon(async () => {
    const [friend] = (await world.as("ana").get("/friends")).body.friends;
    expect(friend).toMatchObject({ user: { id: ROBOT, name: "Test friend" } });
    expect((await world.pair(friend.catchupId)).rhythm).toEqual({ [ROBOT]: 0 });
    return friend.catchupId as string;
  });
  world.notifier.clear();
  return { world, voice, waits, catchupId };
}

async function join(world: World, callId: string): Promise<void> {
  await soon(async () => expect((await world.call(callId)).joinedAt[ROBOT]).toBeTruthy());
  await world.as("ana").post(`/calls/${callId}/join`);
  const joined = await world.as("ana").post(`/calls/${callId}/joined`);
  expect(joined.body.state).toBe("connected");
}

test("one person with one phone can try everything", async () => {
  const { world, voice, waits, catchupId } = await meet();

  // I say I'm around, and it answers.
  await world.as("ana").post("/around/start", { durationMinutes: 60 });
  await world.run(3 * SECOND);
  const [ready] = await soon(() => {
    const pushes = world.notifier.to("ana", "call_ready");
    expect(pushes).toHaveLength(1);
    return pushes;
  });
  expect(ready).toMatchObject({ fromId: ROBOT, fromName: "Test friend" });
  expect(waits).toContain(3 * SECOND);
  await join(world, ready!.callId);
  expect(voice.calls).toEqual([
    { channel: `wscu_${ready!.callId}`, token: expect.stringContaining(":2:"), uid: 2, comingBack: true },
  ]);
  world.clock.time += 30 * SECOND;
  await world.as("ana").post(`/calls/${ready!.callId}/end`);
  voice.leave();

  // A minute later I get the notification a friend would cause, and answer that.
  await soon(async () => expect((await world.user(ROBOT)).around).not.toBeNull());
  expect(waits).toContain(MINUTE);
  await world.as("ana").post("/around/stop");
  await world.run(3 * SECOND);
  const [offer] = world.notifier.to("ana", "offer");
  expect(offer).toMatchObject({ fromId: ROBOT, fromName: "Test friend" });
  const { callId } = (await world.as("ana").post(`/offers/${offer!.offerId}/accept`)).body.call;
  await join(world, callId);
  expect(voice.calls[1]).toMatchObject({ uid: 1, comingBack: false });
  await world.as("ana").post(`/calls/${callId}/end`);
  voice.leave();
  await soon(async () => expect((await world.user(ROBOT)).around).toBeNull());

  // That was the end of it: no more notifications, and none of my day is used up.
  world.notifier.clear();
  await world.run(10 * MINUTE);
  expect(world.notifier.pushes.filter((push) => push.type === "offer")).toEqual([]);
  expect((await world.user("ana")).notified).toBeNull();
  expect((await world.pair(catchupId)).callCount).toBe(2);
});

test("answers as often as you like, and only tells the person it talked to", async () => {
  const { world, voice } = await meet();
  await world.people("ben");
  await world.as("ben").post(`/invites/${LINK}/accept`);
  await soon(async () =>
    expect((await world.as("ben").get("/friends")).body.friends).toHaveLength(1),
  );
  for (let round = 1; round <= 5; round++) {
    await world.as("ana").post("/around/start", { durationMinutes: 60 });
    await world.run(3 * SECOND);
    await soon(() => expect(world.notifier.to("ana", "call_ready")).toHaveLength(round));
    const { callId } = world.notifier.to("ana", "call_ready").at(-1)!;
    await join(world, callId);
    await world.as("ana").post(`/calls/${callId}/end`);
    await world.as("ana").post("/around/stop");
    voice.leave();
    await soon(async () => expect((await world.user(ROBOT)).around).not.toBeNull());
    await world.run(5 * MINUTE); // Ana ignores it, and it stops being around.
    await soon(async () => expect((await world.user(ROBOT)).around).toBeNull());
  }
  expect(world.notifier.to("ana", "offer")).toHaveLength(5);
  expect(world.notifier.to("ben", "offer")).toEqual([]);
});

test("a voice that fails ends the call, and the next one works", async () => {
  const { world, voice } = await meet();
  voice.broken = true;
  await world.as("ana").post("/around/start", { durationMinutes: 60 });
  await world.run(3 * SECOND);
  await soon(() =>
    expect(world.notifier.to("ana", "state_changed")).toMatchObject([{ reason: "call_missed" }]),
  );
  expect((await world.user(ROBOT)).currentCallId).toBeNull();
  expect((await world.user(ROBOT)).around).toBeNull(); // It only comes back after a real call.

  voice.broken = false;
  await world.as("ana").post("/around/stop");
  await world.as("ana").post("/around/start", { durationMinutes: 60 });
  await world.run(3 * SECOND);
  await soon(() => expect(voice.calls).toHaveLength(2));
  voice.leave();
});

test("starting again keeps its link and answers whoever asked meanwhile", async () => {
  const world = await createWorld();
  const wait = async () => {};
  const testFriend = { voice: new FakeVoice(), linkToken: LINK, wait };
  await (await world.anotherServer({ testFriend })).testFriend!.start();
  await world.people("ana");
  // This server knows nothing about the test friend, so nobody answers.
  await world.as("ana").post(`/invites/${LINK}/accept`);
  expect((await world.as("ana").get("/friends")).body.friends).toEqual([]);

  await (await world.anotherServer({ testFriend })).testFriend!.start();
  expect((await world.as("ana").get("/friends")).body.friends).toHaveLength(1);

  // A new link replaces the old one.
  const moved = { ...testFriend, linkToken: "anotherlink12345678901" };
  await (await world.anotherServer({ testFriend: moved })).testFriend!.start();
  expect((await world.anyone.get(`/public/invites/${LINK}`)).status).toBe(404);
  expect((await world.anyone.get(`/public/invites/${moved.linkToken}`)).body).toEqual({
    inviterName: "Test friend",
    kind: "reusable",
  });
});
