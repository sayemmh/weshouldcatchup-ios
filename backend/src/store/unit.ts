import { randomUUID } from "node:crypto";
import type { Firestore, Query, Transaction } from "firebase-admin/firestore";
import { canSendOffers, nextOfferAt } from "../domain/matching.js";
import { toIso } from "../domain/timing.js";
import type { Push } from "../services/push.js";
import { Users, type Collection, type User } from "./model.js";

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

export type JobType =
  | "next_offer" // ref: the person who is around
  | "offer_close" // ref: offer
  | "around_end" // ref: the person who is around
  | "call_check" // ref: call
  | "friend_free" // ref: someone who may be reachable again
  | "delete_account"; // ref: the person leaving

/**
 * A durable timer. There is one per type and ref, so scheduling again moves it. The nonce
 * changes on every write, which lets a slow handler notice that someone moved its job.
 */
export interface Job {
  id: string;
  type: JobType;
  ref: string;
  dueAt: string;
  nonce: string;
  attempts: number;
}

export const JOBS = "jobs";
export const jobId = (type: JobType, ref: string): string => `${type}_${ref}`;

// ---------------------------------------------------------------------------
// Unit of work
// ---------------------------------------------------------------------------

interface Tracked {
  collection: Collection<{ id: string }>;
  id: string;
  /** Each field as it was read, or null for a document that does not exist yet. */
  before: Map<string, string> | null;
  value: { id: string } | null;
}

/**
 * Everything one transaction reads and changes. Code loads documents, edits them as plain
 * objects, and says what to schedule and send. Only at the end are the changed fields written,
 * because Firestore wants all reads before the first write. Pushes leave after the commit.
 */
export class Unit {
  readonly pushes: Push[] = [];
  private readonly docs = new Map<string, Tracked>();
  private readonly jobs = new Map<string, Job | null>();
  private readonly toWake = new Set<string>();
  private readonly maybeFree = new Set<string>();

  constructor(
    private readonly db: Firestore,
    private readonly tx: Transaction,
    readonly now: number,
  ) {}

  get nowIso(): string {
    return toIso(this.now);
  }

  async get<T extends { id: string }>(collection: Collection<T>, id: string): Promise<T | null> {
    const [value] = await this.getAll(collection, [id]);
    return value ?? null;
  }

  async getAll<T extends { id: string }>(
    collection: Collection<T>,
    ids: string[],
  ): Promise<(T | null)[]> {
    const missing = [...new Set(ids)].filter((id) => !this.docs.has(`${collection.name}/${id}`));
    if (missing.length > 0) {
      const refs = missing.map((id) => this.db.collection(collection.name).doc(id));
      for (const snap of await this.tx.getAll(...refs)) {
        this.track(collection, snap.id, snap.data());
      }
    }
    return ids.map((id) => this.docs.get(`${collection.name}/${id}`)!.value as T | null);
  }

  async find<T extends { id: string }>(collection: Collection<T>, query: Query): Promise<T[]> {
    const snap = await this.tx.get(query);
    return snap.docs.map((doc) => {
      if (!this.docs.has(`${collection.name}/${doc.id}`)) {
        this.track(collection, doc.id, doc.data());
      }
      return this.docs.get(`${collection.name}/${doc.id}`)!.value as T;
    });
  }

  collection(collection: Collection<{ id: string }>) {
    return this.db.collection(collection.name);
  }

  create<T extends { id: string }>(collection: Collection<T>, value: T): T {
    this.docs.set(`${collection.name}/${value.id}`, {
      collection: collection as unknown as Collection<{ id: string }>,
      id: value.id,
      before: null,
      value,
    });
    return value;
  }

  delete(collection: Collection<{ id: string }>, id: string): void {
    const tracked = this.docs.get(`${collection.name}/${id}`);
    if (tracked) tracked.value = null;
  }

  push(push: Push): void {
    this.pushes.push(push);
  }

  // ---------- Jobs ----------

  schedule(type: JobType, ref: string, at: number): void {
    const id = jobId(type, ref);
    this.jobs.set(id, { id, type, ref, dueAt: toIso(at), nonce: randomUUID(), attempts: 0 });
  }

  cancel(type: JobType, ref: string): void {
    this.jobs.set(jobId(type, ref), null);
  }

  /**
   * Takes a due job inside this transaction. It is deleted on commit unless rescheduled, so its
   * effects and its removal happen together, once, however many instances try.
   */
  async claim(job: Job): Promise<Job | null> {
    const current = await this.readJob(job);
    if (!current || current.dueAt > this.nowIso) return null;
    this.jobs.set(job.id, null);
    return current;
  }

  /** Like claim, but gives up if anyone moved the job since it was read. */
  async claimUnmoved(job: Job): Promise<boolean> {
    const current = await this.readJob(job);
    if (current?.nonce !== job.nonce) return false;
    this.jobs.set(job.id, null);
    return true;
  }

  /** Leaves a claimed job exactly as it was. */
  release(job: Job): void {
    this.jobs.delete(job.id);
  }

  private async readJob(job: Job): Promise<Job | null> {
    const snap = await this.tx.get(this.db.collection(JOBS).doc(job.id));
    return snap.exists ? ({ ...snap.data(), id: snap.id } as Job) : null;
  }

  /** Something changed for this person: look for someone to offer as soon as rule 1 allows. */
  wake(user: User): void {
    this.toWake.add(user.id);
  }

  /** This person may be reachable again: tell friends who are around and waiting for them. */
  free(user: User): void {
    this.maybeFree.add(user.id);
  }

  // ---------- Writing ----------

  flush(): void {
    this.settleJobs();
    for (const { collection, id, before, value } of this.docs.values()) {
      const ref = this.db.collection(collection.name).doc(id);
      if (value === null) {
        if (before) this.tx.delete(ref);
      } else if (before === null) {
        const { id: _id, ...data } = value;
        this.tx.set(ref, { ...data, ...collection.extras?.(value) });
      } else {
        const changes: Record<string, unknown> = {};
        for (const [field, content] of Object.entries(value)) {
          if (field !== "id" && JSON.stringify(content) !== before.get(field)) {
            changes[field] = content;
          }
        }
        if (Object.keys(changes).length > 0) this.tx.update(ref, changes);
      }
    }
    for (const [id, job] of this.jobs) {
      const ref = this.db.collection(JOBS).doc(id);
      if (job) {
        const { id: _id, ...data } = job;
        this.tx.set(ref, data);
      } else {
        this.tx.delete(ref);
      }
    }
  }

  /** Decided last, when everyone involved has reached their final state. */
  private settleJobs(): void {
    const user = (id: string) => this.docs.get(`${Users.name}/${id}`)?.value as User | null;
    for (const id of this.toWake) {
      const person = user(id);
      if (person && canSendOffers(person, this.now)) {
        this.schedule("next_offer", id, nextOfferAt(person.around, this.now));
      }
    }
    for (const id of this.maybeFree) {
      const person = user(id);
      if (person && !person.deletedAt && person.fcmToken && !person.currentCallId) {
        this.schedule("friend_free", id, this.now);
      }
    }
  }

  private track<T extends { id: string }>(
    collection: Collection<T>,
    id: string,
    data: FirebaseFirestore.DocumentData | undefined,
  ): void {
    const value = data ? collection.parse(id, data) : null;
    this.docs.set(`${collection.name}/${id}`, {
      collection: collection as unknown as Collection<{ id: string }>,
      id,
      before: value
        ? new Map(Object.entries(value).map(([field, content]) => [field, JSON.stringify(content)]))
        : null,
      value,
    });
  }
}
