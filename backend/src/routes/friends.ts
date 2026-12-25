import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Context } from "../context.js";
import { isAround, returnsAt } from "../domain/matching.js";
import { cleanNote, escapeHtml } from "../domain/text.js";
import { DEFAULT_RHYTHM_DAYS, MAX_RHYTHM_DAYS, toIso, toMs } from "../domain/timing.js";
import { talkTo } from "../engine/calls.js";
import {
  answerRequest,
  blockUser,
  removeFriend,
  requestFriend,
  setRhythm,
  unblockUser,
} from "../engine/friends.js";
import { ensureUser } from "../engine/me.js";
import { nameOf } from "../engine/transitions.js";
import { badRequest, notFound } from "../errors.js";
import {
  Blocks,
  Invites,
  Pairs,
  Reports,
  isInPair,
  otherIn,
  parseBlock,
  parseInvite,
  parsePair,
  type Pair,
  type Report,
} from "../store/model.js";
import { blockedWith, getUsers, pairsOf } from "../store/queries.js";
import { personView } from "../views.js";
import { inviteUrl } from "./invites.js";
import * as schema from "./schemas.js";

/** The caller's own choice, and when the pair comes back given both choices. */
const rhythmView = (pair: Pair, me: string, now: number) => {
  const back = returnsAt(pair, now);
  return {
    rhythmDays: pair.rhythm[me] ?? DEFAULT_RHYTHM_DAYS,
    returnsAt: back === null ? null : toIso(back),
  };
};

