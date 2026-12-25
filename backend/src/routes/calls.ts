import type { FastifyInstance } from "fastify";
import { FieldPath } from "firebase-admin/firestore";
import type { Context } from "../context.js";
import { DELETED_NAME } from "../domain/text.js";
import {
  acceptOffer,
  declineOffer,
  hangUp,
  heartbeat,
  joinCall,
  joinedCall,
} from "../engine/calls.js";
import { Calls, isLive, parseCall, type Call } from "../store/model.js";
import { getUsers } from "../store/queries.js";
import { personView } from "../views.js";
import * as schema from "./schemas.js";

const HISTORY_LENGTH = 50;

const progress = ({ id, state, durationSeconds }: Call) => ({ callId: id, state, durationSeconds });

export function callRoutes(app: FastifyInstance, ctx: Context): void {
  const offer = { schema: { params: schema.params("offerId") } };
  const call = { schema: { params: schema.params("callId") } };

  app.post<{ Params: { offerId: string } }>("/offers/:offerId/accept", offer, async (request) => ({
    call: await acceptOffer(ctx, request.identity.uid, request.params.offerId),
  }));

  app.post<{ Params: { offerId: string } }>("/offers/:offerId/decline", offer, async (request) => {
    await declineOffer(ctx, request.identity.uid, request.params.offerId);
    return { ok: true };
  });

  app.post<{ Params: { callId: string } }>("/calls/:callId/join", call, async (request) =>
    joinCall(ctx, request.identity.uid, request.params.callId),
  );

  app.post<{ Params: { callId: string } }>("/calls/:callId/joined", call, async (request) =>
    progress(await joinedCall(ctx, request.identity.uid, request.params.callId)),
  );

  app.post<{ Params: { callId: string } }>("/calls/:callId/heartbeat", call, async (request) =>
    progress(await heartbeat(ctx, request.identity.uid, request.params.callId)),
  );

  app.post<{ Params: { callId: string } }>("/calls/:callId/end", call, async (request) =>
    progress(await hangUp(ctx, request.identity.uid, request.params.callId)),
  );

  /** Only calls in which both people joined have a `talkedAt`, so missed ones never show. */
  app.get("/calls/history", async (request) => {
    const me = request.identity.uid;
    const snap = await ctx.db
      .collection(Calls.name)
      .orderBy(new FieldPath("talkedAt", me), "desc")
      .limit(HISTORY_LENGTH)
      .get();
    const calls = snap.docs.map((doc) => parseCall(doc.id, doc.data())).filter((c) => !isLive(c));
    const otherIn = (c: Call) => c.participants.find((id) => id !== me) ?? "";
    const people = await getUsers(ctx.db, calls.map(otherIn).filter(Boolean));
    return {
      calls: calls.map((c) => {
        const other = people.get(otherIn(c));
        return {
          callId: c.id,
          // The app expects an id to be text, so someone who is gone has an empty one.
          otherUser: other ? personView(other.id, other) : { id: "", name: DELETED_NAME },
          startedAt: c.connectedAt,
          durationSeconds: c.durationSeconds ?? 0,
        };
      }),
    };
  });
}
