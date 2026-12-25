import { Timestamp } from "firebase-admin/firestore";
import { isTimezone, type QuietRange } from "../domain/localTime.js";
import {
  DEFAULT_AROUND_MINUTES,
  DEFAULT_DAILY_LIMIT,
  INVITE_KEPT_AFTER_EXPIRY_MS, OFFER_RETENTION_MS,
  toMs,
} from "../domain/timing.js";

/*
 * What we keep in Firestore. Times are ISO 8601 strings in UTC with milliseconds, which sort
 * correctly as text. Documents from the first version of the app lack most of these fields, so
 * every document goes through a parser that fills the gaps. A missing field must never make
 * someone unreachable.
 */

export interface OpenOffer {
  offerId: string;
  toId: string;
  sentAt: string;
  closesAt: string;
}

/** One stretch of being around. It lives on the user document, so it dies with it. */
export interface Around {
  sessionId: string;
  startedAt: string;
  endsAt: string;
  /** Set once "Still around?" has been asked: when no answer turns this off. */
  checkInExpiresAt: string | null;
  /** Everyone offered in this session. Nobody is offered twice. */
  offered: string[];
  open: OpenOffer[];
  lastOfferAt: string | null;
  /** Pairs who were both around while an offer between them ran out. */
  missedPairIds: string[];
  /** ActivityKit push token of the Lock Screen status, if the app started one. */
  activityToken: string | null;
}

/** The one open offer someone can hold at a time. */
export interface Holding {
  offerId: string;
  fromId: string;
  sentAt: string;
  closesAt: string;
}

/** Offers received on the recipient's local day. */
export interface Notified {
  day: string;
  count: number;
  from: string[];
}

export interface User {
  id: string;
  displayName: string | null;
  fcmToken: string | null;
  dailyLimit: number;
  quietTimes: QuietRange[];
  timezone: string;
  lastDurationMinutes: number;
  discoverable: boolean;
  /** Keyed hash of the phone number's SHA-256. The number itself is never stored. */
  phoneKey: string | null;
  linkToken: string | null;
  around: Around | null;
  holding: Holding | null;
  currentCallId: string | null;
  notified: Notified | null;
  lastJustMissedAt: string | null;
  /** Set when deletion starts, so nobody can reach this person while it finishes. */
  deletedAt: string | null;
  createdAt: string | null;
}

export type PairStatus = "active" | "requested" | "declined" | "removed" | "pending";

/** Two people. Stored in `catchups`, which the first version used too. */
export interface Pair {
  id: string;
  userA: string;
  userB: string;
  status: PairStatus;
  requestedBy: string | null;
  declinedAt: string | null;
  removedBy: string | null;
  /** Each person's own choice of days to rest after talking. */
  rhythm: Record<string, number>;
  /** When they last talked. */
  lastCallAt: string | null;
  callCount: number;
  createdAt: string | null;
  acceptedAt: string | null;
}

export type OfferStatus = "open" | "accepted" | "declined" | "closed";

export interface Offer {
  id: string;
  fromId: string;
  toId: string;
  pairId: string;
  sentAt: string;
  closesAt: string;
  status: OfferStatus;
}

export type CallState = "connecting" | "connected" | "ended" | "missed";

export interface Call {
  id: string;
  /** The pair. Named as in the first version. */
  catchupId: string | null;
  /** Position decides the Agora uid: the first person is 1, the second is 2. */
  participants: string[];
  agoraChannel: string;
  state: CallState;
  createdAt: string;
  joinedAt: Record<string, string>;
  lastSeenAt: Record<string, string>;
  /** Set only when both people joined. */
  connectedAt: string | null;
  /**
   * The connect time again, keyed by person. History sorts on `talkedAt.<userId>`, which
   * Firestore indexes by itself, so no composite index has to be deployed first.
   */
  talkedAt: Record<string, string>;
  endedAt: string | null;
  durationSeconds: number | null;
}

export type InviteKind = "personal" | "reusable";

export interface Invite {
  /** The random token in the link. */
  id: string;
  kind: InviteKind;
  inviterId: string;
  name: string | null;
  phoneKey: string | null;
  status: "open" | "accepted" | "cancelled";
  createdAt: string;
  expiresAt: string | null;
  acceptedBy: string | null;
}

/** One document for two people. Each of them can add and remove only their own block. */
export interface Block {
  id: string;
  users: string[];
  blockedBy: Record<string, string>;
}

export interface Report {
  id: string;
  reporterId: string | null;
  reportedUserId: string | null;
  catchupId: string | null;
  reason: string;
  details: string | null;
  status: "pending";
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

type Data = Record<string, unknown>;

const text = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;
const count = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : fallback;
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
const object = (value: unknown): Data | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Data) : null;

function mapOf<T>(value: unknown, keep: (item: unknown) => T | null): Record<string, T> {
  const result: Record<string, T> = {};
  for (const [key, item] of Object.entries(object(value) ?? {})) {
    const kept = keep(item);
    if (kept !== null) result[key] = kept;
  }
  return result;
}

function parseAround(value: unknown): Around | null {
  const data = object(value);
  const sessionId = text(data?.sessionId);
  const startedAt = text(data?.startedAt);
  const endsAt = text(data?.endsAt);
  if (!data || !sessionId || !startedAt || !endsAt) return null;
  return {
    sessionId,
    startedAt,
    endsAt,
    checkInExpiresAt: text(data.checkInExpiresAt),
    offered: strings(data.offered),
    open: (Array.isArray(data.open) ? data.open : []) as OpenOffer[],
    lastOfferAt: text(data.lastOfferAt),
    missedPairIds: strings(data.missedPairIds),
    activityToken: text(data.activityToken),
  };
}

