import type { Firestore } from "firebase-admin/firestore";
import type { FastifyBaseLogger } from "fastify";
import type { AuthService } from "./services/auth.js";
import type { EmailSender } from "./services/email.js";
import type { PushSender } from "./services/push.js";
import type { CallTokens } from "./services/agora.js";
import { Unit } from "./store/unit.js";

export interface Clock {
  now(): number;
}

export interface Context {
  db: Firestore;
  clock: Clock;
  auth: AuthService;
  tokens: CallTokens;
  email: EmailSender;
  pushes: PushSender;
  log: FastifyBaseLogger;
  /** Secret for the keyed hash of phone numbers. */
  phoneHashKey: string;
  ownerEmail: string | null;
}

/**
 * Runs one unit of work in a Firestore transaction, then sends its pushes. Firestore may run
 * the function again when someone else changed the same documents, so it must have no effects
 * other than through the unit.
 */
export async function transact<T>(
  ctx: Context,
  work: (unit: Unit) => Promise<T>,
  now?: number,
): Promise<T> {
  let done: Unit | undefined;
  const result = await ctx.db.runTransaction(
    async (tx) => {
      const unit = new Unit(ctx.db, tx, now ?? ctx.clock.now());
      const value = await work(unit);
      unit.flush();
      done = unit;
      return value;
    },
    { maxAttempts: 10 },
  );
  if (done) ctx.pushes.send(done.pushes);
  return result;
}
