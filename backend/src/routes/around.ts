import type { FastifyInstance } from "fastify";
import type { Context } from "../context.js";
import { MAX_AROUND_MINUTES, MIN_AROUND_MINUTES } from "../domain/timing.js";
import { extendAround, setActivityToken, startAround, stopAround } from "../engine/around.js";
import { ensureUser } from "../engine/me.js";
import { loadAroundView } from "../views.js";
import * as schema from "./schemas.js";

const minutes = { type: "integer", minimum: MIN_AROUND_MINUTES, maximum: MAX_AROUND_MINUTES };

export function aroundRoutes(app: FastifyInstance, ctx: Context): void {
  app.post<{ Body: { durationMinutes: number } }>(
    "/around/start",
    { schema: { body: schema.body({ durationMinutes: minutes }, ["durationMinutes"]) } },
    async (request) => {
      await ensureUser(ctx, request.identity);
      const user = await startAround(ctx, request.identity.uid, request.body.durationMinutes);
      return { around: await loadAroundView(ctx, user) };
    },
  );

  app.post<{ Body: { minutes: number } }>(
    "/around/extend",
    { schema: { body: schema.body({ minutes }, ["minutes"]) } },
    async (request) => {
      const user = await extendAround(ctx, request.identity.uid, request.body.minutes);
      return { around: await loadAroundView(ctx, user) };
    },
  );

  app.post("/around/stop", async (request) => {
    await stopAround(ctx, request.identity.uid);
    return { around: null };
  });

  app.post<{ Body: { token: string } }>(
    "/around/activity-token",
    { schema: { body: schema.body({ token: schema.pushToken }, ["token"]) } },
    async (request) => {
      await setActivityToken(ctx, request.identity.uid, request.body.token);
      return { ok: true };
    },
  );
}