export function friendRoutes(app: FastifyInstance, ctx: Context): void {
  const pairParams = schema.params("catchupId");

  app.get("/friends", async (request) => {
    const me = request.identity.uid;
    const now = ctx.clock.now();
    const [allPairs, blocked, inviteDocs] = await Promise.all([
      pairsOf(ctx.db, me, ["active", "requested"]),
      blockedWith(ctx.db, me),
      ctx.db
        .collection(Invites.name)
        .where("inviterId", "==", me)
        .where("status", "==", "open")
        .get(),
    ]);
    const pairs = allPairs.filter((pair) => !blocked.has(otherIn(pair, me)));
    const people = await getUsers(
      ctx.db,
      pairs.map((pair) => otherIn(pair, me)),
    );
    const known = pairs.flatMap((pair) => {
      const friend = people.get(otherIn(pair, me));
      return friend && !friend.deletedAt ? [{ pair, friend }] : [];
    });

    return {
      friends: known
        .filter(({ pair }) => pair.status === "active")
        .map(({ pair, friend }) => {
          // Someone on a call cannot be tapped, so they do not show as around.
          const around = isAround(friend, now) && !friend.currentCallId ? friend.around : null;
          return {
            catchupId: pair.id,
            user: personView(friend.id, friend),
            isAround: around !== null,
            aroundUntil: around?.endsAt ?? null,
            lastTalkedAt: pair.lastCallAt,
            callCount: pair.callCount,
            ...rhythmView(pair, me, now),
          };
        }),
      invites: inviteDocs.docs
        .map((doc) => parseInvite(doc.id, doc.data()))
        .filter(({ kind, expiresAt }) => kind === "personal" && expiresAt && toMs(expiresAt) > now)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(({ id, name, createdAt, expiresAt }) => ({
          token: id,
          url: inviteUrl(id),
          name,
          createdAt,
          expiresAt,
        })),
      requests: known
        .filter(({ pair }) => pair.status === "requested")
        .map(({ pair, friend }) => ({
          catchupId: pair.id,
          user: personView(friend.id, friend),
          direction: pair.requestedBy === me ? "outgoing" : "incoming",
        })),
    };
  });

  app.post<{ Params: { catchupId: string }; Body: { days: number } }>(
    "/friends/:catchupId/rhythm",
    {
      schema: {
        params: pairParams,
        body: schema.body(
          { days: { type: "integer", minimum: 0, maximum: MAX_RHYTHM_DAYS } },
          ["days"],
        ),
      },
    },
    async (request) => {
      const me = request.identity.uid;
      const pair = await setRhythm(ctx, me, request.params.catchupId, request.body.days);
      return { catchupId: pair.id, ...rhythmView(pair, me, ctx.clock.now()) };
    },
  );

  app.post<{ Params: { catchupId: string } }>(
    "/friends/:catchupId/remove",
    { schema: { params: pairParams } },
    async (request) => {
      await removeFriend(ctx, request.identity.uid, request.params.catchupId);
      return { ok: true };
    },
  );

  app.post<{ Params: { catchupId: string } }>(
    "/friends/:catchupId/talk",
    { schema: { params: pairParams } },
    async (request) => ({
      call: await talkTo(ctx, request.identity.uid, request.params.catchupId),
    }),
  );

  app.post<{ Body: { userId: string } }>(
    "/friends/request",
    {
      schema: { body: schema.body({ userId: schema.userId }, ["userId"]) },
      ...schema.perPerson(30, "1 hour"),
    },
    async (request) => {
      await ensureUser(ctx, request.identity);
      return requestFriend(ctx, request.identity.uid, request.body.userId);
    },
  );

  app.post<{ Params: { catchupId: string } }>(
    "/requests/:catchupId/approve",
    { schema: { params: pairParams } },
    async (request) => answerRequest(ctx, request.identity.uid, request.params.catchupId, true),
  );

  app.post<{ Params: { catchupId: string } }>(
    "/requests/:catchupId/decline",
    { schema: { params: pairParams } },
    async (request) => {
      await answerRequest(ctx, request.identity.uid, request.params.catchupId, false);
      return { ok: true };
    },
  );

  // ---------- Reports and blocks ----------

  app.post<{
    Params: { catchupId: string };
    Body: { reason: string; details?: string; block: boolean };
  }>(
    "/friends/:catchupId/report",
    {
      schema: {
        params: pairParams,
        body: schema.body(
          {
            reason: { type: "string", minLength: 1, maxLength: 100 },
            details: { type: "string", maxLength: 1000 },
            block: { type: "boolean", default: false },
          },
          ["reason"],
        ),
      },
      ...schema.perPerson(10, "1 hour"),
    },
    async (request) => {
      const me = request.identity.uid;
      const { catchupId } = request.params;
      const reason = cleanNote(request.body.reason);
      if (!reason) throw badRequest("Tell us what happened.");
      const snap = await ctx.db.collection(Pairs.name).doc(catchupId).get();
      const pair = snap.exists ? parsePair(snap.id, snap.data()!) : null;
      if (!pair || !isInPair(pair, me) || !otherIn(pair, me)) throw notFound();
      const reportedId = otherIn(pair, me);

      const report: Omit<Report, "id"> = {
        reporterId: me,
        reportedUserId: reportedId,
        catchupId,
        reason,
        details: cleanNote(request.body.details ?? ""),
        status: "pending",
        createdAt: toIso(ctx.clock.now()),
      };
      const reportId = randomUUID();
      await ctx.db.collection(Reports.name).doc(reportId).set(report);
      const people = await getUsers(ctx.db, [me, reportedId]);
      if (request.body.block && people.has(reportedId)) await blockUser(ctx, me, reportedId);

      if (ctx.ownerEmail) {
        const line = (label: string, value: string) =>
          `<p><strong>${label}:</strong> ${escapeHtml(value).replace(/\n/g, "<br>")}</p>`;
        ctx.email
          .send({
            to: ctx.ownerEmail,
            subject: "[WSCU] Someone was reported",
            html: [
              line("Reason", reason),
              ...(report.details ? [line("Details", report.details)] : []),
              line("Reported", `${nameOf(people.get(reportedId))} (${reportedId})`),
              line("By", `${nameOf(people.get(me))} (${me})`),
              line("Blocked too", request.body.block ? "Yes" : "No"),
              line("Report", reportId),
            ].join("\n"),
          })
          .catch((err: unknown) => request.log.error({ err, reportId }, "Report email failed"));
      }
      return { ok: true };
    },
  );

  app.post<{ Body: { userId: string } }>(
    "/blocks",
    { schema: { body: schema.body({ userId: schema.userId }, ["userId"]) } },
    async (request) => {
      await blockUser(ctx, request.identity.uid, request.body.userId);
      return { ok: true };
    },
  );

  app.get("/blocks", async (request) => {
    const me = request.identity.uid;
    const snap = await ctx.db.collection(Blocks.name).where("users", "array-contains", me).get();
    const mine = snap.docs
      .map((doc) => parseBlock(doc.id, doc.data()))
      .filter((block) => block.blockedBy[me])
      .map((block) => ({
        blockedAt: block.blockedBy[me]!,
        userId: block.users.find((id) => id !== me) ?? "",
      }));
    const people = await getUsers(
      ctx.db,
      mine.map((block) => block.userId),
    );
    return {
      blocks: mine.map(({ blockedAt, userId }) => ({
        user: personView(userId, people.get(userId)),
        blockedAt,
      })),
    };
  });

  app.post<{ Params: { userId: string } }>(
    "/blocks/:userId/remove",
    { schema: { params: schema.params("userId") } },
    async (request) => {
      await unblockUser(ctx, request.identity.uid, request.params.userId);
      return { ok: true };
    },
  );
}
