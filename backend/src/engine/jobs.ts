import type { Context } from "../context.js";
import { transact } from "../context.js";
import {
  afterNotifying,
  canSendOffers,
  clearsAt,
  friendObstacles,
  inOrder,
  nextOfferAt,
  pairObstacles,
  type Candidate,
} from "../domain/matching.js";
import {
  CALL_CONNECT_MS,
  CHECK_IN_MS,
  HEARTBEAT_TIMEOUT_MS,
  OFFER_OPEN_MS,
  SECOND,
  toIso,
  toMs,
} from "../domain/timing.js";
import { TEST_FRIEND_ID } from "../domain/testFriend.js";
import { randomUUID } from "node:crypto";
import { Blocks, Calls, Offers, Pairs, Users, isLive, otherIn, type User } from "../store/model.js";
import { blockId, blockedWith, getUser, getUsers, pairsOf } from "../store/queries.js";
import { JOBS, type Job, type JobType } from "../store/unit.js";
import { finishDeletingAccount } from "./deleteAccount.js";
import { closeOffer, endAround, endCall, firstSilenceAt, nameOf, notify, showActivity } from "./transitions.js";

const MAX_JOBS_PER_TICK = 300;
const JOBS_AT_ONCE = 8;

type Handler = (ctx: Context, job: Job, now: number) => Promise<void>;

const handlers: Record<JobType, Handler> = {
  next_offer: sendNextOffer,
  offer_close: closeExpiredOffer,
  around_end: checkInOrTurnOff,
  call_check: checkCall,
  friend_free: wakeWaitingFriends,
  delete_account: finishDeletingAccount,
};

/**
 * Runs every timer that is due. All state is in Firestore and each job is claimed in the same
 * transaction as its effects, so ticking twice, from two instances, or after a restart changes
 * nothing. One failing job never stops the others.
 */
export async function tick(
  ctx: Context,
  now: number,
  jobsAtOnce = JOBS_AT_ONCE,
): Promise<number> {
  const due = await ctx.db
    .collection(JOBS)
    .where("dueAt", "<=", toIso(now))
    .orderBy("dueAt")
    .limit(MAX_JOBS_PER_TICK)
    .get();
  const queue = due.docs.map((doc) => ({ ...doc.data(), id: doc.id }) as Job);

  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      try {
        const handler = handlers[job.type];
        if (!handler) throw new Error(`Unknown job type ${job.type}`);
        await handler(ctx, job, now);
      } catch (err) {
        ctx.log.error({ err, job: job.type, ref: job.ref }, "Job failed");
        await retryLater(ctx, job, now);
      }
    }
  };
  await Promise.all(Array.from({ length: jobsAtOnce }, worker));
  return due.size;
}

/** A job that keeps failing waits longer each time, up to a minute, but is never dropped. */
async function retryLater(ctx: Context, job: Job, now: number): Promise<void> {
  const ref = ctx.db.collection(JOBS).doc(job.id);
  const wait = Math.min(3 * SECOND * 2 ** job.attempts, 60 * SECOND);
  try {
    await ctx.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.data()?.nonce !== job.nonce) return;
      tx.update(ref, { dueAt: toIso(now + wait), attempts: job.attempts + 1 });
    });
  } catch (err) {
    ctx.log.error({ err, job: job.type }, "Could not postpone a failed job");
  }
}

// ---------------------------------------------------------------------------
// Offers
// ---------------------------------------------------------------------------