function parseQuietTimes(value: unknown): QuietRange[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const range = object(item);
    if (typeof range?.startMinute !== "number" || typeof range.endMinute !== "number") return [];
    const days = Array.isArray(range.days) ? range.days.filter((day) => Number.isInteger(day)) : [];
    return [{ startMinute: range.startMinute, endMinute: range.endMinute, days: days as number[] }];
  });
}

export function parseUser(id: string, data: Data): User {
  const holding = object(data.holding);
  const notified = object(data.notified);
  return {
    id,
    displayName: text(data.displayName),
    fcmToken: text(data.fcmToken),
    dailyLimit: count(data.dailyLimit, DEFAULT_DAILY_LIMIT),
    quietTimes: parseQuietTimes(data.quietTimes),
    timezone: isTimezone(data.timezone) ? data.timezone : "UTC",
    lastDurationMinutes: count(data.lastDurationMinutes, DEFAULT_AROUND_MINUTES),
    discoverable: data.discoverable !== false,
    phoneKey: text(data.phoneKey),
    linkToken: text(data.linkToken),
    around: parseAround(data.around),
    holding: text(holding?.offerId) ? (holding as unknown as Holding) : null,
    currentCallId: text(data.currentCallId),
    notified: text(notified?.day)
      ? { day: notified!.day as string, count: count(notified!.count, 0), from: strings(notified!.from) }
      : null,
    lastJustMissedAt: text(data.lastJustMissedAt),
    deletedAt: text(data.deletedAt),
    createdAt: text(data.createdAt),
  };
}

export function parsePair(id: string, data: Data): Pair {
  return {
    id,
    userA: text(data.userA) ?? "",
    userB: text(data.userB) ?? "",
    status: (text(data.status) ?? "removed") as PairStatus,
    requestedBy: text(data.requestedBy),
    declinedAt: text(data.declinedAt),
    removedBy: text(data.removedBy),
    rhythm: mapOf(data.rhythm, (days) => (typeof days === "number" ? days : null)),
    lastCallAt: text(data.lastCallAt),
    callCount: count(data.callCount, 0),
    createdAt: text(data.createdAt),
    acceptedAt: text(data.acceptedAt),
  };
}

export function parseOffer(id: string, data: Data): Offer {
  return { ...(data as unknown as Offer), id };
}

export function parseCall(id: string, data: Data): Call {
  return {
    id,
    catchupId: text(data.catchupId),
    participants: strings(data.participants),
    agoraChannel: text(data.agoraChannel) ?? "",
    // Calls from the first version have no state, and none of them is still going.
    state: (text(data.state) ?? "ended") as CallState,
    createdAt: text(data.createdAt) ?? text(data.startedAt) ?? "",
    joinedAt: mapOf(data.joinedAt, text),
    lastSeenAt: mapOf(data.lastSeenAt, text),
    connectedAt: text(data.connectedAt),
    talkedAt: mapOf(data.talkedAt, text),
    endedAt: text(data.endedAt),
    durationSeconds: typeof data.durationSeconds === "number" ? data.durationSeconds : null,
  };
}

export function parseInvite(id: string, data: Data): Invite {
  return { ...(data as unknown as Invite), id };
}

export function parseBlock(id: string, data: Data): Block {
  // The first version stored a single `blockerId` instead.
  const legacy = text(data.blockerId);
  const blockedBy: Record<string, string> =
    data.blockedBy === undefined && legacy
      ? { [legacy]: text(data.createdAt) ?? "1970-01-01T00:00:00.000Z" }
      : mapOf(data.blockedBy, text);
  return { id, users: strings(data.users), blockedBy };
}

export function parseReport(id: string, data: Data): Report {
  return { ...(data as unknown as Report), id };
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

export interface Collection<T extends { id: string }> {
  name: string;
  parse(id: string, data: Data): T;
  /** Fields written once, on creation, that the code never reads back. */
  extras?(value: T): Data;
}

export const Users: Collection<User> = { name: "users", parse: parseUser };
export const Pairs: Collection<Pair> = { name: "catchups", parse: parsePair };
export const Offers: Collection<Offer> = {
  name: "offers",
  parse: parseOffer,
  // Firestore deletes the offer after this time (see firestore.indexes.json).
  extras: (offer) => ({ purgeAt: Timestamp.fromMillis(toMs(offer.sentAt) + OFFER_RETENTION_MS) }),
};
export const Calls: Collection<Call> = { name: "calls", parse: parseCall };
export const Invites: Collection<Invite> = {
  name: "invites",
  parse: parseInvite,
  // It holds a friend's name and scrambled number, which nobody needs once it has run out.
  extras: ({ expiresAt }): Data =>
    expiresAt ? { purgeAt: Timestamp.fromMillis(toMs(expiresAt) + INVITE_KEPT_AFTER_EXPIRY_MS) } : {},
};
export const Blocks: Collection<Block> = { name: "blocks", parse: parseBlock };
export const Reports: Collection<Report> = { name: "reports", parse: parseReport };

export const isLive = (call: Call): boolean =>
  call.state === "connecting" || call.state === "connected";

export const otherIn = (pair: Pair, userId: string): string =>
  pair.userA === userId ? pair.userB : pair.userA;

export const isInPair = (pair: Pair, userId: string): boolean =>
  pair.userA === userId || pair.userB === userId;
