import { createHash } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";
import {
  Blocks,
  Calls,
  Pairs,
  Users,
  otherIn,
  parseBlock,
  parseCall,
  parsePair,
  parseUser,
  type Call,
  type Collection,
  type Pair,
  type PairStatus,
  type User,
} from "./model.js";
import type { Unit } from "./unit.js";

/** One id per two people whichever way round, so a pair can never be created twice. */
export function pairId(a: string, b: string): string {
  return createHash("sha256").update([a, b].sort().join("|")).digest("hex").slice(0, 32);
}

/** Same scheme as the first version, whose blocks still count. */
export function blockId(a: string, b: string): string {
  return [a, b].sort().join("_");
}

export async function getUser(db: Firestore, id: string): Promise<User | null> {
  const snap = await db.collection(Users.name).doc(id).get();
  return snap.exists ? parseUser(snap.id, snap.data()!) : null;
}

export async function getUsers(db: Firestore, ids: string[]): Promise<Map<string, User>> {
  const unique = [...new Set(ids)];
  const users = new Map<string, User>();
  if (unique.length === 0) return users;
  const refs = unique.map((id) => db.collection(Users.name).doc(id));
  for (const snap of await db.getAll(...refs)) {
    if (snap.exists) users.set(snap.id, parseUser(snap.id, snap.data()!));
  }
  return users;
}

export async function getCall(db: Firestore, id: string): Promise<Call | null> {
  const snap = await db.collection(Calls.name).doc(id).get();
  return snap.exists ? parseCall(snap.id, snap.data()!) : null;
}

export async function pairsOf(
  db: Firestore,
  userId: string,
  statuses: PairStatus[],
): Promise<Pair[]> {
  const pairs = db.collection(Pairs.name);
  const snaps = await Promise.all(
    ["userA", "userB"].map((field) =>
      pairs.where(field, "==", userId).where("status", "in", statuses).get(),
    ),
  );
  // The first version could, in a race, create two pairs for the same people. Keep the one with
  // the longer history.
  const byFriend = new Map<string, Pair>();
  for (const snap of snaps) {
    for (const doc of snap.docs) {
      const pair = parsePair(doc.id, doc.data());
      const friendId = otherIn(pair, userId);
      if (!friendId || friendId === userId) continue;
      const known = byFriend.get(friendId);
      if (!known || pair.callCount > known.callCount) byFriend.set(friendId, pair);
    }
  }
  return [...byFriend.values()];
}

/** Everyone who blocked this person or was blocked by them. */
export async function blockedWith(db: Firestore, userId: string): Promise<Set<string>> {
  const snap = await db.collection(Blocks.name).where("users", "array-contains", userId).get();
  const ids = snap.docs.flatMap((doc) => parseBlock(doc.id, doc.data()).users);
  return new Set(ids.filter((id) => id !== userId));
}

/** The pair for two people whatever its status, including one with a first-version id. */
export async function findPair(unit: Unit, a: string, b: string): Promise<Pair | null> {
  const pair = await unit.get(Pairs, pairId(a, b));
  if (pair) return pair;
  const pairs = unit.collection(Pairs as unknown as Collection<{ id: string }>);
  const legacy = [
    ...(await unit.find(Pairs, pairs.where("userA", "==", a).where("userB", "==", b))),
    ...(await unit.find(Pairs, pairs.where("userA", "==", b).where("userB", "==", a))),
  ];
  return legacy.find((candidate) => candidate.status === "active") ?? legacy[0] ?? null;
}