/** Rules 1 to 4: offer the next friend, or work out when it is worth looking again. */
async function sendNextOffer(ctx: Context, job: Job, now: number): Promise<void> {
  const sender = await getUser(ctx.db, job.ref);
  if (!sender || !canSendOffers(sender, now) || nextOfferAt(sender.around, now) > now) {
    // Not now. Settle the timer against the current state: gone, or moved to the right time.
    await transact(
      ctx,
      async (unit) => {
        if (!(await unit.claim(job))) return;
        const current = await unit.get(Users, job.ref);
        if (current) unit.wake(current);
      },
      now,
    );
    return;
  }

  const { ready, lookAgainAt } = await findCandidates(ctx, sender, now);
  let lookAgain = lookAgainAt;
  for (const candidate of ready) {
    const result = await offerTo(ctx, job, candidate, now);
    if (result === "done") return;
    lookAgain = earliest(lookAgain, result.lookAgainAt);
  }

  // Nobody can be offered. If someone moved this job meanwhile, their time stands.
  await transact(
    ctx,
    async (unit) => {
      if (!(await unit.claimUnmoved(job)) || lookAgain === null) return;
      unit.schedule("next_offer", job.ref, Math.max(lookAgain, now + SECOND));
    },
    now,
  );
}

const earliest = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.min(a, b);

async function findCandidates(
  ctx: Context,
  sender: User,
  now: number,
): Promise<{ ready: Candidate[]; lookAgainAt: number | null }> {
  const [pairs, blocked] = await Promise.all([
    pairsOf(ctx.db, sender.id, ["active"]),
    blockedWith(ctx.db, sender.id),
  ]);
  let lookAgainAt: number | null = null;

  const possible = pairs.filter((pair) => {
    const obstacles = pairObstacles(sender, pair, blocked.has(otherIn(pair, sender.id)), now);
    if (obstacles.length > 0) lookAgainAt = earliest(lookAgainAt, clearsAt(obstacles));
    return obstacles.length === 0;
  });
  const friends = await getUsers(
    ctx.db,
    possible.map((pair) => otherIn(pair, sender.id)),
  );

  const ready: Candidate[] = [];
  for (const pair of possible) {
    const friend = friends.get(otherIn(pair, sender.id)) ?? null;
    const obstacles = friendObstacles(sender, friend, now);
    if (friend && obstacles.length === 0) ready.push({ pair, friend });
    else lookAgainAt = earliest(lookAgainAt, clearsAt(obstacles));
  }
  return { ready: inOrder(ready, now), lookAgainAt };
}

/** Checks everything again inside the transaction, since the search ran outside it. */
async function offerTo(
  ctx: Context,
  job: Job,
  candidate: Candidate,
  now: number,
): Promise<"done" | { lookAgainAt: number | null }> {
  const friendId = candidate.friend.id;
  return transact(
    ctx,
    async (unit) => {
      if (!(await unit.claim(job))) return "done";
      const [sender, friend] = await unit.getAll(Users, [job.ref, friendId]);
      const pair = await unit.get(Pairs, candidate.pair.id);
      const block = await unit.get(Blocks, blockId(job.ref, friendId));
      if (!sender || !canSendOffers(sender, now) || nextOfferAt(sender.around, now) > now) {
        if (sender) unit.wake(sender);
        return "done";
      }
      const obstacles = [
        ...(pair ? pairObstacles(sender, pair, block !== null, now) : []),
        ...friendObstacles(sender, friend ?? null, now),
      ];
      if (!pair || !friend || obstacles.length > 0) {
        unit.release(job); // for the next candidate
        return { lookAgainAt: pair ? clearsAt(obstacles) : null };
      }

      const offer = unit.create(Offers, {
        id: randomUUID(),
        fromId: sender.id,
        toId: friend.id,
        pairId: pair.id,
        sentAt: unit.nowIso,
        closesAt: toIso(now + OFFER_OPEN_MS),
        status: "open",
      });
      const { sentAt, closesAt } = offer;
      sender.around.open.push({ offerId: offer.id, toId: friend.id, sentAt, closesAt });
      sender.around.offered.push(friend.id);
      sender.around.lastOfferAt = sentAt;
      friend.holding = { offerId: offer.id, fromId: sender.id, sentAt, closesAt };
      // Trying things out with the test friend does not use up anyone's day.
      if (sender.id !== TEST_FRIEND_ID) friend.notified = afterNotifying(friend, sender.id, now);

      unit.schedule("offer_close", offer.id, toMs(closesAt));
      unit.wake(sender);
      notify(unit, friend, {
        type: "offer",
        offerId: offer.id,
        catchupId: pair.id,
        fromId: sender.id,
        fromName: nameOf(sender),
        closesAt,
      });
      return "done";
    },
    now,
  );
}

