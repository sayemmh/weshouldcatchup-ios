import { randomUUID } from "node:crypto";
import { alreadyInCall, justMissed } from "../errors.js";
import { isAround } from "../domain/matching.js";
import { isQuiet } from "../domain/localTime.js";
import { UNNAMED } from "../domain/text.js";
import { CALL_CONNECT_MS, JUST_MISSED_GAP_MS, toIso, toMs } from "../domain/timing.js";
import {
  Blocks,
  Calls,
  Offers,
  Pairs,
  Users,
  isLive,
  otherIn,
  type Call,
  type Pair,
  type User,
} from "../store/model.js";
import { blockId } from "../store/queries.js";
import type { Unit } from "../store/unit.js";
import type { ActivityState, Notice } from "../services/push.js";

/*
 * The state changes shared by routes and timers. Each one runs inside a transaction and leaves
 * both people consistent: open offers are listed on the sender and held by the recipient, and a
 * live call is the `currentCallId` of both.
 */

export const nameOf = (user: User | null | undefined): string => user?.displayName ?? UNNAMED;

export function notify(unit: Unit, user: User | null, notice: Notice): void {
  if (user?.fcmToken) unit.push({ ...notice, to: user.id, token: user.fcmToken });
}

/** Updates the Lock Screen status, if the app started one for this session. */
export function showActivity(
  unit: Unit,
  user: User,
  phase: ActivityState["phase"],
  options: { event?: "update" | "end"; friendName?: string; alert?: boolean } = {},
): void {
  const { around } = user;
  if (!around?.activityToken) return;
  const endsAt = phase === "checkIn" ? (around.checkInExpiresAt ?? around.endsAt) : around.endsAt;
  notify(unit, user, {
    type: "live_activity",
    sessionId: around.sessionId,
    activityToken: around.activityToken,
    event: options.event ?? "update",
    state: {
      phase,
      endsAt: Math.floor(toMs(endsAt) / 1000),
      friendName: options.friendName ?? null,
    },
    alert: options.alert ?? false,
    sentAt: unit.nowIso,
  });
}

// ---------------------------------------------------------------------------
// Offers
// ---------------------------------------------------------------------------

export type CloseReason =
  | "accepted"
  | "declined"
  | "expired"
  | "call_started"
  | "sender_stopped"
  | "recipient_left"
  | "friendship_ended";

export async function closeOffer(unit: Unit, offerId: string, reason: CloseReason): Promise<void> {
  const offer = await unit.get(Offers, offerId);
  if (!offer || offer.status !== "open") return;
  const [from, to] = await unit.getAll(Users, [offer.fromId, offer.toId]);

  offer.status = reason === "accepted" || reason === "declined" ? reason : "closed";
  unit.cancel("offer_close", offer.id);
  if (from?.around) {
    from.around.open = from.around.open.filter((open) => open.offerId !== offer.id);
  }
  if (to?.holding?.offerId === offer.id) to.holding = null;

  if (reason === "expired") {
    // Whoever was waiting for this slot already knew when it would free up.
    if (from && to && isAround(from, unit.now) && isAround(to, unit.now)) {
      for (const { around } of [from, to]) {
        if (!around.missedPairIds.includes(offer.pairId)) around.missedPairIds.push(offer.pairId);
      }
    }
  } else {
    if (from) unit.wake(from);
    if (to) unit.free(to);
  }
  if (reason !== "accepted" && reason !== "declined") {
    notify(unit, to ?? null, { type: "offer_closed", offerId: offer.id, fromId: offer.fromId });
  }
}

/** Closes offers in either direction between two people. */
export async function closeOffersBetween(unit: Unit, a: User, b: User): Promise<void> {
  for (const [from, to] of [
    [a, b],
    [b, a],
  ] as const) {
    if (to.holding?.fromId === from.id) {
      await closeOffer(unit, to.holding.offerId, "friendship_ended");
    }
  }
}

// ---------------------------------------------------------------------------
// Being around
// ---------------------------------------------------------------------------

export async function endAround(
  unit: Unit,
  user: User,
  options: { mayNudge: boolean },
): Promise<void> {
  const { around } = user;
  if (!around) return;
  for (const { offerId } of [...around.open]) await closeOffer(unit, offerId, "sender_stopped");
  showActivity(unit, user, "around", { event: "end" });
  user.around = null;
  unit.cancel("next_offer", user.id);
  unit.cancel("around_end", user.id);
  if (options.mayNudge) await nudgeAboutMissedFriend(unit, user, around.missedPairIds, around.startedAt);
}

