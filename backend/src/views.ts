import type { Context } from "./context.js";
import { isAround } from "./domain/matching.js";
import { UNNAMED } from "./domain/text.js";
import { toMs } from "./domain/timing.js";
import { getUsers } from "./store/queries.js";
import type { Call, User } from "./store/model.js";

/** What the app receives. Everything internal stays out of these. */

export interface Person {
  id: string;
  name: string;
}

export const personView = (id: string, user: User | null | undefined): Person => ({
  id,
  name: user?.displayName ?? UNNAMED,
});

export function userView(user: User) {
  return {
    id: user.id,
    displayName: user.displayName,
    dailyLimit: user.dailyLimit,
    quietTimes: user.quietTimes,
    timezone: user.timezone,
    lastDurationMinutes: user.lastDurationMinutes,
    discoverable: user.discoverable,
  };
}

export interface CallView {
  callId: string;
  state: Call["state"];
  otherUser: Person;
}

export function callView(call: Call, userId: string, other: User | null): CallView {
  const otherId = call.participants.find((id) => id !== userId) ?? "";
  return { callId: call.id, state: call.state, otherUser: personView(otherId, other) };
}

/** `people` must hold everyone with an open offer from this user. */
function aroundView(user: User, people: Map<string, User>, now: number) {
  if (!isAround(user, now)) return null;
  const { sessionId, startedAt, endsAt, checkInExpiresAt, open } = user.around;
  return {
    sessionId,
    startedAt,
    endsAt,
    checkInExpiresAt,
    openOffers: open
      .filter((offer) => toMs(offer.closesAt) > now)
      .sort((a, b) => a.sentAt.localeCompare(b.sentAt))
      .map(({ offerId, toId, sentAt, closesAt }) => ({
        offerId,
        user: personView(toId, people.get(toId)),
        sentAt,
        closesAt,
      })),
  };
}

export async function loadAroundView(ctx: Context, user: User) {
  const people = await getUsers(ctx.db, user.around?.open.map((offer) => offer.toId) ?? []);
  return aroundView(user, people, ctx.clock.now());
}

/** An open offer made to this person. They hold at most one at a time. */
export function incomingOffersView(user: User, from: User | null, now: number) {
  const { holding } = user;
  if (!holding || toMs(holding.closesAt) <= now || !from || !isAround(from, now)) return [];
  return [
    {
      offerId: holding.offerId,
      from: personView(from.id, from),
      sentAt: holding.sentAt,
      closesAt: holding.closesAt,
      aroundUntil: from.around.endsAt,
    },
  ];
}
