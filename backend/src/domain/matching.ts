import { TEST_FRIEND_ID } from "./testFriend.js";
import type { Around, Notified, Pair, User } from "../store/model.js";
import { isQuiet, localTime, nextLocalMidnight, quietEndsAt } from "./localTime.js";
import {
  CHECK_IN_MS,
  DAY,
  DEFAULT_RHYTHM_DAYS,
  MAX_OPEN_OFFERS,
  OFFER_INTERVAL_MS,
  toMs,
} from "./timing.js";

/*
 * Who hears that someone is around, in what order, and when to look again. Everything here is
 * pure: it takes what Firestore holds plus the time, and decides.
 */

// ---------------------------------------------------------------------------
// Being around
// ---------------------------------------------------------------------------

/** When this session turns off if nobody answers. */
export function turnsOffAt(around: Around): number {
  return around.checkInExpiresAt ? toMs(around.checkInExpiresAt) : toMs(around.endsAt) + CHECK_IN_MS;
}

/** Around includes the last minute, while "Still around?" waits for an answer. */
export function isAround(user: User, now: number): user is User & { around: Around } {
  return user.around !== null && now < turnsOffAt(user.around);
}

/** Around, with time left, and not talking: the only state in which offers go out. */
export function canSendOffers(user: User, now: number): user is User & { around: Around } {
  return (
    user.around !== null &&
    user.around.checkInExpiresAt === null &&
    now < toMs(user.around.endsAt) &&
    user.currentCallId === null
  );
}

/** Rule 1: the earliest time the next offer may go out. */
export function nextOfferAt(around: Around, now: number): number {
  const spaced = around.lastOfferAt ? toMs(around.lastOfferAt) + OFFER_INTERVAL_MS : now;
  const stillOpen = around.open.map((offer) => toMs(offer.closesAt)).filter((at) => at > now);
  const slotFrees = stillOpen.length >= MAX_OPEN_OFFERS ? Math.min(...stillOpen) : now;
  return Math.max(now, spaced, slotFrees);
}

// ---------------------------------------------------------------------------
// Rhythm
// ---------------------------------------------------------------------------

/** The longer choice wins. Someone who never chose has not disagreed, so they do not count. */
export function rhythmDays(pair: Pair): number {
  const chosen = [pair.rhythm[pair.userA], pair.rhythm[pair.userB]].filter(
    (days): days is number => days !== undefined,
  );
  return chosen.length > 0 ? Math.max(...chosen) : DEFAULT_RHYTHM_DAYS;
}

/** When a resting pair comes back, or null if they are not resting. */
export function returnsAt(pair: Pair, now: number): number | null {
  if (!pair.lastCallAt) return null;
  const at = toMs(pair.lastCallAt) + rhythmDays(pair) * DAY;
  return at > now ? at : null;
}

// ---------------------------------------------------------------------------
// The recipient's day
// ---------------------------------------------------------------------------

/** Offers this person has received today, on their own clock. */
export function notifiedToday(user: User, now: number): Notified {
  const { day } = localTime(now, user.timezone);
  // Flying west can turn the date back; that must not hand out a fresh allowance.
  if (user.notified && user.notified.day >= day) return user.notified;
  return { day, count: 0, from: [] };
}

export function afterNotifying(user: User, fromId: string, now: number): Notified {
  const today = notifiedToday(user, now);
  return {
    day: today.day,
    count: today.count + 1,
    from: today.from.includes(fromId) ? today.from : [...today.from, fromId],
  };
}

// ---------------------------------------------------------------------------
// Rules 3 and 4: why a friend is skipped
// ---------------------------------------------------------------------------

export type Reason =
  | "not_friends"
  | "blocked"
  | "resting"
  | "already_offered"
  | "gone"
  | "no_device"
  | "in_call"
  | "has_offer"
  | "daily_limit"
  | "quiet_time"
  | "notified_today";

export interface Obstacle {
  reason: Reason;
  /** When time alone clears this, or null if something has to happen first. */
  until: number | null;
}

/** Reasons that need only the pair, checked first to avoid reading people we would skip. */
export function pairObstacles(sender: User, pair: Pair, blocked: boolean, now: number): Obstacle[] {
  const obstacles: Obstacle[] = [];
  const friendId = pair.userA === sender.id ? pair.userB : pair.userA;
  if (pair.status !== "active") obstacles.push({ reason: "not_friends", until: null });
  if (blocked) obstacles.push({ reason: "blocked", until: null });
  if (sender.around?.offered.includes(friendId)) {
    obstacles.push({ reason: "already_offered", until: null });
  }
  const resting = returnsAt(pair, now);
  if (resting !== null) obstacles.push({ reason: "resting", until: resting });
  return obstacles;
}

export function friendObstacles(sender: User, friend: User | null, now: number): Obstacle[] {
  if (!friend || friend.deletedAt) return [{ reason: "gone", until: null }];
  const obstacles: Obstacle[] = [];
  if (!friend.fcmToken) obstacles.push({ reason: "no_device", until: null });
  if (friend.currentCallId) obstacles.push({ reason: "in_call", until: null });
  if (friend.holding && toMs(friend.holding.closesAt) > now) {
    obstacles.push({ reason: "has_offer", until: toMs(friend.holding.closesAt) });
  }
  if (isAround(friend, now) || friend.id === TEST_FRIEND_ID) return obstacles;

  // Rule 4 protects people who have not said they are around.
  const today = notifiedToday(friend, now);
  const tomorrow = () => nextLocalMidnight(now, friend.timezone);
  if (friend.dailyLimit === 0) {
    obstacles.push({ reason: "daily_limit", until: null });
  } else if (today.count >= friend.dailyLimit) {
    obstacles.push({ reason: "daily_limit", until: tomorrow() });
  }
  if (today.from.includes(sender.id)) obstacles.push({ reason: "notified_today", until: tomorrow() });
  if (isQuiet(now, friend.timezone, friend.quietTimes)) {
    obstacles.push({
      reason: "quiet_time",
      until: quietEndsAt(now, friend.timezone, friend.quietTimes),
    });
  }
  return obstacles;
}

/**
 * When every obstacle could be gone. Null means only an event can clear them, and each such
 * event wakes the senders waiting on this friend (see `friend_free` in engine/jobs.ts).
 */
export function clearsAt(obstacles: Obstacle[]): number | null {
  let latest = 0;
  for (const { until } of obstacles) {
    if (until === null) return null;
    latest = Math.max(latest, until);
  }
  return latest;
}

// ---------------------------------------------------------------------------
// Rule 2: order
// ---------------------------------------------------------------------------

export interface Candidate {
  pair: Pair;
  friend: User;
}

/** Friends who are around too, then never talked, then longest since you talked. */
export function inOrder<T extends Candidate>(candidates: T[], now: number): T[] {
  const key = ({ pair, friend }: T): [number, string, string, string] => [
    isAround(friend, now) ? 0 : 1,
    pair.lastCallAt ?? "",
    pair.acceptedAt ?? pair.createdAt ?? "",
    pair.id,
  ];
  return [...candidates].sort((a, b) => {
    const keyA = key(a);
    const keyB = key(b);
    for (let i = 0; i < keyA.length; i++) {
      if (keyA[i]! < keyB[i]!) return -1;
      if (keyA[i]! > keyB[i]!) return 1;
    }
    return 0;
  });
}
