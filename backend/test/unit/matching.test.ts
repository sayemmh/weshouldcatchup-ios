import { describe, expect, test } from "vitest";
import {
  afterNotifying,
  canSendOffers,
  clearsAt,
  friendObstacles,
  inOrder,
  isAround,
  nextOfferAt,
  notifiedToday,
  pairObstacles,
  returnsAt,
  rhythmDays,
} from "../../src/domain/matching.js";
import { DAY, HOUR, MINUTE, SECOND, toIso } from "../../src/domain/timing.js";
import { parsePair, parseUser, type Around, type Pair, type User } from "../../src/store/model.js";

const NOW = Date.parse("2026-12-25T17:00:00.000Z");

const user = (id: string, fields: Partial<User> = {}): User => ({
  ...parseUser(id, { fcmToken: `phone-${id}` }),
  ...fields,
});
const pair = (friend: string, fields: Partial<Pair> = {}): Pair => ({
  ...parsePair(`pair-${friend}`, { userA: "me", userB: friend, status: "active" }),
  ...fields,
});
const around = (fields: Partial<Around> = {}): Around => ({
  sessionId: "s",
  startedAt: toIso(NOW - MINUTE),
  endsAt: toIso(NOW + HOUR),
  checkInExpiresAt: null,
  offered: [],
  open: [],
  lastOfferAt: null,
  missedPairIds: [],
  activityToken: null,
  ...fields,
});
const open = (sentAgo: number) => ({
  offerId: `o${sentAgo}`,
  toId: "x",
  sentAt: toIso(NOW - sentAgo),
  closesAt: toIso(NOW - sentAgo + 45 * SECOND),
});
const reasons = (list: { reason: string }[]) => list.map(({ reason }) => reason);

describe("being around", () => {
  test("lasts through the minute after the end time", () => {
    const me = user("me", { around: around({ endsAt: toIso(NOW) }) });
    expect(isAround(me, NOW)).toBe(true);
    expect(isAround(me, NOW + 59 * SECOND)).toBe(true);
    expect(isAround(me, NOW + 60 * SECOND)).toBe(false);
  });

  test("sends no offers after the end time, while asked, or in a call", () => {
    expect(canSendOffers(user("me", { around: around() }), NOW)).toBe(true);
    expect(canSendOffers(user("me", { around: around({ endsAt: toIso(NOW) }) }), NOW)).toBe(false);
    expect(
      canSendOffers(user("me", { around: around({ checkInExpiresAt: toIso(NOW + 1) }) }), NOW),
    ).toBe(false);
    expect(canSendOffers(user("me", { around: around(), currentCallId: "c" }), NOW)).toBe(false);
    expect(canSendOffers(user("me"), NOW)).toBe(false);
  });
});

describe("rule 1: when the next offer goes out", () => {
  test("right away at first, then 15 seconds after the last one", () => {
    expect(nextOfferAt(around(), NOW)).toBe(NOW);
    const sent = around({ lastOfferAt: toIso(NOW - 5 * SECOND), open: [open(5 * SECOND)] });
    expect(nextOfferAt(sent, NOW)).toBe(NOW + 10 * SECOND);
  });

  test("with three open, when the oldest closes", () => {
    const full = around({
      lastOfferAt: toIso(NOW),
      open: [open(30 * SECOND), open(15 * SECOND), open(0)],
    });
    expect(nextOfferAt(full, NOW)).toBe(NOW + 15 * SECOND);
    // One that has run out does not count, even if its timer has not fired yet.
    expect(nextOfferAt(full, NOW + 15 * SECOND)).toBe(NOW + 15 * SECOND);
  });
});

describe("rhythm", () => {
  test("is 30 days, and the longer choice wins", () => {
    expect(rhythmDays(pair("ben"))).toBe(30);
    expect(rhythmDays(pair("ben", { rhythm: { me: 7 } }))).toBe(7);
    expect(rhythmDays(pair("ben", { rhythm: { me: 7, ben: 60 } }))).toBe(60);
    expect(rhythmDays(pair("ben", { rhythm: { me: 0, ben: 0 } }))).toBe(0);
  });

  test("rests a pair until the rhythm has passed", () => {
    expect(returnsAt(pair("ben"), NOW)).toBeNull();
    const talked = pair("ben", { lastCallAt: toIso(NOW - 29 * DAY) });
    expect(returnsAt(talked, NOW)).toBe(NOW + DAY);
    expect(returnsAt(talked, NOW + DAY)).toBeNull();
    expect(returnsAt({ ...talked, rhythm: { me: 0 } }, NOW)).toBeNull();
  });
});

