import { randomBytes } from "node:crypto";
import { transact, type Context } from "../context.js";
import { AppError, badRequest, notFound } from "../errors.js";
import { isQuiet } from "../domain/localTime.js";
import {
  DECLINED_REQUEST_COOLDOWN_MS,
  PERSONAL_INVITE_TTL_MS,
  toIso,
  toMs,
} from "../domain/timing.js";
import {
  Blocks,
  Invites,
  Pairs,
  Users,
  isInPair,
  otherIn,
  type Invite,
  type Pair,
  type User,
} from "../store/model.js";
import { blockId, findPair, pairId } from "../store/queries.js";
import type { Unit } from "../store/unit.js";
import { closeOffersBetween, endCall, liveCallOf, nameOf, notify } from "./transitions.js";

export type Friendship = { status: "friends" | "requested"; catchupId: string };

// ---------------------------------------------------------------------------
// Becoming friends
// ---------------------------------------------------------------------------

function pairFor(unit: Unit, existing: Pair | null, from: User, to: User): Pair {
  return (
    existing ??
    unit.create(Pairs, {
      id: pairId(from.id, to.id),
      userA: from.id,
      userB: to.id,
      status: "removed",
      requestedBy: null,
      declinedAt: null,
      removedBy: null,
      rhythm: {},
      lastCallAt: null,
      callCount: 0,
      createdAt: unit.nowIso,
      acceptedAt: null,
    })
  );
}

function befriend(unit: Unit, pair: Pair, a: User, b: User): Friendship {
  if (pair.status !== "active") {
    pair.status = "active";
    pair.acceptedAt = unit.nowIso;
    pair.requestedBy = null;
    pair.declinedAt = null;
    pair.removedBy = null;
    unit.wake(a);
    unit.wake(b);
  }
  return { status: "friends", catchupId: pair.id };
}

const inQuietTime = (unit: Unit, user: User): boolean =>
  isQuiet(unit.now, user.timezone, user.quietTimes);

function tellAccepted(unit: Unit, to: User, from: User, catchupId: string): void {
  notify(unit, to, {
    type: "invite_accepted",
    catchupId,
    fromName: nameOf(from),
    quiet: inQuietTime(unit, to),
  });
}

/** Asks `to` to be friends. If they had already asked, that is a yes from both. */
function requestFriendship(unit: Unit, existing: Pair | null, from: User, to: User): Friendship {
  if (existing?.status === "active") return { status: "friends", catchupId: existing.id };
  if (existing?.status === "requested" && existing.requestedBy === to.id) {
    tellAccepted(unit, to, from, existing.id);
    return befriend(unit, existing, from, to);
  }
  const pair = pairFor(unit, existing, from, to);
  const askedBefore =
    pair.requestedBy === from.id &&
    (pair.status === "requested" ||
      (pair.status === "declined" &&
        pair.declinedAt !== null &&
        unit.now - toMs(pair.declinedAt) < DECLINED_REQUEST_COOLDOWN_MS));
  // Asking again changes nothing, and does not reveal that the answer was no.
  if (!askedBefore) {
    pair.status = "requested";
    pair.requestedBy = from.id;
    pair.declinedAt = null;
    pair.removedBy = null;
    notify(unit, to, {
      type: "friend_request",
      catchupId: pair.id,
      fromName: nameOf(from),
      quiet: inQuietTime(unit, to),
    });
  }
  return { status: "requested", catchupId: pair.id };
}

export async function requestFriend(
  ctx: Context,
  userId: string,
  friendId: string,
): Promise<Friendship> {
  if (userId === friendId) throw badRequest("That's you.");
  return transact(ctx, async (unit) => {
    const [me, friend] = await unit.getAll(Users, [userId, friendId]);
    const block = await unit.get(Blocks, blockId(userId, friendId));
    if (!me || !friend || friend.deletedAt || !friend.discoverable || block) throw notFound();
    return requestFriendship(unit, await findPair(unit, userId, friendId), me, friend);
  });
}