/** "You two were both around": one passive note a week, only if they did not talk after all. */
async function nudgeAboutMissedFriend(
  unit: Unit,
  user: User,
  missedPairIds: string[],
  since: string,
): Promise<void> {
  if (missedPairIds.length === 0 || !user.fcmToken) return;
  if (user.lastJustMissedAt && unit.now - toMs(user.lastJustMissedAt) < JUST_MISSED_GAP_MS) return;
  if (isQuiet(unit.now, user.timezone, user.quietTimes)) return;

  for (const pair of await unit.getAll(Pairs, missedPairIds)) {
    if (pair?.status !== "active" || (pair.lastCallAt && pair.lastCallAt >= since)) continue;
    const friendId = otherIn(pair, user.id);
    const [friend, block] = [
      await unit.get(Users, friendId),
      await unit.get(Blocks, blockId(user.id, friendId)),
    ];
    if (!friend || friend.deletedAt || block) continue;
    user.lastJustMissedAt = unit.nowIso;
    notify(unit, user, { type: "just_missed", catchupId: pair.id, fromName: nameOf(friend) });
    return;
  }
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

export async function liveCallOf(unit: Unit, user: User): Promise<Call | null> {
  if (!user.currentCallId) return null;
  const call = await unit.get(Calls, user.currentCallId);
  return call && isLive(call) ? call : null;
}

/**
 * Rule 5. `me` tapped, and `friendId` has to be around and free right now. If the two of them
 * are already in a call together, which happens when both tap at once, they get that call.
 */
export async function connect(
  unit: Unit,
  me: User,
  friendId: string,
  pair: Pair | null,
  offerId: string | null,
): Promise<Call> {
  const friend = await unit.get(Users, friendId);
  const mine = await liveCallOf(unit, me);
  if (mine) {
    if (mine.participants.includes(friendId)) return mine;
    throw alreadyInCall();
  }
  const block = await unit.get(Blocks, blockId(me.id, friendId));
  if (pair?.status !== "active" || block || !friend || !isAround(friend, unit.now)) {
    throw justMissed();
  }
  if (await liveCallOf(unit, friend)) throw justMissed();

  // Rule 7. Offers held by either person close too: they cannot answer them now.
  if (offerId) await closeOffer(unit, offerId, "accepted");
  for (const person of [friend, me]) {
    const offerIds = person.around?.open.map((offer) => offer.offerId) ?? [];
    if (person.holding) offerIds.push(person.holding.offerId);
    for (const id of offerIds) await closeOffer(unit, id, "call_started");
  }

  const id = randomUUID();
  const expiresAt = unit.now + CALL_CONNECT_MS;
  const call = unit.create(Calls, {
    id,
    catchupId: pair.id,
    participants: [friend.id, me.id],
    agoraChannel: `wscu_${id}`,
    state: "connecting",
    createdAt: unit.nowIso,
    joinedAt: {},
    lastSeenAt: {},
    connectedAt: null,
    talkedAt: {},
    endedAt: null,
    durationSeconds: null,
  });
  unit.schedule("call_check", id, expiresAt);

  for (const [person, other] of [
    [friend, me],
    [me, friend],
  ] as const) {
    person.currentCallId = id;
    // Having just been in touch counts as offered: nobody hears "Ana's around" from the friend
    // they hung up on a moment ago.
    if (person.around && !person.around.offered.includes(other.id)) {
      person.around.offered.push(other.id);
    }
    unit.cancel("next_offer", person.id);
    showActivity(unit, person, "talking", { friendName: nameOf(other) });
  }
  notify(unit, friend, {
    type: "call_ready",
    callId: id,
    fromId: me.id,
    fromName: nameOf(me),
    expiresAt: toIso(expiresAt),
  });
  return call;
}

/** Rule 8 and 9. `endedBy` already knows, so only the other person's app is told to refresh. */
export async function endCall(unit: Unit, call: Call, endedBy: string | null): Promise<void> {
  if (!isLive(call)) return;
  call.state = call.connectedAt ? "ended" : "missed";
  call.endedAt = unit.nowIso;
  call.durationSeconds = call.connectedAt ? talkedSeconds(call, endedBy ? unit.now : null) : 0;
  unit.cancel("call_check", call.id);

  for (const user of await unit.getAll(Users, call.participants)) {
    if (user?.currentCallId !== call.id) continue;
    user.currentCallId = null;
    unit.free(user);
    if (user.around) {
      if (unit.now >= toMs(user.around.endsAt)) {
        await endAround(unit, user, { mayNudge: true });
      } else {
        showActivity(unit, user, "around");
        unit.wake(user);
      }
    }
    if (user.id !== endedBy) {
      notify(unit, user, {
        type: "state_changed",
        reason: call.connectedAt ? "call_ended" : "call_missed",
        callId: call.id,
      });
    }
  }
}

/** When nobody hung up, the talk ended when we last heard from whoever dropped off first. */
function talkedSeconds(call: Call, hungUpAt: number | null): number {
  const end = hungUpAt ?? firstSilenceAt(call);
  return Math.max(0, Math.round((end - toMs(call.connectedAt!)) / 1000));
}

/** The oldest "last seen" of the two people. */
export function firstSilenceAt(call: Call): number {
  const fallback = call.connectedAt ?? call.createdAt;
  return Math.min(...call.participants.map((id) => toMs(call.lastSeenAt[id] ?? fallback)));
}