describe("rule 3: always skipped", () => {
  const me = user("me", { around: around({ offered: ["ben"] }) });

  test("for reasons on the pair", () => {
    expect(reasons(pairObstacles(user("me", { around: around() }), pair("ben"), false, NOW))).toEqual([]);
    expect(reasons(pairObstacles(me, pair("ben"), false, NOW))).toEqual(["already_offered"]);
    expect(reasons(pairObstacles(me, pair("cat"), true, NOW))).toEqual(["blocked"]);
    for (const status of ["requested", "declined", "removed", "pending"] as const) {
      expect(reasons(pairObstacles(me, pair("cat", { status }), false, NOW))).toEqual(["not_friends"]);
    }
    const resting = pair("cat", { lastCallAt: toIso(NOW - DAY) });
    expect(pairObstacles(me, resting, false, NOW)).toEqual([
      { reason: "resting", until: NOW + 29 * DAY },
    ]);
  });

  test("for reasons on the friend, even when they are around", () => {
    const base = { around: around() };
    expect(friendObstacles(me, user("cat", base), NOW)).toEqual([]);
    expect(reasons(friendObstacles(me, null, NOW))).toEqual(["gone"]);
    expect(reasons(friendObstacles(me, user("cat", { deletedAt: "x" }), NOW))).toEqual(["gone"]);
    expect(reasons(friendObstacles(me, user("cat", { ...base, fcmToken: null }), NOW))).toEqual(["no_device"]);
    expect(reasons(friendObstacles(me, user("cat", { ...base, currentCallId: "c" }), NOW))).toEqual(["in_call"]);
    const holding = { offerId: "o", fromId: "dan", sentAt: toIso(NOW), closesAt: toIso(NOW + 1) };
    expect(friendObstacles(me, user("cat", { ...base, holding }), NOW)).toEqual([
      { reason: "has_offer", until: NOW + 1 },
    ]);
    expect(friendObstacles(me, user("cat", { ...base, holding }), NOW + 1)).toEqual([]);
  });
});

describe("rule 4: skipped unless around", () => {
  const me = user("me", { around: around() });
  const today = { day: "2026-12-25", count: 4, from: ["dan"] };
  const midnight = Date.parse("2026-12-26T00:00:00Z");
  const quietTimes = [{ startMinute: 16 * 60, endMinute: 18 * 60, days: [5] }];

  test("at their daily limit, notified by you today, or in a quiet time", () => {
    expect(friendObstacles(me, user("cat", { notified: today }), NOW)).toEqual([
      { reason: "daily_limit", until: midnight },
    ]);
    expect(friendObstacles(me, user("cat", { notified: { ...today, count: 1, from: ["me"] } }), NOW)).toEqual([
      { reason: "notified_today", until: midnight },
    ]);
    expect(friendObstacles(me, user("cat", { quietTimes }), NOW)).toEqual([
      { reason: "quiet_time", until: Date.parse("2026-12-25T18:00:00Z") },
    ]);
    expect(friendObstacles(me, user("cat", { dailyLimit: 0 }), NOW)).toEqual([
      { reason: "daily_limit", until: null },
    ]);
  });

  test("none of that applies to someone who is around", () => {
    const friend = user("cat", {
      around: around(),
      dailyLimit: 0,
      quietTimes,
      notified: { ...today, from: ["me"] },
    });
    expect(friendObstacles(me, friend, NOW)).toEqual([]);
  });

  test("today is the recipient's day", () => {
    const tokyo = user("cat", { timezone: "Asia/Tokyo", notified: today });
    // It is already the 26th in Tokyo, so yesterday's count is gone.
    expect(friendObstacles(me, tokyo, NOW)).toEqual([]);
    expect(notifiedToday(tokyo, NOW)).toEqual({ day: "2026-12-26", count: 0, from: [] });
  });

  test("flying west does not hand out a fresh allowance", () => {
    const traveller = user("cat", {
      timezone: "Pacific/Honolulu",
      notified: { day: "2026-12-26", count: 4, from: [] },
    });
    expect(reasons(friendObstacles(me, traveller, NOW))).toEqual(["daily_limit"]);
  });

  test("counts every offer but remembers each sender once", () => {
    let friend = user("cat");
    friend = { ...friend, notified: afterNotifying(friend, "me", NOW) };
    friend = { ...friend, notified: afterNotifying(friend, "me", NOW) };
    expect(friend.notified).toEqual({ day: "2026-12-25", count: 2, from: ["me"] });
  });
});

test("obstacles clear when the last of them does, or never by themselves", () => {
  expect(clearsAt([{ reason: "resting", until: 5 }, { reason: "has_offer", until: 9 }])).toBe(9);
  expect(clearsAt([{ reason: "resting", until: 5 }, { reason: "in_call", until: null }])).toBeNull();
});

test("rule 2: around too, then never talked, then longest since", () => {
  const candidates = [
    { pair: pair("recent", { lastCallAt: toIso(NOW - 40 * DAY) }), friend: user("recent") },
    { pair: pair("old", { lastCallAt: toIso(NOW - 90 * DAY) }), friend: user("old") },
    { pair: pair("new", { acceptedAt: toIso(NOW - DAY) }), friend: user("new") },
    { pair: pair("never", { acceptedAt: toIso(NOW - 9 * DAY) }), friend: user("never") },
    {
      pair: pair("aroundOld", { lastCallAt: toIso(NOW - 31 * DAY) }),
      friend: user("aroundOld", { around: around() }),
    },
    { pair: pair("aroundNew"), friend: user("aroundNew", { around: around() }) },
  ];
  expect(inOrder(candidates, NOW).map(({ friend }) => friend.id)).toEqual([
    "aroundNew",
    "aroundOld",
    "never",
    "new",
    "old",
    "recent",
  ]);
});
