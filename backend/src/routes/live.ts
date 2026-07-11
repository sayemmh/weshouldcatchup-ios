import type { FastifyInstance } from "fastify";
import { authMiddleware } from "../middleware/auth.js";
import { getUser, updateUser } from "../services/firestoreService.js";
import { startRotation, cancelRotation } from "../services/rotationEngine.js";
import type { GoLiveRequest, GoLiveResponse, InterruptionMode } from "../types/index.js";

/**
 * /go-live and /cancel-live routes.
 *
 * Availability is an on/off presence toggle: going live ("I'm around") sets the
 * user's status to "live" with NO expiry — it stays on until they tap Stop
 * (or ignore the soft check-in long enough; see sweeper.ts). Switching apps,
 * playing music, locking the phone, or closing the app never turn it off,
 * because the flag lives here on the server, not in a foreground process.
 */
export default async function liveRoutes(fastify: FastifyInstance): Promise<void> {
  // ---------- POST /go-live ----------
  fastify.post<{ Body: GoLiveRequest; Reply: GoLiveResponse }>(
    "/go-live",
    { preHandler: authMiddleware },
    async (request, reply) => {
      const { userId } = request;

      const user = await getUser(userId);
      if (!user) {
        return reply.code(404).send({ error: "User not found" } as any);
      }

      if (user.status === "in_call") {
        return reply.code(409).send({ error: "Cannot go live while in a call" } as any);
      }

      const body = request.body ?? {};
      const interruptionMode: InterruptionMode =
        body.interruptionMode === "gentle" ? "gentle" : "normal";

      const now = new Date().toISOString();

      await updateUser(userId, {
        status: "live",
        liveSince: now,
        liveTTL: null, // On until the user turns it off — no window.
        interruptionMode,
        lastActiveAt: now,
        stillAroundSentAt: null,
        resumeAroundAfterCall: null,
        lastLiveAt: now, // Powers the aggregate "friends around this week" hint.
        updatedAt: now,
      });

      // Fire-and-forget: start the rotation engine for this user.
      // We intentionally do NOT await this so the HTTP response returns immediately.
      startRotation(userId).catch((err) => {
        request.log.error({ err, userId }, "Rotation engine error");
      });

      return { status: "live", liveSince: now, interruptionMode };
    },
  );

  // ---------- POST /cancel-live ----------
  fastify.post(
    "/cancel-live",
    { preHandler: authMiddleware },
    async (request, reply) => {
      const { userId } = request;

      const user = await getUser(userId);
      if (!user) {
        return reply.code(404).send({ error: "User not found" });
      }

      // Cancel any in-progress rotation for this user.
      cancelRotation(userId);

      const now = new Date().toISOString();

      await updateUser(userId, {
        status: "idle",
        liveSince: null,
        liveTTL: null,
        stillAroundSentAt: null,
        resumeAroundAfterCall: null,
        updatedAt: now,
        // interruptionMode is intentionally kept — it's a sticky preference.
      });

      return { status: "idle" };
    },
  );
}
