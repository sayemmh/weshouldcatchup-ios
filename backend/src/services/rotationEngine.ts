import {
  getUser,
  updateUser,
  updateCatchUp,
  getPingableCatchUpsForUser,
  createCall,
} from "./firestoreService.js";
import { sendCatchUpPing, sendRotationUpdate, sendPingExpired } from "./pushService.js";
import type { CatchUpDoc, UserDoc } from "../types/index.js";

// ---------------------------------------------------------------------------
// In-memory rotation state
// ---------------------------------------------------------------------------

interface ColdPingRecord {
  count: number;
  lastAt: number; // epoch ms
}

interface RotationState {
  /** Set to true when cancelRotation() is called. The loop checks this flag. */
  cancelled: boolean;
  /** The timeout handle for the current wait so we can clear it. */
  currentTimeout: ReturnType<typeof setTimeout> | null;
  /** Resolves the current wait promise so we can break out early. */
  resolveWait: (() => void) | null;
  /**
   * Cold pings sent this around-session, keyed by catchupId. Caps how often a
   * not-around friend gets interrupted over an indefinite session.
   */
  coldPings: Map<string, ColdPingRecord>;
  /**
   * Mutual-live peers already pinged, keyed by peer userId -> their liveSince
   * when we pinged. We only re-ping if they went around *again* (new liveSince),
   * so a friend who stays around isn't nagged every re-scan cycle.
   */
  pingedLivePeers: Map<string, string>;
}

/**
 * Map of userId -> RotationState.
 * Stored in memory because rotation is a transient, server-side process.
 * The sweeper (see sweeper.ts) reconstructs loops for live users after a
 * restart/redeploy, so a lost entry here only means a brief pause in pinging —
 * the user stays discoverable via Firestore status the whole time.
 */
const activeRotations = new Map<string, RotationState>();

/** How long to wait for each pinged person to accept before moving on. */
const PING_WAIT_MS = 20_000;

/** How long to idle between re-scan cycles once the queue has been tried. */
const RESCAN_INTERVAL_MS = 45_000;

/** Minimum gap between cold pings to the same friend. */
const COLD_PING_COOLDOWN_MS = 45 * 60_000;

/** Max cold pings per friend per around-session — gentle, never nagging. */
const MAX_COLD_PINGS_PER_FRIEND = 2;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Start the rotation engine for a user who just went around.
 *
 * The loop runs for as long as the user's status is "live" (availability is an
 * on/off presence toggle — there is no expiry window). Each cycle:
 *   Pass A — ping queued friends who are ALSO currently around (mutual-live),
 *            deduped by their liveSince so nobody gets re-pinged every cycle.
 *   Pass B — (normal mode only) one gentle cold ping per remaining friend,
 *            capped and cooled down so an all-day session never spams anyone.
 *            Gentle mode ("only if a friend's already around") skips Pass B.
 *   Then idle briefly and re-scan, so friends who come around later surface.
 */
export async function startRotation(userId: string): Promise<void> {
  // Cancel any previous rotation for this user (shouldn't happen, but be safe).
  cancelRotation(userId);

  const state: RotationState = {
    cancelled: false,
    currentTimeout: null,
    resolveWait: null,
    coldPings: new Map(),
    pingedLivePeers: new Map(),
  };
  activeRotations.set(userId, state);

  try {
    await runRotationLoop(userId, state);
  } finally {
    // Only clean up our own entry — a newer rotation may have replaced us.
    if (activeRotations.get(userId) === state) {
      activeRotations.delete(userId);
    }
  }
}

/**
 * Cancel an in-progress rotation for the given user.
 * Called when the user taps Stop or when a call is established.
 */
export function cancelRotation(userId: string): void {
  const state = activeRotations.get(userId);
  if (!state) return;

  state.cancelled = true;

  // If we're in the middle of a wait, resolve it immediately.
  if (state.resolveWait) {
    state.resolveWait();
  }
  if (state.currentTimeout) {
    clearTimeout(state.currentTimeout);
  }

  activeRotations.delete(userId);
}

/**
 * Whether this instance is running a rotation loop for the user.
 * Used by the sweeper to reconstruct loops dropped by a restart/redeploy.
 */
