import type { FastifyInstance } from "fastify";
import type { Context } from "../context.js";
import { cleanName, MAX_NAME_LENGTH } from "../domain/text.js";
import {
  acceptInvite,
  assertUsable,
  cancelInvite,
  createInvite,
  myLink,
} from "../engine/friends.js";
import { ensureUser, phoneKeyFor, phoneKeyOf } from "../engine/me.js";
import { badRequest, notFound } from "../errors.js";
import { Invites, Users, otherIn, parseInvite, parseUser } from "../store/model.js";
import { blockedWith, getUser, getUsers, pairsOf } from "../store/queries.js";
import { personView } from "../views.js";
import * as schema from "./schemas.js";

export const SITE = "https://weshouldcatchup.app";
export const inviteUrl = (token: string): string => `${SITE}/invite/${token}`;

/** Firestore accepts at most this many values in one "in" filter. */
const IN_FILTER_LIMIT = 30;
/** The app sends this many at a time. */
const MAX_CONTACTS = 1000;

/** The only invite route without sign-in: what the web page shows before the app is installed. */
export function publicInviteRoutes(app: FastifyInstance, ctx: Context): void {
  app.get<{ Params: { token: string } }>(
    "/public/invites/:token",
    { schema: { params: schema.params("token") }, ...schema.perAddress(60, "1 minute") },
    async (request) => {
      const snap = await ctx.db.collection(Invites.name).doc(request.params.token).get();
      const invite = snap.exists ? parseInvite(snap.id, snap.data()!) : null;
      assertUsable(invite, ctx.clock.now());
      const inviter = await getUser(ctx.db, invite.inviterId);
      if (!inviter || inviter.deletedAt) throw notFound();
      return { inviterName: personView(inviter.id, inviter).name, kind: invite.kind };
    },
  );
}

export function inviteRoutes(app: FastifyInstance, ctx: Context): void {
  const token = { schema: { params: schema.params("token") } };

  app.post<{ Body: { name?: string; phoneHash?: string } }>(
    "/invites",
    {
      schema: { body: schema.body({ name: schema.name, phoneHash: schema.phoneHash }) },
      ...schema.perPerson(30, "1 hour"),
    },
    async (request) => {
      const { name, phoneHash } = request.body;
      const cleaned = name === undefined ? null : cleanName(name);
      if (name !== undefined && !cleaned) {
        throw badRequest(`Use a name of 1 to ${MAX_NAME_LENGTH} characters.`);
      }
      const phoneKey = phoneHash ? phoneKeyFor(ctx, phoneHash) : null;
      if (phoneKey && phoneKey === phoneKeyOf(ctx, request.identity)) {
        throw badRequest("That's your own number.");
      }
      await ensureUser(ctx, request.identity);
      const created = await createInvite(ctx, request.identity.uid, cleaned, phoneKey);
      return { token: created, url: inviteUrl(created) };
    },
  );

  app.post<{ Params: { token: string } }>("/invites/:token/cancel", token, async (request) => {
    await cancelInvite(ctx, request.identity.uid, request.params.token);
    return { ok: true };
  });

  app.post<{ Params: { token: string } }>(
    "/invites/:token/accept",
    { ...token, ...schema.perPerson(30, "1 hour") },
    async (request) => {
      await ensureUser(ctx, request.identity);
      return acceptInvite(ctx, request.identity.uid, request.params.token);
    },
  );

  /** Invites sent to the number this person verified, so they need no link to find them. */
  app.get("/invites/incoming", async (request) => {
    const me = request.identity.uid;
    const phoneKey = phoneKeyOf(ctx, request.identity);
    if (!phoneKey) return { invites: [] };
    const snap = await ctx.db.collection(Invites.name).where("phoneKey", "==", phoneKey).get();
    const now = ctx.clock.now();
    const open = snap.docs
      .map((doc) => parseInvite(doc.id, doc.data()))
      .filter((i) => i.status === "open" && Date.parse(i.expiresAt ?? "") > now);
    if (open.length === 0) return { invites: [] };

    const [inviters, blocked, pairs] = await Promise.all([
      getUsers(ctx.db, open.map((invite) => invite.inviterId)),
      blockedWith(ctx.db, me),
      pairsOf(ctx.db, me, ["active"]),
    ]);
    const friends = new Set(pairs.map((pair) => otherIn(pair, me)));
    return {
      invites: open
        .filter(({ inviterId }) => {
          const inviter = inviters.get(inviterId);
          return inviter && !inviter.deletedAt && !blocked.has(inviterId) && !friends.has(inviterId);
        })
        .map((invite) => ({
          token: invite.id,
          inviterName: personView(invite.inviterId, inviters.get(invite.inviterId)).name,
          createdAt: invite.createdAt,
          expiresAt: invite.expiresAt,
        })),
    };
  });

  const link = async (uid: string, reset: boolean) => {
    const current = await myLink(ctx, uid, reset);
    return { token: current, url: inviteUrl(current) };
  };
  app.get("/my-link", async (request) => {
    await ensureUser(ctx, request.identity);
    return link(request.identity.uid, false);
  });
  app.post("/my-link/reset", schema.perPerson(10, "1 hour"), async (request) => {
    await ensureUser(ctx, request.identity);
    return link(request.identity.uid, true);
  });

  /** Which contacts are here. Only people who allow it, and nobody blocked either way. */
  app.post<{ Body: { hashes: string[] } }>(
    "/contacts/match",
    {
      schema: {
        body: schema.body(
          { hashes: { type: "array", maxItems: MAX_CONTACTS, items: schema.phoneHash } },
          ["hashes"],
        ),
      },
      ...schema.perPerson(20, "1 hour"),
    },
    async (request) => {
      const me = request.identity.uid;
      const hashByKey = new Map(request.body.hashes.map((hash) => [phoneKeyFor(ctx, hash), hash]));
      const keys = [...hashByKey.keys()];
      const chunks: string[][] = [];
      for (let i = 0; i < keys.length; i += IN_FILTER_LIMIT) {
        chunks.push(keys.slice(i, i + IN_FILTER_LIMIT));
      }
      const [blocked, ...snaps] = await Promise.all([
        blockedWith(ctx.db, me),
        ...chunks.map((chunk) =>
          ctx.db.collection(Users.name).where("phoneKey", "in", chunk).get(),
        ),
      ]);
      return {
        matches: snaps
          .flatMap((snap) => snap.docs.map((doc) => parseUser(doc.id, doc.data())))
          .filter((u) => u.id !== me && u.discoverable && !u.deletedAt && !blocked.has(u.id))
          .map((u) => ({
            hash: hashByKey.get(u.phoneKey!)!,
            userId: u.id,
            name: personView(u.id, u).name,
          })),
      };
    },
  );
}
