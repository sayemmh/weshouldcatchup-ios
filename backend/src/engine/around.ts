import { randomUUID } from "node:crypto";
import { transact, type Context } from "../context.js";
import { notAround, notFound } from "../errors.js";
import { isAround } from "../domain/matching.js";
import { MAX_AROUND_MINUTES, MINUTE, toIso, toMs } from "../domain/timing.js";
import { Users, type User } from "../store/model.js";
import type { Unit } from "../store/unit.js";
import { endAround, liveCallOf, nameOf, showActivity } from "./transitions.js";

/** `skip` lists friends who should not hear about this session. */
export async function startAround(
  ctx: Context,
  userId: string,
  minutes: number,
  skip: string[] = [],
): Promise<User> {
  return transact(ctx, async (unit) => {
    const user = await unit.get(Users, userId);
    if (!user) throw notFound();
    const endsAt = toIso(unit.now + minutes * MINUTE);
    user.lastDurationMinutes = minutes;

    if (isAround(user, unit.now)) {
      // Already around: a new end time, but nobody gets offered a second time.
      await moveEnd(unit, user, endsAt);
      return user;
    }
    // A session that has run out but whose timer has not fired yet.
    await endAround(unit, user, { mayNudge: false });
    user.around = {
      sessionId: randomUUID(),
      startedAt: unit.nowIso,
      endsAt,
      checkInExpiresAt: null,
      offered: [...skip],
      open: [],
      lastOfferAt: null,
      missedPairIds: [],
      activityToken: null,
    };
    unit.schedule("around_end", user.id, toMs(endsAt));
    unit.wake(user);
    unit.free(user); // Friends who could not notify them before can offer them now.
    return user;
  });
}

export async function extendAround(ctx: Context, userId: string, minutes: number): Promise<User> {
  return transact(ctx, async (unit) => {
    const user = await unit.get(Users, userId);
    if (!user || !isAround(user, unit.now)) throw notAround();
    const from = Math.max(unit.now, toMs(user.around.endsAt));
    const furthest = unit.now + MAX_AROUND_MINUTES * MINUTE;
    await moveEnd(unit, user, toIso(Math.min(from + minutes * MINUTE, furthest)));
    return user;
  });
}

/** Sets a new end time, which also answers "Still around?". */
async function moveEnd(unit: Unit, user: User, endsAt: string): Promise<void> {
  if (!user.around) return;
  user.around.endsAt = endsAt;
  user.around.checkInExpiresAt = null;
  unit.schedule("around_end", user.id, toMs(endsAt));
  unit.wake(user);

  const call = await liveCallOf(unit, user);
  const friendId = call?.participants.find((id) => id !== user.id);
  if (friendId) {
    showActivity(unit, user, "talking", { friendName: nameOf(await unit.get(Users, friendId)) });
  } else {
    showActivity(unit, user, "around");
  }
}

export async function stopAround(ctx: Context, userId: string): Promise<void> {
  await transact(ctx, async (unit) => {
    const user = await unit.get(Users, userId);
    if (user) await endAround(unit, user, { mayNudge: true });
  });
}

export async function setActivityToken(ctx: Context, userId: string, token: string): Promise<void> {
  await transact(ctx, async (unit) => {
    const user = await unit.get(Users, userId);
    if (!user || !isAround(user, unit.now)) throw notAround();
    user.around.activityToken = token;
  });
}

