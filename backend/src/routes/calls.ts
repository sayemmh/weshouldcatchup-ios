import type { FastifyInstance } from "fastify";
import { authMiddleware } from "../middleware/auth.js";
import {
  getUser,
  updateUser,
  getCatchUp,
  updateCatchUp,
  getCall,
  updateCall,
} from "../services/firestoreService.js";
import { generateAgoraToken } from "../services/agoraTokenService.js";
import { startRotation } from "../services/rotationEngine.js";
import { sendCallReady, sendCallEnded } from "../services/pushService.js";
import type {
  AcceptPingRequest,
  AcceptPingResponse,
  JoinCallRequest,
  JoinCallResponse,
  EndCallRequest,
  EndCallResponse,
} from "../types/index.js";

/**
 * Call lifecycle routes: accepting a ping (starting the Agora call)
 * and ending a call (recording duration and resetting user states).
 */
export default async function callsRoutes(fastify: FastifyInstance): Promise<void> {
  // ---------- POST /accept-ping ----------
  fastify.post<{ Body: AcceptPingRequest; Reply: AcceptPingResponse }>(
    "/accept-ping",
    { preHandler: authMiddleware },
    async (request, reply) => {
      const { userId } = request;
      const { catchupId, callId } = request.body ?? {} as AcceptPingRequest;

      if (!catchupId || !callId) {
        return reply.code(400).send({ error: "catchupId and callId are required" } as any);
      }

      // Validate catch-up exists and is active.
      const catchup = await getCatchUp(catchupId);
      if (!catchup || catchup.status !== "active") {
        return reply.code(404).send({ error: "Active catch-up not found" } as any);
      }

      // Use the pre-created call doc from the rotation engine instead of creating a duplicate.
      const existingCall = await getCall(callId);
      if (!existingCall) {
        return reply.code(404).send({ error: "Call not found" } as any);
      }
      if (existingCall.endedAt) {
        return reply.code(410).send({ error: "This call already ended" } as any);
      }

      // Determine the other participant (User A — the one who went live).
      const otherUserId = catchup.userA === userId ? catchup.userB : catchup.userA;

      // Validate both users exist.
      const [caller, callee] = await Promise.all([getUser(userId), getUser(otherUserId)]);
      if (!caller || !callee) {
        return reply.code(404).send({ error: "One or both users not found" } as any);
      }

      // If the live user already got matched with someone else (stale ping),
      // don't let a second acceptor hijack the call.
      if (callee.status === "in_call") {
        return reply.code(409).send({ error: "They're already on a call" } as any);
      }

      // Generate Agora token for User B using the existing channel.
      const agoraToken = generateAgoraToken(existingCall.agoraChannel, 0);

      // Mark the call as started now.
      const now = new Date().toISOString();
      await updateCall(callId, { startedAt: now });

      // Set both users to "in_call". Anyone who was around when the call
      // started returns to around afterwards (one toggle covers a whole walk
      // of catch-ups) — remember that here so /end-call can restore it.
      await Promise.all([
        updateUser(userId, {
          status: "in_call",
          liveSince: null,
          liveTTL: null,
          resumeAroundAfterCall: caller.status === "live",
          stillAroundSentAt: null,
          updatedAt: now,
        }),
        updateUser(otherUserId, {
          status: "in_call",
          liveSince: null,
          liveTTL: null,
          resumeAroundAfterCall: callee.status === "live",
          stillAroundSentAt: null,
          updatedAt: now,
        }),
      ]);

      // Send call_ready push to User A (the live user = otherUserId = callee).
      // caller = User B (acceptor), callee = User A (live user).
      if (callee.fcmToken) {
        try {
          await sendCallReady(callee.fcmToken, caller.displayName, userId, catchupId, callId);
        } catch (err) {
          console.error("Failed to send call_ready push:", err);
        }
      }

      return {
        agoraChannel: existingCall.agoraChannel,
        agoraToken,
        callId,
      };
    },
  );

  // ---------- POST /join-call ----------
  fastify.post<{ Body: JoinCallRequest; Reply: JoinCallResponse }>(
    "/join-call",
    { preHandler: authMiddleware },
    async (request, reply) => {
      const { userId } = request;
      const { callId } = request.body ?? {} as JoinCallRequest;

      if (!callId) {
        return reply.code(400).send({ error: "callId is required" } as any);
      }

      const call = await getCall(callId);
      if (!call) {
        return reply.code(404).send({ error: "Call not found" } as any);
      }

      // Verify the requesting user is a participant.
      if (!call.participants.includes(userId)) {
        return reply.code(403).send({ error: "You are not a participant of this call" } as any);
      }

      // Generate Agora token for this user using the existing channel.
      const agoraToken = generateAgoraToken(call.agoraChannel, 0);

      return {
        agoraChannel: call.agoraChannel,
        agoraToken,
        callId,
      };
    },
  );

  // ---------- POST /end-call ----------
  fastify.post<{ Body: EndCallRequest; Reply: EndCallResponse }>(
    "/end-call",
    { preHandler: authMiddleware },
    async (request, reply) => {
      const { userId } = request;
      const { callId } = request.body ?? {} as EndCallRequest;

      if (!callId) {
        return reply.code(400).send({ error: "callId is required" } as any);
      }

      const call = await getCall(callId);
      if (!call) {
        return reply.code(404).send({ error: "Call not found" } as any);
      }

      // Verify the requesting user is a participant.
      if (!call.participants.includes(userId)) {
        return reply.code(403).send({ error: "You are not a participant of this call" } as any);
      }

      // Both sides call /end-call; only the first one runs the side effects
      // (duration, caught-up flag, status restore). The second gets the
      // recorded duration back and changes nothing.
      if (call.endedAt) {
        return { duration: call.duration ?? 0 };
      }

      // Compute duration in seconds.
      const now = new Date();
      const startedAt = new Date(call.startedAt);
      const durationSeconds = Math.round((now.getTime() - startedAt.getTime()) / 1000);

      // Update the call document.
      await updateCall(callId, {
        endedAt: now.toISOString(),
        duration: durationSeconds,
      });

      // Update the catch-up document with last call info.
      const catchup = await getCatchUp(call.catchupId);
      if (catchup) {
        await updateCatchUp(call.catchupId, {
          lastCallAt: now.toISOString(),
          callCount: catchup.callCount + 1,
          // The pair has now caught up — auto-archive them to the Caught Up list.
          // Clear any stale re-catch request that led to this call.
          caughtUp: true,
          recatchRequestedBy: null,
        });
      }

      // Restore each participant: anyone who was around before the call goes
      // back to around (and their rotation resumes — the pair they just caught
      // up with is now caughtUp, so they won't re-ping each other). Everyone
      // else returns to idle.
      const nowISO = now.toISOString();
      await Promise.all(
        call.participants.map(async (uid) => {
          const participant = await getUser(uid);
          if (participant?.resumeAroundAfterCall) {
            await updateUser(uid, {
              status: "live",
              liveSince: nowISO,
              liveTTL: null,
              lastActiveAt: nowISO,
              stillAroundSentAt: null,
              resumeAroundAfterCall: null,
              updatedAt: nowISO,
            });
            startRotation(uid).catch((err) => {
              request.log.error({ err, uid }, "Post-call rotation restart error");
            });
          } else {
            await updateUser(uid, {
              status: "idle",
              resumeAroundAfterCall: null,
              updatedAt: nowISO,
            });
          }
        }),
      );

      // Notify the OTHER participant that the call ended (backup for Agora disconnect).
      const otherUserId = call.participants.find((uid) => uid !== userId);
      if (otherUserId) {
        const otherUser = await getUser(otherUserId);
        if (otherUser?.fcmToken) {
          const callerUser = await getUser(userId);
          const callerName = callerUser?.displayName ?? "Someone";
          try {
            await sendCallEnded(otherUser.fcmToken, callerName, callId, durationSeconds);
          } catch (err) {
            console.error("Failed to send call_ended push:", err);
          }
        }
      }

      return { duration: durationSeconds };
    },
  );
}