/** Only the person who was asked can answer. */
export async function answerRequest(
  ctx: Context,
  userId: string,
  catchupId: string,
  approve: boolean,
): Promise<Friendship | null> {
  return transact(ctx, async (unit) => {
    const pair = await unit.get(Pairs, catchupId);
    if (!pair || !isInPair(pair, userId)) throw notFound();
    const friendId = otherIn(pair, userId);
    if (approve && pair.status === "active") return { status: "friends", catchupId };
    if (!approve && pair.status === "declined" && pair.requestedBy === friendId) return null;
    if (pair.status !== "requested" || pair.requestedBy !== friendId) throw notFound();

    if (!approve) {
      pair.status = "declined";
      pair.declinedAt = unit.nowIso;
      return null;
    }
    const [me, friend] = await unit.getAll(Users, [userId, friendId]);
    const block = await unit.get(Blocks, blockId(userId, friendId));
    if (!me || !friend || friend.deletedAt || block) throw notFound();
    tellAccepted(unit, friend, me, pair.id);
    return befriend(unit, pair, me, friend);
  });
}

// ---------------------------------------------------------------------------
// Invites
// ---------------------------------------------------------------------------

const newToken = (): string => randomBytes(18).toString("base64url");

const inviteExpired = () => new AppError(410, "invite_expired", "This invite has expired.");
const inviteUsed = () => new AppError(410, "invite_used", "This invite has already been used.");

/** Throws unless the invite could be accepted by someone right now. */
export function assertUsable(invite: Invite | null, now: number): asserts invite is Invite {
  if (!invite || invite.status === "cancelled") throw notFound();
  if (invite.status === "accepted") throw inviteUsed();
  if (invite.expiresAt && toMs(invite.expiresAt) <= now) throw inviteExpired();
}

export async function createInvite(
  ctx: Context,
  userId: string,
  name: string | null,
  phoneKey: string | null,
): Promise<string> {
  const token = newToken();
  await transact(ctx, async (unit) => {
    unit.create(Invites, {
      id: token,
      kind: "personal",
      inviterId: userId,
      name,
      phoneKey,
      status: "open",
      createdAt: unit.nowIso,
      expiresAt: toIso(unit.now + PERSONAL_INVITE_TTL_MS),
      acceptedBy: null,
    });
  });
  return token;
}

export async function cancelInvite(ctx: Context, userId: string, token: string): Promise<void> {
  await transact(ctx, async (unit) => {
    const invite = await unit.get(Invites, token);
    if (invite?.kind !== "personal" || invite.inviterId !== userId) throw notFound();
    if (invite.status === "open") close(invite, "cancelled");
  });
}

/** What the inviter typed about their friend is not needed once the invite is settled. */
function close(invite: Invite, status: "accepted" | "cancelled"): void {
  invite.status = status;
  invite.name = null;
  invite.phoneKey = null;
}

/** A personal link makes you friends. The reusable link asks its owner first. */
export async function acceptInvite(
  ctx: Context,
  userId: string,
  token: string,
): Promise<Friendship> {
  return transact(ctx, async (unit) => {
    const invite = await unit.get(Invites, token);
    if (!invite || invite.status === "cancelled") throw notFound();
    if (invite.inviterId === userId) throw new AppError(409, "own_invite", "That's your own link.");
    const [me, inviter] = await unit.getAll(Users, [userId, invite.inviterId]);
    const block = await unit.get(Blocks, blockId(userId, invite.inviterId));
    if (!me || !inviter || inviter.deletedAt || block) throw notFound();
    const existing = await findPair(unit, userId, inviter.id);

    // Tapping your own accepted link again is fine.
    if (invite.acceptedBy === userId && existing?.status === "active") {
      return { status: "friends", catchupId: existing.id };
    }
    assertUsable(invite, unit.now);
    if (invite.kind === "reusable") return requestFriendship(unit, existing, me, inviter);

    close(invite, "accepted");
    invite.acceptedBy = userId;
    if (existing?.status !== "active") {
      const pair = pairFor(unit, existing, inviter, me);
      tellAccepted(unit, inviter, me, pair.id);
      return befriend(unit, pair, inviter, me);
    }
    return { status: "friends", catchupId: existing.id };
  });
}

