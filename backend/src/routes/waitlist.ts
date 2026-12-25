import type { FastifyInstance } from "fastify";
import type { Context } from "../context.js";
import { escapeHtml } from "../domain/text.js";
import { toIso } from "../domain/timing.js";
import { perAddress } from "./schemas.js";

const MAX_EMAIL_LENGTH = 254;
const MAX_COMMENT_LENGTH = 1000;
const FALLBACK_OWNER_EMAIL = "sayem@flexbone.ai";

/**
 * Waitlist signup for the website. Write-only on purpose: signups hold personal data, so there
 * is no route that reads them back. View them in the Firestore console. Its errors stay plain
 * strings, because the website shows them as they are.
 */
export function waitlistRoutes(app: FastifyInstance, ctx: Context): void {
  app.post("/waitlist-signup", perAddress(30, "1 minute"), async (request, reply) => {
    const { email, wantTestFlight, comment } = (request.body as {
      email?: string;
      wantTestFlight?: boolean;
      comment?: string;
    }) ?? {};

    if (!email || typeof email !== "string") {
      return reply.code(400).send({ error: "Email is required" });
    }
    const trimmed = email.trim().toLowerCase();
    if (trimmed.length > MAX_EMAIL_LENGTH || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      return reply.code(400).send({ error: "Invalid email" });
    }
    const note =
      typeof comment === "string" ? comment.trim().slice(0, MAX_COMMENT_LENGTH) || null : null;

    const waitlist = ctx.db.collection("waitlist");
    const existing = await waitlist.where("email", "==", trimmed).limit(1).get();
    if (!existing.empty) {
      return { duplicate: true, message: "Already signed up" };
    }

    await waitlist.add({
      email: trimmed,
      wantTestFlight: wantTestFlight === true,
      comment: note,
      createdAt: toIso(ctx.clock.now()),
    });
    const count = (await waitlist.count().get()).data().count;
    request.log.info({ total: count }, "New waitlist signup");

    ctx.email
      .send({
        to: ctx.ownerEmail ?? FALLBACK_OWNER_EMAIL,
        subject: `[WSCU] New signup (#${count}): ${trimmed}`,
        html: `<p><strong>${escapeHtml(trimmed)}</strong></p>
          <p>TestFlight: ${wantTestFlight ? "Yes" : "No"}</p>
          ${note ? `<p>Comment: ${escapeHtml(note)}</p>` : ""}
          <p style="color:#888;font-size:12px">Total signups: ${count}</p>`,
      })
      .catch((err: unknown) => request.log.error({ err }, "Waitlist email failed"));

    return { success: true };
  });
}
