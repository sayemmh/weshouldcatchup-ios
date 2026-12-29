import { randomUUID } from "node:crypto";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { inject, onTestFinished } from "vitest";
import { MINUTE, SECOND, toIso, toMs } from "../../src/domain/timing.js";
import { buildServer, type Server, type ServerOptions } from "../../src/server.js";
import type { AuthService, Identity } from "../../src/services/auth.js";
import type { Email, EmailSender } from "../../src/services/email.js";
import type { Notifier, NoticeType, Push } from "../../src/services/push.js";
import { Calls, Offers, Pairs, Users, parseCall, parseOffer, parsePair, parseUser } from "../../src/store/model.js";
import { pairId } from "../../src/store/queries.js";
import { JOBS, type Job } from "../../src/store/unit.js";

export const TICK = 3 * SECOND;
/** A Friday, 17:00 UTC. */
export const START = Date.parse("2026-12-25T17:00:00.000Z");

export class FakeClock {
  constructor(public time = START) {}
  now = () => this.time;
}

/** Records every push. Tests can make a token fail or be dead. */
export class RecordingNotifier implements Notifier {
  pushes: (Push & { at: number })[] = [];
  dead = new Set<string>();
  failing = new Set<string>();
  constructor(private readonly clock: FakeClock) {}

  async send(push: Push): Promise<"sent" | "dead_token"> {
    const address = push.type === "live_activity" ? push.activityToken : push.token;
    if (this.failing.has(address)) throw new Error("FCM is down");
    if (this.dead.has(address)) return "dead_token";
    this.pushes.push({ ...push, at: this.clock.now() });
    return "sent";
  }

  to<T extends NoticeType>(userId: string, type: T) {
    return this.pushes.filter(
      (push): push is Extract<Push, { type: T }> & { at: number } =>
        push.to === userId && push.type === type,
    );
  }

  clear(): void {
    this.pushes = [];
  }
}

/** ID tokens in tests are `uid`, `uid+15551234567`, or `anon:uid`. */
export class FakeAuth implements AuthService {
  deleted = new Set<string>();
  failDelete = false;

  async verify(token: string): Promise<Identity> {
    if (token.startsWith("bad")) throw new Error("bad token");
    if (token.startsWith("anon:")) return { uid: token.slice(5), phone: null, anonymous: true };
    const plus = token.indexOf("+");
    return plus < 0
      ? { uid: token, phone: null, anonymous: false }
      : { uid: token.slice(0, plus), phone: token.slice(plus), anonymous: false };
  }
  async exists(uid: string): Promise<boolean> {
    return !this.deleted.has(uid);
  }
  async delete(uid: string): Promise<void> {
    if (this.failDelete) throw new Error("Auth is down");
    this.deleted.add(uid);
  }
}

export class RecordingEmail implements EmailSender {
  sent: Email[] = [];
  async send(email: Email): Promise<void> {
    this.sent.push(email);
  }
}

export interface Reply {
  status: number;
  // Test code reads whatever the API returned, so this is deliberately loose.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

export interface Caller {
  get(url: string): Promise<Reply>;
  post(url: string, body?: unknown): Promise<Reply>;
}

export interface World {
  db: Firestore;
  clock: FakeClock;
  notifier: RecordingNotifier;
  auth: FakeAuth;
  email: RecordingEmail;
  server: Server;
  /** Another instance on the same database, as after a restart or a scale-up. */
  anotherServer(options?: Partial<ServerOptions>): Promise<Server>;
  as(token: string, server?: Server): Caller;
  anyone: Caller;
  /** Signs people up the way the app does. */
  people(...ids: string[]): Promise<void>;
  /** Makes two people friends directly in the database. Returns the pair id. */
  friends(a: string, b: string, fields?: Record<string, unknown>): Promise<string>;
  tick(): Promise<void>;
  /** Lets time pass with a tick every 3 seconds, skipping ticks that have nothing to do. */
  run(ms: number): Promise<void>;
  user(id: string): Promise<ReturnType<typeof parseUser>>;
  setUser(id: string, fields: Record<string, unknown>): Promise<void>;
  pair(id: string): Promise<ReturnType<typeof parsePair>>;
  call(id: string): Promise<ReturnType<typeof parseCall>>;
  offers(): Promise<ReturnType<typeof parseOffer>[]>;
  jobs(): Promise<Job[]>;
}

/**
 * When two transactions collide, one sometimes finds that the server has closed it. Firestore says
 * the "transaction has expired", which its library retries. The emulator says "invalid or closed",
 * which the library doesn't recognise, so do here what it would do for the real thing.
 */
function retryClosedTransactions(db: Firestore): void {
  const run = db.runTransaction.bind(db);
  db.runTransaction = async (work, options) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await run(work, options);
      } catch (error) {
        const { code, message } = error as { code?: number; message?: string };
        const closed = code === 3 && message?.includes("Transaction is invalid or closed");
        if (!closed || attempt === 10) throw error;
      }
    }
  };
}