/** The one reusable link each person has. Resetting it makes the old one useless. */
export async function myLink(ctx: Context, userId: string, reset: boolean): Promise<string> {
  const fresh = newToken();
  return transact(ctx, async (unit) => {
    const user = await unit.get(Users, userId);
    if (!user) throw notFound();
    if (user.linkToken) {
      const current = await unit.get(Invites, user.linkToken);
      if (current && !reset) return user.linkToken;
      unit.delete(Invites, user.linkToken);
    }
    user.linkToken = fresh;
    unit.create(Invites, {
      id: fresh,
      kind: "reusable",
      inviterId: userId,
      name: null,
      phoneKey: null,
      status: "open",
      createdAt: unit.nowIso,
      expiresAt: null,
      acceptedBy: null,
    });
    return fresh;
  });
}

// ---------------------------------------------------------------------------
// Drifting apart
// ---------------------------------------------------------------------------

export async function removeFriend(ctx: Context, userId: string, catchupId: string): Promise<void> {
  await transact(ctx, async (unit) => {
    const pair = await unit.get(Pairs, catchupId);
    if (!pair || !isInPair(pair, userId)) throw notFound();
    if (pair.status === "removed") return;
    if (pair.status !== "active") throw notFound();
    pair.status = "removed";
    pair.removedBy = userId;
    const [me, friend] = await unit.getAll(Users, [userId, otherIn(pair, userId)]);
    if (!me || !friend) return;
    await closeOffersBetween(unit, me, friend);
    notify(unit, friend, { type: "state_changed", reason: "friends" });
  });
}

export async function setRhythm(
  ctx: Context,
  userId: string,
  catchupId: string,
  days: number,
): Promise<Pair> {
  return transact(ctx, async (unit) => {
    const pair = await unit.get(Pairs, catchupId);
    if (!pair || !isInPair(pair, userId) || pair.status !== "active") throw notFound();
    pair.rhythm[userId] = days;
    for (const user of await unit.getAll(Users, [pair.userA, pair.userB])) {
      if (user) unit.wake(user);
    }
    return pair;
  });
}

/**
 * Blocking hides two people from each other everywhere but keeps their pair, so unblocking
 * brings the friendship back. Each person can lift only their own block.
 */
export async function blockUser(ctx: Context, userId: string, blockedId: string): Promise<void> {
  if (userId === blockedId) throw badRequest("That's you.");
  await transact(ctx, async (unit) => {
    const [me, other] = await unit.getAll(Users, [userId, blockedId]);
    if (!me || !other) throw notFound();
    const id = blockId(userId, blockedId);
    const block =
      (await unit.get(Blocks, id)) ??
      unit.create(Blocks, { id, users: [userId, blockedId].sort(), blockedBy: {} });
    block.blockedBy[userId] ??= unit.nowIso;

    await closeOffersBetween(unit, me, other);
    const call = await liveCallOf(unit, me);
    if (call?.participants.includes(blockedId)) await endCall(unit, call, userId);
  });
}

export async function unblockUser(ctx: Context, userId: string, blockedId: string): Promise<void> {
  await transact(ctx, async (unit) => {
    const id = blockId(userId, blockedId);
    const block = await unit.get(Blocks, id);
    if (!block?.blockedBy[userId]) return;
    delete block.blockedBy[userId];
    if (Object.keys(block.blockedBy).length > 0) return;
    unit.delete(Blocks, id);
    for (const user of await unit.getAll(Users, [userId, blockedId])) {
      if (user) unit.wake(user);
    }
  });
}
