import { getLiveUsers, updateUser } from "./firestoreService.js";
import { startRotation, cancelRotation, hasActiveRotation } from "./rotationEngine.js";
import { sendStillAround } from "./pushService.js";

/**
 * Self-healing sweep over everyone who is currently around.
 *
 * Availability is an on/off presence flag with no expiry, and rotation loops
 * live in this instance's memory. The sweep keeps both honest:
 *
 *   1. Reconstructs rotation loops dropped by a restart/redeploy — a user who
 *      flipped "I'm around" before a deploy keeps getting matched after it.
 *   2. Drives the soft check-in: after a long stretch of being around with no
 *      app activity, send a gentle "still around?" push; if that goes ignored
 *      for another long stretch, quietly pause availability. The push is the
 *      advance warning, so the pause never surprises anyone mid-use.
 *   3. Honors legacy timed-window docs (old liveTTL values) by expiring them.
 *
 * Designed for Cloud Run with min-instances=1, max-instances=1 — one instance
 * owns all loops, so no cross-instance lease is needed.
 */

const SWEEP_INTERVAL_MS = 60_000;

/** How long around-with-no-activity before the "still around?" check-in. */
const STILL_AROUND_AFTER_MS = 12 * 60 * 60 * 1000; // 12h

/** How long the check-in can go ignored before availability quietly pauses. */
const AUTO_PAUSE_AFTER_MS = 12 * 60 * 60 * 1000; // another 12h

export async function sweepLiveUsers(): Promise<void> {
  const liveUsers = await getLiveUsers();

  for (const user of liveUsers) {
    const now = Date.now();

    // --- Legacy timed-window docs: expire old liveTTL values. ---
    if (user.liveTTL && new Date(user.liveTTL).getTime() <= now) {
      console.log(`[Sweeper] Legacy liveTTL expired for ${user.id}, flipping idle`);
      cancelRotation(user.id);
      await setIdle(user.id);
      continue;
    }

    // --- Soft check-in / auto-pause. ---
    // Activity anchor: the later of "went around" and "last opened the app".
    const anchor = Math.max(
      user.liveSince ? new Date(user.liveSince).getTime() : 0,
      user.lastActiveAt ? new Date(user.lastActiveAt).getTime() : 0,
    );

    if (user.stillAroundSentAt) {
      const sentAt = new Date(user.stillAroundSentAt).getTime();
      // App activity since the check-in clears it (handled in /me), so a
      // still-set timestamp older than the grace period means it was ignored.
      if (now - sentAt > AUTO_PAUSE_AFTER_MS) {
        console.log(`[Sweeper] Check-in ignored by ${user.id}, quietly pausing availability`);
        cancelRotation(user.id);
        await setIdle(user.id);
        continue;
      }
    } else if (anchor > 0 && now - anchor > STILL_AROUND_AFTER_MS && user.fcmToken) {
      console.log(`[Sweeper] Sending still-around check-in to ${user.id}`);
      await updateUser(user.id, {
        stillAroundSentAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      sendStillAround(user.fcmToken, user.id).catch((err) => {
        console.error(`[Sweeper] Failed still-around push to ${user.id}:`, err);
      });
    }

    // --- Reconstruct rotation loops dropped by a restart/redeploy. ---
    if (!hasActiveRotation(user.id)) {
      console.log(`[Sweeper] Reconstructing rotation loop for ${user.id}`);
      startRotation(user.id).catch((err) => {
        console.error(`[Sweeper] Reconstructed rotation error for ${user.id}:`, err);
      });
    }
  }
}

async function setIdle(userId: string): Promise<void> {
  await updateUser(userId, {
    status: "idle",
    liveSince: null,
    liveTTL: null,
    stillAroundSentAt: null,
    resumeAroundAfterCall: null,
    updatedAt: new Date().toISOString(),
  });
}

/**
 * Start the periodic sweep. Called once at server startup.
 * `unref()` so the timer never blocks a graceful shutdown.
 */
export function startSweeper(): void {
  const timer = setInterval(() => {
    sweepLiveUsers().catch((err) => {
      console.error("[Sweeper] Sweep failed:", err);
    });
  }, SWEEP_INTERVAL_MS);
  timer.unref();
  // Run one sweep shortly after boot so loops dropped by a redeploy resume fast.
  const kickoff = setTimeout(() => {
    sweepLiveUsers().catch((err) => {
      console.error("[Sweeper] Initial sweep failed:", err);
    });
  }, 5_000);
  kickoff.unref();
}