export function hasActiveRotation(userId: string): boolean {
  return activeRotations.has(userId);
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Sort catch-ups by the user's custom queue order.
 * Any catch-ups not in the custom order are appended at the end using default priority.
 */
function sortByCustomOrder(
  catchups: (CatchUpDoc & { id: string })[],
  order: string[],
): (CatchUpDoc & { id: string })[] {
  const orderMap = new Map(order.map((id, idx) => [id, idx]));
  return [...catchups].sort((a, b) => {
    const aIdx = orderMap.get(a.id);
    const bIdx = orderMap.get(b.id);
    if (aIdx !== undefined && bIdx !== undefined) return aIdx - bIdx;
    if (aIdx !== undefined) return -1;
    if (bIdx !== undefined) return 1;
    // Fall back to default priority for unordered items.
    if (a.lastCallAt === null && b.lastCallAt !== null) return -1;
    if (a.lastCallAt !== null && b.lastCallAt === null) return 1;
    if (a.lastCallAt === null && b.lastCallAt === null) {
      return b.createdAt.localeCompare(a.createdAt);
    }
    return a.lastCallAt!.localeCompare(b.lastCallAt!);
  });
}

/**
 * Sort catch-ups by rotation priority:
 *   - lastCallAt === null first (never called).
 *   - Among nulls, newest catch-up first (createdAt desc).
 *   - Among non-nulls, oldest call first (lastCallAt asc).
 */
function sortByPriority(catchups: (CatchUpDoc & { id: string })[]): (CatchUpDoc & { id: string })[] {
  return [...catchups].sort((a, b) => {
    if (a.lastCallAt === null && b.lastCallAt !== null) return -1;
    if (a.lastCallAt !== null && b.lastCallAt === null) return 1;
    if (a.lastCallAt === null && b.lastCallAt === null) {
      return b.createdAt.localeCompare(a.createdAt);
    }
    return a.lastCallAt!.localeCompare(b.lastCallAt!);
  });
}

/**
 * Pre-create a call doc and ping the other user. Returns true if the ping was
 * accepted (rotation should stop). Shared by Pass A and Pass B.
 */
async function pingAndWait(
  userId: string,
  user: UserDoc,
  catchupId: string,
  otherUserId: string,
  otherUser: UserDoc,
  state: RotationState,
): Promise<boolean> {
  // Tell the around user who we're reaching out to so their UI updates.
  if (user.fcmToken) {
    const otherName = otherUser.displayName ?? "Someone";
    try {
      await sendRotationUpdate(user.fcmToken, otherName, otherUserId, userId);
    } catch (err) {
      console.error(`Failed to send rotation_update to user ${userId}:`, err);
    }
  }

  // Generate call details ahead of time so the pinged user can accept instantly.
  const agoraChannel = `catchup_${catchupId}_${Date.now()}`;
  const now = new Date().toISOString();

  const callId = await createCall({
    catchupId,
    participants: [userId, otherUserId],
    agoraChannel,
    startedAt: now,
    endedAt: null,
    duration: null,
  });

  try {
    await sendCatchUpPing(
      otherUser.fcmToken!,
      user.displayName,
      userId,
      catchupId,
      callId,
      otherUserId,
    );
  } catch (err) {
    console.error(`Failed to send ping to ${otherUserId}:`, err);
    return false; // Unreachable — caller moves on to the next person.
  }

  // Wait for a response. The accept-ping endpoint sets both users to
  // "in_call", which we detect by re-checking the caller's status.
  const accepted = await waitForAcceptance(userId, PING_WAIT_MS, state);
  if (state.cancelled) return accepted;

  if (!accepted && otherUser.fcmToken) {
    // Replace their notification with a guilt-free "they moved on" message.
    sendPingExpired(otherUser.fcmToken, userId, user.displayName, otherUserId).catch((err) => {
      console.error(`Failed to send ping_expired to ${otherUserId}:`, err);
    });
  }

  return accepted;
}

/**
 * The main rotation loop — repeats until the user stops being around.
 */
async function runRotationLoop(userId: string, state: RotationState): Promise<void> {
  console.log(`[RotationEngine] Starting rotation for user=${userId}`);

  while (!state.cancelled) {
    const user = await getUser(userId);
    if (!user) {
      console.log(`[RotationEngine] User ${userId} not found, aborting`);
      return;
    }

    // The user is no longer around (they stopped, got matched, or were paused).
    if (user.status !== "live") {
      console.log(`[RotationEngine] User ${userId} status=${user.status}, ending rotation`);
      return;
    }

    // Legacy timed-window docs: honor an old liveTTL if one is still set.
    if (user.liveTTL && new Date(user.liveTTL).getTime() <= Date.now()) {
      console.log(`[RotationEngine] Legacy liveTTL expired for ${userId}, flipping idle`);
      await updateUser(userId, {
        status: "idle",
        liveSince: null,
        liveTTL: null,
        updatedAt: new Date().toISOString(),
      });
      return;
    }

    // Refetched every cycle so new friends and accepted re-catches surface.
    const catchups = await getPingableCatchUpsForUser(userId);
    const customOrder = user.queueOrder ?? null;
    const sorted = customOrder && customOrder.length > 0
      ? sortByCustomOrder(catchups as (CatchUpDoc & { id: string })[], customOrder)
      : sortByPriority(catchups as (CatchUpDoc & { id: string })[]);

    // Mode is read fresh each cycle so a settings change applies immediately.
    const gentleMode = user.interruptionMode === "gentle";

    // ------------------------------------------------------------------
    // PASS A: friends who are ALSO around right now (mutual-live).
    // Always preferred over interrupting someone — runs in both modes.
    // ------------------------------------------------------------------
    for (const catchup of sorted) {
      if (state.cancelled) return;

      const otherUserId = catchup.userA === userId ? catchup.userB : catchup.userA;
      const otherUser = await getUser(otherUserId);

      if (!otherUser || otherUser.status !== "live" || !otherUser.fcmToken) continue;

      // Don't re-ping someone who has stayed around since our last ping —
      // only if they went around again (fresh liveSince).
      const peerLiveSince = otherUser.liveSince ?? "unknown";
      if (state.pingedLivePeers.get(otherUserId) === peerLiveSince) continue;

      console.log(`[RotationEngine] Mutual-live match! Pinging ${otherUserId} for ${userId}`);
      state.pingedLivePeers.set(otherUserId, peerLiveSince);

      const accepted = await pingAndWait(userId, user, catchup.id, otherUserId, otherUser, state);
      if (state.cancelled) return;

      if (accepted) {
        cancelRotation(otherUserId);
        return; // Rotation complete — a match was found.
      }

      console.log(`[RotationEngine] Mutual-live ping to ${otherUserId} not accepted, moving on`);
      // Both were around, no call happened — record the near-miss for the
      // (heavily rate-limited) missed-connection nudge.
      updateCatchUp(catchup.id, { lastMissedOverlapAt: new Date().toISOString() }).catch((err) => {
        console.error(`Failed to record missed overlap for ${catchup.id}:`, err);
      });
    }

    // ------------------------------------------------------------------
    // PASS B: gentle cold pings to friends who aren't around (normal mode
    // only). Capped per friend per session + a long cooldown, so being
    // around all afternoon never turns into nagging.
    // ------------------------------------------------------------------
    if (!gentleMode) {
      for (const catchup of sorted) {
        if (state.cancelled) return;

        const otherUserId = catchup.userA === userId ? catchup.userB : catchup.userA;
        const otherUser = await getUser(otherUserId);

        // Skip users we can't reach, users in a call, and users who are live
        // (Pass A owns those).
        if (!otherUser || otherUser.status !== "idle" || !otherUser.fcmToken) {
          continue;
        }

        const record = state.coldPings.get(catchup.id);
        if (record) {
          if (record.count >= MAX_COLD_PINGS_PER_FRIEND) continue;
          if (Date.now() - record.lastAt < COLD_PING_COOLDOWN_MS) continue;
        }

        console.log(`[RotationEngine] Cold ping ${otherUserId} (attempt ${(record?.count ?? 0) + 1})`);
        state.coldPings.set(catchup.id, {
          count: (record?.count ?? 0) + 1,
          lastAt: Date.now(),
        });

        const accepted = await pingAndWait(userId, user, catchup.id, otherUserId, otherUser, state);
        if (state.cancelled) return;
        if (accepted) return;
      }
    }

    // ------------------------------------------------------------------
    // Nothing matched this cycle. Idle briefly, then re-scan — someone in
    // the queue may come around at any moment.
    // ------------------------------------------------------------------
    await interruptibleSleep(RESCAN_INTERVAL_MS, state);
  }
}

/**
 * Wait up to `ms` milliseconds for the pinged user to accept.
 *
 * We detect acceptance by polling the caller's user status. If it flips to
 * "in_call", someone accepted. In a production system you might use a
 * Firestore onSnapshot listener for lower latency; polling every 3 seconds
 * is a pragmatic starting point.
 *
 * Returns true if the call was accepted, false on timeout.
 */
async function waitForAcceptance(
  userId: string,
  ms: number,
  state: RotationState,
): Promise<boolean> {
  const deadline = Date.now() + ms;

  while (Date.now() < deadline) {
    if (state.cancelled) return false;

    const user = await getUser(userId);
    if (user?.status === "in_call") return true;

    await interruptibleSleep(3_000, state);
  }

  return false;
}

/**
 * Sleep that cancelRotation() can break out of immediately.
 */
async function interruptibleSleep(ms: number, state: RotationState): Promise<void> {
  if (state.cancelled) return;
  await new Promise<void>((resolve) => {
    state.resolveWait = resolve;
    state.currentTimeout = setTimeout(resolve, ms);
  });
  state.resolveWait = null;
  state.currentTimeout = null;
}
