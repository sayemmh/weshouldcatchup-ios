import { FieldPath } from "firebase-admin/firestore";
import { transact, type Context } from "../context.js";
import { callOver, justMissed, notFound } from "../errors.js";
import {
  AGORA_TOKEN_TTL_SECONDS,
  CALL_CONNECT_MS,
  HEARTBEAT_TIMEOUT_MS,
  SECOND,
  toIso,
  toMs,
} from "../domain/timing.js";
import {
  Blocks,
  Calls,
  Offers,
  Pairs,
  Users,
  isInPair,
  isLive,
  otherIn,
  type Call,
} from "../store/model.js";
import { blockId, getCall, getUser } from "../store/queries.js";
import type { Unit } from "../store/unit.js";
import { closeOffer, connect, endCall, nameOf } from "./transitions.js";
import { callView, type CallView } from "../views.js";

// ---------------------------------------------------------------------------
// Starting
// ---------------------------------------------------------------------------

/**
 * Accepting works whether or not the offer is still open: what counts is that the friend is
 * around and free. So a late tap connects if it can, and otherwise gets a clear "just missed".
 */
export async function acceptOffer(ctx: Context, userId: string, offerId: string): Promise<CallView> {
  return transact(ctx, async (unit) => {
    const offer = await unit.get(Offers, offerId);
    if (!offer || offer.toId !== userId) throw notFound();
    const me = await unit.get(Users, userId);
    if (!me) throw justMissed();
    const pair = await unit.get(Pairs, offer.pairId);
    const call = await connect(unit, me, offer.fromId, pair, offer.id);
    return callView(call, userId, await unit.get(Users, offer.fromId));
  });
}

export async function declineOffer(ctx: Context, userId: string, offerId: string): Promise<void> {
  await transact(ctx, async (unit) => {
    const offer = await unit.get(Offers, offerId);
    if (!offer || offer.toId !== userId) throw notFound();
    await closeOffer(unit, offer.id, "declined");
  });
}

/** Tapping a friend who shows as around. */
export async function talkTo(ctx: Context, userId: string, catchupId: string): Promise<CallView> {
  return transact(ctx, async (unit) => {
    const pair = await unit.get(Pairs, catchupId);
    if (!pair || !isInPair(pair, userId) || pair.status !== "active") throw notFound();
    const friendId = otherIn(pair, userId);
    if (await unit.get(Blocks, blockId(userId, friendId))) throw notFound();
    const me = await unit.get(Users, userId);
    if (!me) throw notFound();
    const call = await connect(unit, me, friendId, pair, null);
    return callView(call, userId, await unit.get(Users, friendId));
  });
}

// ---------------------------------------------------------------------------
// During
// ---------------------------------------------------------------------------

export interface JoinDetails {
  callId: string;
  agoraChannel: string;
  agoraToken: string;
  uid: number;
  expiresAt: string;
  otherUser: { id: string; name: string };
}

const connectDeadline = (call: Call): number => toMs(call.createdAt) + CALL_CONNECT_MS;

/** A call that is over, or that ran out of time to connect even if its timer is a bit late. */
const isOver = (call: Call, now: number): boolean =>
  !isLive(call) || (call.state === "connecting" && now >= connectDeadline(call));

/** Hands out the channel and a fresh token. Also how the app renews a token mid-call. */
export async function joinCall(ctx: Context, userId: string, callId: string): Promise<JoinDetails> {
  const call = await getCall(ctx.db, callId);
  const position = call?.participants.indexOf(userId) ?? -1;
  if (!call || position < 0) throw notFound();
  const now = ctx.clock.now();
  if (isOver(call, now)) throw callOver();

  const otherId = call.participants.find((id) => id !== userId) ?? "";
  const uid = position + 1;
  return {
    callId,
    agoraChannel: call.agoraChannel,
    agoraToken: ctx.tokens.issue(call.agoraChannel, uid, AGORA_TOKEN_TTL_SECONDS),
    uid,
    expiresAt: toIso(now + AGORA_TOKEN_TTL_SECONDS * SECOND),
    otherUser: { id: otherId, name: nameOf(await getUser(ctx.db, otherId)) },
  };
}

async function myCall(unit: Unit, userId: string, callId: string): Promise<Call> {
  const call = await unit.get(Calls, callId);
  if (!call || !call.participants.includes(userId)) throw notFound();
  return call;
}

/** Rule 6: the pair has talked only once both people are in the voice channel. */
export async function joinedCall(ctx: Context, userId: string, callId: string): Promise<Call> {
  return transact(ctx, async (unit) => {
    const call = await myCall(unit, userId, callId);
    if (isOver(call, unit.now)) throw callOver();
    call.joinedAt[userId] ??= unit.nowIso;
    call.lastSeenAt[userId] = unit.nowIso;

    if (call.state === "connecting" && call.participants.every((id) => call.joinedAt[id])) {
      call.state = "connected";
      call.connectedAt = unit.nowIso;
      call.talkedAt = Object.fromEntries(call.participants.map((id) => [id, unit.nowIso]));
      unit.schedule("call_check", call.id, unit.now + HEARTBEAT_TIMEOUT_MS);
      const pair = call.catchupId ? await unit.get(Pairs, call.catchupId) : null;
      if (pair) {
        pair.lastCallAt = unit.nowIso;
        pair.callCount += 1;
      }
    }
    return call;
  });
}

/**
 * Not a transaction: two phones that joined together beat at the same instant for the whole
 * call, and would keep each other waiting. Writing only this person's own "last seen" is safe
 * without one. It cannot revive a call that ends meanwhile, because it never touches the state,
 * and a transaction on the same call either sees the beat or leaves it in place.
 */
export async function heartbeat(ctx: Context, userId: string, callId: string): Promise<Call> {
  const call = await getCall(ctx.db, callId);
  if (!call?.participants.includes(userId)) throw notFound();
  const now = ctx.clock.now();
  if (isOver(call, now)) throw callOver();
  await ctx.db
    .collection(Calls.name)
    .doc(callId)
    .update(new FieldPath("lastSeenAt", userId), toIso(now));
  return call;
}

/** Both apps call this. Only the first changes anything; the second reads the result. */
export async function hangUp(ctx: Context, userId: string, callId: string): Promise<Call> {
  return transact(ctx, async (unit) => {
    const call = await myCall(unit, userId, callId);
    await endCall(unit, call, userId);
    return call;
  });
}
