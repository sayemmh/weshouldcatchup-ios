import { createHash, createHmac } from "node:crypto";
import { transact, type Context } from "../context.js";
import { notFound, unauthorized } from "../errors.js";
import type { QuietRange } from "../domain/localTime.js";
import { Users, parseUser, type User } from "../store/model.js";
import { getUser } from "../store/queries.js";
import { closeOffer, endAround, liveCallOf } from "./transitions.js";
import type { Identity } from "../services/auth.js";

/** The app sends the SHA-256 of a number. We store and compare only this keyed hash of it. */
export function phoneKeyFor(ctx: Context, phoneHash: string): string {
  return createHmac("sha256", ctx.phoneHashKey).update(phoneHash).digest("hex");
}

export function phoneKeyOf(ctx: Context, identity: Identity): string | null {
  if (!identity.phone) return null;
  return phoneKeyFor(ctx, createHash("sha256").update(identity.phone).digest("hex"));
}

/**
 * Loads the caller, creating their document the first time. Any route may be the first one the
 * app calls: the push token often arrives before the name.
 */
export async function ensureUser(ctx: Context, identity: Identity): Promise<User> {
  const phoneKey = phoneKeyOf(ctx, identity);
  const known = await getUser(ctx.db, identity.uid);
  if (known?.deletedAt) throw unauthorized();
  if (known && (phoneKey === null || known.phoneKey === phoneKey)) return known;
  if (!known && !(await ctx.auth.exists(identity.uid))) throw unauthorized();

  return transact(ctx, async (unit) => {
    const user =
      (await unit.get(Users, identity.uid)) ??
      unit.create(Users, { ...parseUser(identity.uid, {}), createdAt: unit.nowIso });
    user.phoneKey = phoneKey ?? user.phoneKey;
    return user;
  });
}

export interface Settings {
  displayName?: string;
  dailyLimit?: number;
  quietTimes?: QuietRange[];
  timezone?: string;
  discoverable?: boolean;
}

export async function updateSettings(
  ctx: Context,
  userId: string,
  settings: Settings,
): Promise<User> {
  return transact(ctx, async (unit) => {
    const user = await unit.get(Users, userId);
    if (!user) throw notFound();
    Object.assign(user, settings);
    // Someone around may have been waiting for exactly this change.
    if (settings.dailyLimit !== undefined || settings.quietTimes || settings.timezone) {
      unit.free(user);
    }
    return user;
  });
}

export async function setDeviceToken(ctx: Context, userId: string, token: string): Promise<void> {
  const holders = ctx.db.collection(Users.name).where("fcmToken", "==", token);
  await transact(ctx, async (unit) => {
    const user = await unit.get(Users, userId);
    if (!user) throw notFound();
    // A phone belongs to whoever signed in last, or their notifications would show up for others.
    for (const other of await unit.find(Users, holders)) {
      if (other.id !== userId) other.fcmToken = null;
    }
    if (user.fcmToken === token) return;
    user.fcmToken = token;
    unit.free(user);
  });
}

/**
 * Signing out. Without a phone to reach them on, they cannot be around either. Signing out on an
 * old phone changes nothing for the new one, so the app says which phone it is.
 */
export async function removeDeviceToken(
  ctx: Context,
  userId: string,
  token?: string,
): Promise<void> {
  await transact(ctx, async (unit) => {
    const user = await unit.get(Users, userId);
    if (!user || (token && user.fcmToken && user.fcmToken !== token)) return;
    await endAround(unit, user, { mayNudge: false });
    if (user.holding) await closeOffer(unit, user.holding.offerId, "recipient_left");
    user.fcmToken = null;
  });
}

/** A call id that points nowhere would make someone look busy forever, so clear it. */
export async function repairCall(ctx: Context, userId: string): Promise<void> {
  await transact(ctx, async (unit) => {
    const user = await unit.get(Users, userId);
    if (!user?.currentCallId || (await liveCallOf(unit, user))) return;
    user.currentCallId = null;
    unit.wake(user);
    unit.free(user);
  });
}