async function closeExpiredOffer(ctx: Context, job: Job, now: number): Promise<void> {
  await transact(
    ctx,
    async (unit) => {
      if (await unit.claim(job)) await closeOffer(unit, job.ref, "expired");
    },
    now,
  );
}

/**
 * Someone may be reachable again. Friends who are around and have not offered them yet look
 * again now, instead of everyone who is around asking over and over.
 */
async function wakeWaitingFriends(ctx: Context, job: Job, now: number): Promise<void> {
  const person = await getUser(ctx.db, job.ref);
  if (person && !person.deletedAt && person.fcmToken && !person.currentCallId) {
    const pairs = await pairsOf(ctx.db, person.id, ["active"]);
    const friends = await getUsers(
      ctx.db,
      pairs.map((pair) => otherIn(pair, person.id)),
    );
    for (const pair of pairs) {
      const friend = friends.get(otherIn(pair, person.id));
      if (!friend || !canSendOffers(friend, now)) continue;
      if (pairObstacles(friend, pair, false, now).length > 0) continue;
      await transact(
        ctx,
        async (unit) => {
          const current = await unit.get(Users, friend.id);
          if (current) unit.wake(current);
        },
        now,
      );
    }
  }
  await transact(ctx, async (unit) => void (await unit.claimUnmoved(job)), now);
}

// ---------------------------------------------------------------------------
// Being around
// ---------------------------------------------------------------------------

/** Rule 10: ask when the time is up, then turn off a minute later. */
async function checkInOrTurnOff(ctx: Context, job: Job, now: number): Promise<void> {
  await transact(
    ctx,
    async (unit) => {
      if (!(await unit.claim(job))) return;
      const user = await unit.get(Users, job.ref);
      // During a call, the end of the call decides (see endCall).
      if (!user?.around || user.currentCallId) return;
      const { around } = user;
      const endsAt = toMs(around.endsAt);
      const deadline = around.checkInExpiresAt ? toMs(around.checkInExpiresAt) : null;

      if (deadline === null && now < endsAt) {
        unit.schedule("around_end", user.id, endsAt);
      } else if (deadline !== null && now < deadline) {
        unit.schedule("around_end", user.id, deadline);
      } else if (deadline !== null || now >= endsAt + CHECK_IN_MS) {
        // No answer, or the server was down for the whole minute: asking now would be too late.
        await endAround(unit, user, { mayNudge: true });
        notify(unit, user, { type: "state_changed", reason: "around_ended" });
      } else {
        around.checkInExpiresAt = toIso(now + CHECK_IN_MS);
        unit.schedule("around_end", user.id, now + CHECK_IN_MS);
        unit.cancel("next_offer", user.id);
        notify(unit, user, {
          type: "check_in",
          sessionId: around.sessionId,
          expiresAt: around.checkInExpiresAt,
        });
        showActivity(unit, user, "checkIn", { alert: true });
      }
    },
    now,
  );
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

/** Rule 9: a call has a minute to connect, and then both people have to keep reporting in. */
async function checkCall(ctx: Context, job: Job, now: number): Promise<void> {
  await transact(
    ctx,
    async (unit) => {
      if (!(await unit.claim(job))) return;
      const call = await unit.get(Calls, job.ref);
      if (!call || !isLive(call)) return;
      const deadline =
        call.state === "connecting"
          ? toMs(call.createdAt) + CALL_CONNECT_MS
          : firstSilenceAt(call) + HEARTBEAT_TIMEOUT_MS;
      if (now >= deadline) await endCall(unit, call, null);
      else unit.schedule("call_check", call.id, deadline);
    },
    now,
  );
}

