import admin from "firebase-admin";
import type { UserDoc, CatchUpDoc, CallDoc } from "../types/index.js";

/**
 * Convenience reference to the Firestore instance.
 * firebase-admin must be initialized before these helpers are called
 * (done in src/index.ts at startup).
 */
function db(): admin.firestore.Firestore {
  return admin.firestore();
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

/**
 * Fetch a user document by ID.
 * Returns null if the document does not exist.
 */
export async function getUser(userId: string): Promise<UserDoc | null> {
  const doc = await db().collection("users").doc(userId).get();
  if (!doc.exists) return null;
  return doc.data() as UserDoc;
}

/**
 * Update (merge) fields on a user document.
 */
export async function updateUser(
  userId: string,
  data: Partial<UserDoc>,
): Promise<void> {
  await db().collection("users").doc(userId).set(data, { merge: true });
}

/**
 * All users currently marked "live" (around). Used by the sweeper to
 * reconstruct dropped rotation loops and drive the soft check-in.
 */
export async function getLiveUsers(): Promise<(UserDoc & { id: string })[]> {
  const snap = await db().collection("users").where("status", "==", "live").get();
  return snap.docs.map((doc) => ({ id: doc.id, ...(doc.data() as UserDoc) }));
}

/**
 * Active catch-ups with a missed mutual-live overlap since `sinceISO` —
 * candidates for the missed-connection nudge.
 */
export async function getRecentMissedOverlapCatchUps(
  sinceISO: string,
): Promise<(CatchUpDoc & { id: string })[]> {
  const snap = await db()
    .collection("catchups")
    .where("lastMissedOverlapAt", ">=", sinceISO)
    .get();
  return snap.docs
    .map((doc) => ({ id: doc.id, ...(doc.data() as CatchUpDoc) }))
    .filter((c) => c.status === "active");
}

/**
 * Clear a user's FCM token after FCM reports it stale/unregistered, so we
 * stop burning ping windows on unreachable devices.
 */
export async function clearUserFcmToken(userId: string): Promise<void> {
  await db().collection("users").doc(userId).set(
    { fcmToken: null, updatedAt: new Date().toISOString() },
    { merge: true },
  );
}

// ---------------------------------------------------------------------------
// Catch-Ups
// ---------------------------------------------------------------------------

/**
 * Fetch a single catch-up document by ID.
 * Returns null if the document does not exist.
 */
export async function getCatchUp(catchupId: string): Promise<(CatchUpDoc & { id: string }) | null> {
  const doc = await db().collection("catchups").doc(catchupId).get();
  if (!doc.exists) return null;
  return { id: doc.id, ...(doc.data() as CatchUpDoc) };
}

/**
 * Get all active catch-ups where the given user is either userA or userB.
 *
 * Firestore does not support OR queries across different fields in a single
 * query, so we run two queries in parallel and merge the results.
 */
export async function getVisibleCatchUpsForUser(
  userId: string,
): Promise<(CatchUpDoc & { id: string })[]> {
  const [activeA, activeB, pendingA] = await Promise.all([
    db()
      .collection("catchups")
      .where("userA", "==", userId)
      .where("status", "==", "active")
      .get(),
    db()
      .collection("catchups")
      .where("userB", "==", userId)
      .where("status", "==", "active")
      .get(),
    db()
      .collection("catchups")
      .where("userA", "==", userId)
      .where("status", "==", "pending")
      .get(),
  ]);

  const results: (CatchUpDoc & { id: string })[] = [];

  for (const doc of activeA.docs) {
    results.push({ id: doc.id, ...(doc.data() as CatchUpDoc) });
  }
  for (const doc of activeB.docs) {
    results.push({ id: doc.id, ...(doc.data() as CatchUpDoc) });
  }
  for (const doc of pendingA.docs) {
    results.push({ id: doc.id, ...(doc.data() as CatchUpDoc) });
  }

  // Deduplicate (shouldn't happen, but be safe).
  const seen = new Set<string>();
  return results.filter((r) => {
    if (seen.has(r.id)) return false;
    seen.add(r.id);
    return true;
  });
}

export async function getActiveCatchUpsForUser(
  userId: string,
): Promise<(CatchUpDoc & { id: string })[]> {
  const all = await getVisibleCatchUpsForUser(userId);
  return all.filter((c) => c.status === "active");
}

/**
 * A pair is "caught up" once they've actually had a call.
 * `caughtUp` is the source of truth when present; for pre-feature docs that lack
 * the field we derive it from callCount, so no backfill/migration is needed.
 * Accepting a re-catch sets caughtUp=false explicitly, which overrides callCount>0.
 */
export function isCaughtUp(c: CatchUpDoc): boolean {
  return c.caughtUp ?? c.callCount > 0;
}

/**
 * Active catch-ups the user has already caught up with — the "Caught Up" list.
 */
export async function getCaughtUpCatchUpsForUser(
  userId: string,
): Promise<(CatchUpDoc & { id: string })[]> {
  const active = await getActiveCatchUpsForUser(userId);
  return active.filter(isCaughtUp);
}

/**
 * Active catch-ups the user can still be pinged about when going live —
 * everything active that is NOT caught up.
 */
export async function getPingableCatchUpsForUser(
  userId: string,
): Promise<(CatchUpDoc & { id: string })[]> {
  const active = await getActiveCatchUpsForUser(userId);
  return active.filter((c) => !isCaughtUp(c));
}

/**
 * Update (merge) fields on a catch-up document.
 */
export async function updateCatchUp(
  catchupId: string,
  data: Partial<CatchUpDoc>,
): Promise<void> {
  await db().collection("catchups").doc(catchupId).set(data, { merge: true });
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

/**
 * Deterministic doc id for a block pair so a single document represents the
 * relationship regardless of who blocked whom (a block is mutual: once one
 * person blocks another, neither can re-pair).
 */
function blockPairId(userId1: string, userId2: string): string {
  return [userId1, userId2].sort().join("_");
}

/**
 * Record that `blockerId` blocked `blockedId`. Idempotent.
 */
export async function blockUsers(
  blockerId: string,
  blockedId: string,
): Promise<void> {
  const id = blockPairId(blockerId, blockedId);
  await db()
    .collection("blocks")
    .doc(id)
    .set(
      {
        users: [blockerId, blockedId].sort(),
        blockerId,
        blockedId,
        createdAt: new Date().toISOString(),
      },
      { merge: true },
    );
}

/**
 * True if either user has blocked the other.
 */
export async function isBlockedBetween(
  userId1: string,
  userId2: string,
): Promise<boolean> {
  const doc = await db().collection("blocks").doc(blockPairId(userId1, userId2)).get();
  return doc.exists;
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

/**
 * Create a new call document. Returns the auto-generated document ID.
 */
export async function createCall(data: CallDoc): Promise<string> {
  const docRef = await db().collection("calls").add(data);
  return docRef.id;
}

/**
 * Fetch a single call document by ID.
 * Returns null if the document does not exist.
 */
export async function getCall(callId: string): Promise<(CallDoc & { id: string }) | null> {
  const doc = await db().collection("calls").doc(callId).get();
  if (!doc.exists) return null;
  return { id: doc.id, ...(doc.data() as CallDoc) };
}

/**
 * Update (merge) fields on a call document.
 */
export async function updateCall(
  callId: string,
  data: Partial<CallDoc>,
): Promise<void> {
  await db().collection("calls").doc(callId).set(data, { merge: true });
}
