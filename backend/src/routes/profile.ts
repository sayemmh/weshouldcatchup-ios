import type { FastifyInstance } from "fastify";
import admin from "firebase-admin";
import { authMiddleware } from "../middleware/auth.js";
import { getUser, updateUser } from "../services/firestoreService.js";
import type { UserDoc } from "../types/index.js";

/**
 * Profile management routes.
 */
export default async function profileRoutes(fastify: FastifyInstance): Promise<void> {
  // ---------- POST /update-profile ----------
  fastify.post<{ Body: { displayName?: string } }>(
    "/update-profile",
    { preHandler: authMiddleware },
    async (request, reply) => {
      const { userId } = request;
      const { displayName } = request.body ?? {};

      if (!displayName || displayName.trim().length === 0) {
        return reply.code(400).send({ error: "displayName is required" });
      }

      const now = new Date().toISOString();

      // Check if user doc already exists
      const existingUser = await getUser(userId);

      if (existingUser) {
        // Update existing user
        await updateUser(userId, {
          displayName: displayName.trim(),
          updatedAt: now,
        });
      } else {
        // Create a complete user doc on first profile save (onboarding)
        const newUser: UserDoc = {
          phone: "",
          displayName: displayName.trim(),
          fcmToken: null,
          status: "idle",
          liveSince: null,
          liveTTL: null,
          queueOrder: null,
          createdAt: now,
          updatedAt: now,
        };
        await updateUser(userId, newUser);
      }

      return { status: "ok" };
    },
  );

  // ---------- GET /me ----------
  // Lightweight self-status check so the client can restore live state on launch.
  fastify.get(
    "/me",
    { preHandler: authMiddleware },
    async (request, reply) => {
      const { userId } = request;
      const user = await getUser(userId);
      if (!user) {
        return reply.code(404).send({ error: "User not found" });
      }

      // Opening the app while around counts as activity: it re-anchors the
      // soft check-in timer and clears any pending "still around?" state.
      if (user.status === "live") {
        updateUser(userId, {
          lastActiveAt: new Date().toISOString(),
          stillAroundSentAt: null,
        }).catch((err) => request.log.error({ err, userId }, "Failed to touch lastActiveAt"));
      }

      return {
        displayName: user.displayName,
        status: user.status,
        liveTTL: user.liveTTL,
        liveSince: user.liveSince ?? null,
        interruptionMode: user.interruptionMode ?? "normal",
      };
    },
  );

  // ---------- POST /delete-account ----------
  fastify.post(
    "/delete-account",
    { preHandler: authMiddleware },
    async (request) => {
      const { userId } = request;
      const db = admin.firestore();

      // Remove all catchups where user is either side
      const [asA, asB] = await Promise.all([
        db.collection("catchups").where("userA", "==", userId).get(),
        db.collection("catchups").where("userB", "==", userId).get(),
      ]);

      const batch = db.batch();
      for (const doc of [...asA.docs, ...asB.docs]) {
        batch.update(doc.ref, { status: "removed", removedBy: userId });
      }

      // Delete user document
      batch.delete(db.collection("users").doc(userId));
      await batch.commit();

      // Delete Firebase Auth account (ignore if already gone)
      try {
        await admin.auth().deleteUser(userId);
      } catch (err: unknown) {
        const code = (err as { code?: string }).code;
        if (code !== "auth/user-not-found") throw err;
      }

      return { status: "deleted" };
    },
  );

  // ---------- POST /update-fcm-token ----------
  fastify.post<{ Body: { fcmToken?: string } }>(
    "/update-fcm-token",
    { preHandler: authMiddleware },
    async (request, reply) => {
      const { userId } = request;
      const { fcmToken } = request.body ?? {};

      if (!fcmToken || fcmToken.trim().length === 0) {
        return reply.code(400).send({ error: "fcmToken is required" });
      }

      const now = new Date().toISOString();
      await updateUser(userId, {
        fcmToken: fcmToken.trim(),
        updatedAt: now,
      });

      return { status: "ok" };
    },
  );
}