export async function createWorld(options: Partial<ServerOptions> = {}): Promise<World> {
  const host = inject("firestoreHost");
  if (!host.startsWith("127.0.0.1:")) throw new Error("Tests only run against a local emulator");
  process.env.FIRESTORE_EMULATOR_HOST = host;

  const projectId = `demo-${randomUUID()}`;
  const firebase = initializeApp({ projectId }, projectId);
  const db = getFirestore(firebase);
  retryClosedTransactions(db);
  const clock = new FakeClock();
  const notifier = new RecordingNotifier(clock);
  const auth = new FakeAuth();
  const email = new RecordingEmail();
  const servers: Server[] = [];

  const anotherServer = async (more: Partial<ServerOptions> = {}): Promise<Server> => {
    const server = await buildServer({
      db,
      auth,
      notifier,
      clock,
      email,
      tokens: { issue: (channel, uid, ttl) => `agora:${channel}:${uid}:${ttl}` },
      phoneHashKey: "test-key",
      ownerEmail: "owner@example.com",
      rateLimits: false,
      // The emulator takes seconds to settle a conflict, so only some tests ask for conflicts.
      jobsAtOnce: 1,
      log: { level: "warn" },
      ...options,
      ...more,
    });
    servers.push(server);
    return server;
  };
  const server = await anotherServer();

  onTestFinished(async () => {
    for (const each of servers) {
      await each.idle();
      await each.app.close();
    }
    await db.terminate();
    await deleteApp(firebase);
  });

  const caller = (token: string | null, target = server): Caller => {
    const send = async (method: "GET" | "POST", url: string, payload?: unknown): Promise<Reply> => {
      const response = await target.app.inject({
        method,
        url,
        headers: token === null ? {} : { authorization: `Bearer ${token}` },
        ...(payload === undefined ? {} : { payload: payload as object }),
      });
      await target.idle();
      return { status: response.statusCode, body: response.json() };
    };
    return { get: (url) => send("GET", url), post: (url, payload) => send("POST", url, payload) };
  };

  const read = async <T>(
    collection: { name: string; parse(id: string, data: Record<string, unknown>): T },
    id: string,
  ): Promise<T> => {
    const snap = await db.collection(collection.name).doc(id).get();
    if (!snap.exists) throw new Error(`No ${collection.name}/${id}`);
    return collection.parse(snap.id, snap.data()!);
  };

  const tick = async () => {
    await server.tick();
    await server.idle();
  };

  const world: World = {
    db,
    clock,
    notifier,
    auth,
    email,
    server,
    anotherServer,
    as: caller,
    anyone: caller(null),
    async people(...ids) {
      for (const id of ids) {
        await caller(id).post("/settings", { displayName: capitalize(id), timezone: "UTC" });
        await caller(id).post("/device-token", { token: `phone-${id}` });
      }
      await tick(); // Settles the "reachable again" jobs that signing up creates.
    },
    async friends(a, b, fields = {}) {
      const id = pairId(a, b);
      await db.collection(Pairs.name).doc(id).set({
        userA: a,
        userB: b,
        status: "active",
        createdAt: toIso(START - 1000 * MINUTE),
        acceptedAt: toIso(START - 1000 * MINUTE),
        lastCallAt: null,
        callCount: 0,
        ...fields,
      });
      return id;
    },
    tick,
    async run(ms) {
      const end = clock.time + ms;
      // Ticks fall on a fixed 3-second grid, like a server that has been running all along.
      for (let earliest = clock.time; ; earliest = clock.time + 1) {
        const next = await db.collection(JOBS).orderBy("dueAt").limit(1).get();
        if (next.empty) break;
        const dueAt = Math.max(earliest, toMs(next.docs[0]!.get("dueAt") as string));
        const at = START + Math.ceil((dueAt - START) / TICK) * TICK;
        if (at > end) break;
        clock.time = at;
        await tick();
      }
      clock.time = end;
    },
    user: (id) => read(Users, id),
    async setUser(id, fields) {
      await db.collection(Users.name).doc(id).set(fields, { merge: true });
    },
    pair: (id) => read(Pairs, id),
    call: (id) => read(Calls, id),
    async offers() {
      const snap = await db.collection(Offers.name).orderBy("sentAt").get();
      return snap.docs.map((doc) => parseOffer(doc.id, doc.data()));
    },
    async jobs() {
      const snap = await db.collection(JOBS).orderBy("dueAt").get();
      return snap.docs.map((doc) => ({ ...doc.data(), id: doc.id }) as Job);
    },
  };
  return world;
}

export const capitalize = (id: string): string => id.charAt(0).toUpperCase() + id.slice(1);
