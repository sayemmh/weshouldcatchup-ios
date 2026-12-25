import { FieldPath, FieldValue, type Query, type WriteBatch } from "firebase-admin/firestore";
import { transact, type Context } from "../context.js";
import { MINUTE } from "../domain/timing.js";
import {
  Blocks,
  Calls,
  Invites,
  Offers,
  Pairs,
  Reports,
  Users,
  otherIn,
  parsePair,
} from "../store/model.js";
import { jobId, JOBS, type Job } from "../store/unit.js";
import { closeOffer, endAround, endCall, liveCallOf } from "./transitions.js";

const DELETED = "deleted";
const BATCH_SIZE = 400;

/**
 * Deletion in two steps. The first is one transaction: nobody can reach this person any more,
 * and anyone in a call with them is free. The second erases everything they left behind. If it
 * is cut short, the job runs it again, so an account is never half deleted for good.
 */
export async function deleteAccount(ctx: Context, userId: string): Promise<void> {
  await transact(ctx, async (unit) => {
    unit.schedule("delete_account", userId, unit.now + MINUTE);
    const user = await unit.get(Users, userId);
    if (!user) return;
    const call = await liveCallOf(unit, user);
    if (call) await endCall(unit, call, userId);
    await endAround(unit, user, { mayNudge: false });
    if (user.holding) await closeOffer(unit, user.holding.offerId, "recipient_left");
    user.fcmToken = null;
    user.deletedAt ??= unit.nowIso;
  });

  try {
    await erase(ctx, userId);
  } catch (err) {
    ctx.log.error({ err, ref: userId }, "Account deletion was cut short and will be retried");
  }
}

export async function finishDeletingAccount(ctx: Context, job: Job): Promise<void> {
  await erase(ctx, job.ref);
}

async function erase(ctx: Context, userId: string): Promise<void> {
  const { db } = ctx;
  const col = (collection: { name: string }) => db.collection(collection.name);

  // Pairs go completely, with any name typed in the first version. Friends forget them too.
  const pairs = [
    ...(await col(Pairs).where("userA", "==", userId).get()).docs,
    ...(await col(Pairs).where("userB", "==", userId).get()).docs,
  ];
  for (const doc of pairs) {
    const friendId = otherIn(parsePair(doc.id, doc.data()), userId);
    if (friendId) await forget(ctx, friendId, userId, doc.id);
  }
  await inBatches(ctx, pairs.length, (batch, i) => batch.delete(pairs[i]!.ref));

  const offers = col(Offers);
  await forEach(ctx, offers.where("fromId", "==", userId), (batch, ref) => batch.delete(ref));
  await forEach(ctx, offers.where("toId", "==", userId), (batch, ref) => batch.delete(ref));

  const invites = col(Invites);
  await forEach(ctx, invites.where("inviterId", "==", userId), (batch, ref) => batch.delete(ref));
  await forEach(ctx, invites.where("acceptedBy", "==", userId), (batch, ref) =>
    batch.update(ref, { acceptedBy: null }),
  );

  await forEach(ctx, col(Blocks).where("users", "array-contains", userId), (batch, ref) =>
    batch.delete(ref),
  );

  // The other person keeps the call in their history, without knowing who it was.
  await forEach(ctx, col(Calls).where("participants", "array-contains", userId), (batch, ref, data) => {
    const participants = (data.participants as string[]).map((id) => (id === userId ? DELETED : id));
    const mine = ["joinedAt", "lastSeenAt", "talkedAt"]
      .filter((field) => (data[field] as Data | undefined)?.[userId] !== undefined)
      .flatMap((field) => [new FieldPath(field, userId), FieldValue.delete()]);
    batch.update(ref, "participants", participants, "catchupId", null, ...mine);
  });

  // What they reported still matters. What was said about them goes, except that it happened.
  const reports = col(Reports);
  await forEach(ctx, reports.where("reporterId", "==", userId), (batch, ref) =>
    batch.update(ref, { reporterId: null, catchupId: null }),
  );
  await forEach(ctx, reports.where("reportedUserId", "==", userId), (batch, ref) =>
    batch.update(ref, { reportedUserId: null, catchupId: null, details: null }),
  );

  await ctx.auth.delete(userId);

  const batch = db.batch();
  batch.delete(col(Users).doc(userId));
  for (const type of ["next_offer", "around_end", "friend_free", "delete_account"] as const) {
    batch.delete(db.collection(JOBS).doc(jobId(type, userId)));
  }
  await batch.commit();
}

/** Removes the short-lived traces of someone from a friend's own document. */
async function forget(
  ctx: Context,
  friendId: string,
  userId: string,
  pairId: string,
): Promise<void> {
  await transact(ctx, async (unit) => {
    const friend = await unit.get(Users, friendId);
    if (!friend) return;
    if (friend.notified) {
      friend.notified.from = friend.notified.from.filter((id) => id !== userId);
    }
    if (friend.around) {
      friend.around.offered = friend.around.offered.filter((id) => id !== userId);
      friend.around.missedPairIds = friend.around.missedPairIds.filter((id) => id !== pairId);
    }
  });
}

type Data = FirebaseFirestore.DocumentData;
type Ref = FirebaseFirestore.DocumentReference;

async function forEach(
  ctx: Context,
  query: Query,
  write: (batch: WriteBatch, ref: Ref, data: Data) => void,
): Promise<void> {
  const { docs } = await query.get();
  await inBatches(ctx, docs.length, (batch, i) => write(batch, docs[i]!.ref, docs[i]!.data()));
}

async function inBatches(
  ctx: Context,
  total: number,
  write: (batch: WriteBatch, index: number) => void,
): Promise<void> {
  for (let start = 0; start < total; start += BATCH_SIZE) {
    const batch = ctx.db.batch();
    for (let i = start; i < Math.min(start + BATCH_SIZE, total); i++) write(batch, i);
    await batch.commit();
  }
}
