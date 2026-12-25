import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";
import type { Firestore } from "firebase-admin/firestore";
import type { Clock, Context } from "./context.js";
import { scrub } from "./domain/text.js";
import { tick } from "./engine/jobs.js";
import { TestFriend, withTestFriend, type Wait } from "./engine/testFriend.js";
import { AppError, notFound, unauthorized } from "./errors.js";
import { aroundRoutes } from "./routes/around.js";
import { callRoutes } from "./routes/calls.js";
import { friendRoutes } from "./routes/friends.js";
import { inviteRoutes, publicInviteRoutes, SITE } from "./routes/invites.js";
import { meRoutes } from "./routes/me.js";
import { waitlistRoutes } from "./routes/waitlist.js";
import type { CallTokens } from "./services/agora.js";
import type { AuthService, Identity } from "./services/auth.js";
import type { EmailSender } from "./services/email.js";
import { PushSender, type Notifier } from "./services/push.js";
import type { Voice } from "./services/voice.js";

declare module "fastify" {
  interface FastifyRequest {
    identity: Identity;
  }
}

export interface ServerOptions {
  db: Firestore;
  auth: AuthService;
  notifier: Notifier;
  tokens: CallTokens;
  email: EmailSender;
  clock?: Clock;
  phoneHashKey: string;
  ownerEmail?: string | null;
  /** Only for the simulator, which cannot verify a phone number. */
  allowAnonymousAuth?: boolean;
  rateLimits?: boolean;
  jobsAtOnce?: number;
  testFriend?: { voice: Voice; linkToken: string; wait?: Wait } | null;
  log?: false | { level?: string; stream?: { write(line: string): void } };
}

export interface Server {
  app: FastifyInstance;
  /** Runs every timer due at `now`. Safe to run twice, at once, or from several instances. */
  tick(now?: number): Promise<number>;
  /** Waits for pushes that are already on their way. */
  idle(): Promise<void>;
  /** Only if it is turned on. */
  testFriend: TestFriend | null;
}

const MAX_BODY_BYTES = 128 * 1024;

export async function buildServer(options: ServerOptions): Promise<Server> {
  const app = Fastify({
    logger: options.log === false ? false : { ...options.log, serializers },
    bodyLimit: MAX_BODY_BYTES,
    // On Cloud Run we only ever talk to Google's front end, which puts the caller's address last
    // in X-Forwarded-For. Trust that one hop; anything before it was typed by the caller.
    trustProxy: (_address: string, hop: number) => hop === 0,
    ajv: { customOptions: { coerceTypes: false } },
  });
  let testFriend: TestFriend | null = null;
  const notifier = options.testFriend
    ? withTestFriend(options.notifier, (push) => testFriend?.hear(push))
    : options.notifier;
  const ctx: Context = {
    db: options.db,
    clock: options.clock ?? { now: () => Date.now() },
    auth: options.auth,
    tokens: options.tokens,
    email: options.email,
    pushes: new PushSender(notifier, options.db, app.log),
    log: app.log,
    phoneHashKey: options.phoneHashKey,
    ownerEmail: options.ownerEmail ?? null,
  };
  if (options.testFriend) {
    const { voice, linkToken, wait } = options.testFriend;
    testFriend = new TestFriend(ctx, voice, linkToken, wait);
  }

  // Many of our POST routes have no body, but the app still labels the request as JSON.
  const parseJson = app.getDefaultJsonParser("error", "error");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (request, body, done) => {
    if (body === "") done(null, {});
    else void parseJson(request, body as string, done);
  });

  app.setErrorHandler(handleError);
  app.setNotFoundHandler(() => {
    throw notFound();
  });

  await app.register(cors, { origin: SITE });
  if (options.rateLimits !== false) {
    await app.register(rateLimit, { max: 300, timeWindow: "1 minute" });
  }

  app.get("/health", async () => ({ status: "ok" }));
  await app.register(async (scope) => {
    waitlistRoutes(scope, ctx);
    publicInviteRoutes(scope, ctx);
  });
  await app.register(async (scope) => {
    scope.addHook("onRequest", async (request) => {
      request.identity = await identify(options, request);
    });
    // Every field of these routes' bodies is described in its schema, so no body is just empty.
    scope.addHook("preValidation", async (request) => {
      if (request.method === "POST") request.body ??= {};
    });
    meRoutes(scope, ctx);
    aroundRoutes(scope, ctx);
    friendRoutes(scope, ctx);
    callRoutes(scope, ctx);
    inviteRoutes(scope, ctx);
  });

  return {
    app,
    tick: (now = ctx.clock.now()) => tick(ctx, now, options.jobsAtOnce),
    idle: () => ctx.pushes.idle(),
    testFriend,
  };
}

async function identify(options: ServerOptions, request: FastifyRequest): Promise<Identity> {
  const [scheme, token] = (request.headers.authorization ?? "").split(" ");
  if (scheme !== "Bearer" || !token) throw unauthorized();
  let identity: Identity;
  try {
    identity = await options.auth.verify(token);
  } catch (err) {
    request.log.info({ code: (err as { code?: string }).code }, "Rejected an ID token");
    throw unauthorized();
  }
  if (identity.anonymous && !options.allowAnonymousAuth) throw unauthorized();
  return identity;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

const PUBLIC_ERRORS: Record<number, { code: string; message: string }> = {
  400: { code: "invalid_request", message: "That request wasn't valid." },
  413: { code: "too_large", message: "That's too much at once." },
  415: { code: "invalid_request", message: "Send JSON." },
  429: { code: "rate_limited", message: "That's a lot at once. Try again in a little while." },
};

/** Firestore gives up on a transaction after several tries when many people change one document. */
const FIRESTORE_ABORTED = 10;

function handleError(
  err: FastifyError | AppError,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  const send = (status: number, code: string, message: string) =>
    void reply.code(status).send({ error: { code, message } });

  if (err instanceof AppError) return send(err.status, err.code, err.message);
  // Validation messages name only the field and the rule, so they are safe and useful.
  if ("validation" in err && err.validation) return send(400, "invalid_request", err.message);
  const known = err.statusCode === undefined ? undefined : PUBLIC_ERRORS[err.statusCode];
  if (known) return send(err.statusCode!, known.code, known.message);

  request.log.error({ err }, "Request failed");
  if ((err.code as unknown) === FIRESTORE_ABORTED) {
    return send(503, "busy", "We're a little busy. Please try again.");
  }
  send(500, "internal", "Something went wrong. Please try again.");
}

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

/**
 * Paths can hold invite tokens, so log the route instead. Error text comes from libraries that
 * may quote what they were given, so scrub it.
 */
const serializers = {
  req: (request: FastifyRequest) => ({
    method: request.method,
    route: request.routeOptions?.url ?? "unknown",
  }),
  err: (err: Error & { code?: unknown }) => ({
    type: err.name,
    code: err.code,
    message: scrub(err.message ?? ""),
    stack: scrub(err.stack ?? ""),
  }),
};
