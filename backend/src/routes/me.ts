import type { FastifyInstance } from "fastify";
import type { Context } from "../context.js";
import { isTimezone } from "../domain/localTime.js";
import { MAX_DAILY_LIMIT } from "../domain/timing.js";
import { cleanName, MAX_NAME_LENGTH } from "../domain/text.js";
import {
  ensureUser,
  removeDeviceToken,
  repairCall,
  setDeviceToken,
  updateSettings,
  type Settings,
} from "../engine/me.js";
import { deleteAccount } from "../engine/deleteAccount.js";
import { badRequest } from "../errors.js";
import { getCall, getUsers } from "../store/queries.js";
import { isLive, type User } from "../store/model.js";
import { callView, incomingOffersView, loadAroundView, userView } from "../views.js";
import * as schema from "./schemas.js";

export function meRoutes(app: FastifyInstance, ctx: Context): void {
  async function currentCall(user: User) {
    if (!user.currentCallId) return null;
    const call = await getCall(ctx.db, user.currentCallId);
    if (!call || !isLive(call)) {
      await repairCall(ctx, user.id);
      return null;
    }
    const otherId = call.participants.find((id) => id !== user.id) ?? "";
    const people = await getUsers(ctx.db, [otherId]);
    return callView(call, user.id, people.get(otherId) ?? null);
  }

  app.get("/me", async (request) => {
    const user = await ensureUser(ctx, request.identity);
    const senderId = user.holding?.fromId;
    const [around, call, senders] = await Promise.all([
      loadAroundView(ctx, user),
      currentCall(user),
      getUsers(ctx.db, senderId ? [senderId] : []),
    ]);
    const sender = (senderId && senders.get(senderId)) || null;
    return {
      user: userView(user),
      around,
      call,
      incomingOffers: incomingOffersView(user, sender, ctx.clock.now()),
    };
  });

  app.post<{ Body: Settings }>(
    "/settings",
    {
      schema: {
        body: schema.body({
          displayName: schema.name,
          dailyLimit: { type: "integer", minimum: 0, maximum: MAX_DAILY_LIMIT },
          quietTimes: schema.quietTimes,
          timezone: { type: "string", maxLength: 64 },
          discoverable: { type: "boolean" },
        }),
      },
    },
    async (request) => {
      const settings = { ...request.body };
      if (settings.displayName !== undefined) {
        const displayName = cleanName(settings.displayName);
        if (!displayName) throw badRequest(`Use a name of 1 to ${MAX_NAME_LENGTH} characters.`);
        settings.displayName = displayName;
      }
      if (settings.timezone !== undefined && !isTimezone(settings.timezone)) {
        throw badRequest("Unknown timezone.");
      }
      await ensureUser(ctx, request.identity);
      return { user: userView(await updateSettings(ctx, request.identity.uid, settings)) };
    },
  );

  app.post<{ Body: { token: string } }>(
    "/device-token",
    { schema: { body: schema.body({ token: schema.pushToken }, ["token"]) } },
    async (request) => {
      await ensureUser(ctx, request.identity);
      await setDeviceToken(ctx, request.identity.uid, request.body.token);
      return { ok: true };
    },
  );

  app.post<{ Body: { token?: string } }>(
    "/device-token/remove",
    { schema: { body: schema.body({ token: schema.pushToken }) } },
    async (request) => {
      await removeDeviceToken(ctx, request.identity.uid, request.body.token);
      return { ok: true };
    },
  );

  app.post("/delete-account", async (request) => {
    await deleteAccount(ctx, request.identity.uid);
    return { ok: true };
  });
}
