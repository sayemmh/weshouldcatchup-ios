import type { FastifyInstance } from "fastify";
import admin from "firebase-admin";
import { Resend } from "resend";

const MAX_EMAIL_LENGTH = 254;
const MAX_COMMENT_LENGTH = 1000;

/** Signup fields are typed by strangers, so never place them in HTML as is. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Waitlist signup. Write-only on purpose: signups hold personal data, so there
 * is no public route that reads them back. View them in the Firestore console.
 */
export default async function waitlistRoutes(fastify: FastifyInstance): Promise<void> {
  // POST /waitlist-signup — public, no auth needed
  fastify.post<{ Body: { email: string; wantTestFlight?: boolean; comment?: string } }>(
    "/waitlist-signup",
    async (request, reply) => {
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
      const db = admin.firestore();

      const existing = await db
        .collection("waitlist")
        .where("email", "==", trimmed)
        .limit(1)
        .get();

      if (!existing.empty) {
        return { duplicate: true, message: "Already signed up" };
      }

      await db.collection("waitlist").add({
        email: trimmed,
        wantTestFlight: wantTestFlight === true,
        comment: note,
        createdAt: new Date().toISOString(),
      });

      const count = (await db.collection("waitlist").count().get()).data().count;
      console.log(`[waitlist] New signup (total: ${count})`);

      // Notify via email
      const resendKey = process.env.RESEND_API_KEY;
      if (resendKey) {
        const resend = new Resend(resendKey);
        resend.emails.send({
          from: "WSCU Signups <wscu@flexbone.ai>",
          to: "sayem@flexbone.ai",
          subject: `[WSCU] New signup (#${count}): ${trimmed}`,
          html: `<p><strong>${escapeHtml(trimmed)}</strong></p>
            <p>TestFlight: ${wantTestFlight ? "Yes" : "No"}</p>
            ${note ? `<p>Comment: ${escapeHtml(note)}</p>` : ""}
            <p style="color:#888;font-size:12px">Total signups: ${count}</p>`,
        }).catch((err) => console.error("[waitlist] Email failed:", err));
      }

      return { success: true };
    },
  );
}
