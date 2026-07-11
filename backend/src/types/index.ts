import type { FastifyRequest } from "fastify";

// ---------------------------------------------------------------------------
// Enums / Literal Types
// ---------------------------------------------------------------------------

export type UserStatus = "idle" | "live" | "in_call";
export type CatchUpStatus = "pending" | "active" | "removed";
export type InterruptionMode = "normal" | "gentle";

// ---------------------------------------------------------------------------
// Firestore Document Types
// ---------------------------------------------------------------------------

export interface UserDoc {
  phone: string;
  displayName: string;
  fcmToken: string | null;
  status: UserStatus;
  liveSince: string | null;      // ISO-8601 timestamp (when "I'm around" was turned on)
  // Legacy field from the timed-window model. New sessions store null (availability
  // is on until the user turns it off); the sweeper still honors old non-null values.
  liveTTL: string | null;
  queueOrder: string[] | null;   // ordered catchupIds for custom queue priority
  createdAt: string;             // ISO-8601 timestamp
  updatedAt: string;             // ISO-8601 timestamp
  // --- Ambient availability (all optional; absent on pre-feature docs) ---
  // "gentle" = only connect with friends who are also around (Pass A only).
  interruptionMode?: InterruptionMode | null;
  // Last time the user opened the app while around. Anchors the soft check-in timer.
  lastActiveAt?: string | null;
  // When the "still around?" soft check-in push was sent. Ignored long enough → auto-pause.
  stillAroundSentAt?: string | null;
  // True if the user was around when a call started, so /end-call returns them to
  // around instead of idle (one toggle covers a whole walk of catch-ups).
  resumeAroundAfterCall?: boolean | null;
  // Last time the user went around — powers the aggregate "N friends were around
  // this week" liquidity hint without leaking anyone's live status.
  lastLiveAt?: string | null;
  // Last time we sent this user a missed-connection nudge. Hard rate limit:
  // at most one every few days, app-wide, so re-engagement never reads as spam.
  lastMissedNudgeAt?: string | null;
}

export interface CatchUpDoc {
  userA: string;                 // userId who created the catch-up
  userB: string;                 // userId who accepted the invite
  status: CatchUpStatus;
  invitedName: string | null;    // name of the person invited (before they accept)
  createdAt: string;             // ISO-8601 timestamp
  acceptedAt: string | null;     // ISO-8601 timestamp
  removedBy: string | null;      // userId who removed the catch-up
  lastCallAt: string | null;     // ISO-8601 timestamp of most recent call
  callCount: number;
  // True once the pair has caught up (a call completed). Caught-up pairs move to
  // the "Caught Up" list and are excluded from the active queue + rotation.
  // May be absent on pre-feature docs — treat absent as (callCount > 0) via isCaughtUp().
  caughtUp?: boolean;
  // userId who tapped "Catch up again", awaiting the other person's acceptance. null otherwise.
  recatchRequestedBy?: string | null;
  // Last time both sides were around at once but no call happened — powers the
  // gentle "you two keep missing each other" re-engagement nudge.
  lastMissedOverlapAt?: string | null;
}

export interface CallDoc {
  catchupId: string;
  participants: string[];        // [userA, userB]
  agoraChannel: string;
  startedAt: string;             // ISO-8601 timestamp
  endedAt: string | null;        // ISO-8601 timestamp
  duration: number | null;       // seconds
}

// ---------------------------------------------------------------------------
// Request / Response Types
// ---------------------------------------------------------------------------

// POST /go-live
export interface GoLiveRequest {
  interruptionMode?: InterruptionMode;
}

export interface GoLiveResponse {
  status: string;
  liveSince: string;             // ISO-8601 timestamp
  interruptionMode: InterruptionMode;
}

// POST /accept-ping
export interface AcceptPingRequest {
  catchupId: string;
  callId: string;
}

export interface AcceptPingResponse {
  agoraChannel: string;
  agoraToken: string;
  callId: string;
}

// POST /join-call
export interface JoinCallRequest {
  callId: string;
}

export interface JoinCallResponse {
  agoraChannel: string;
  agoraToken: string;
  callId: string;
}

// POST /end-call
export interface EndCallRequest {
  callId: string;
}

export interface EndCallResponse {
  duration: number;              // seconds
}

// POST /create-catchup
export interface CreateCatchupResponse {
  catchupId: string;
  inviteLink: string;
}

// POST /accept-catchup
export interface AcceptCatchupRequest {
  catchupId: string;
}

// POST /remove-catchup
export interface RemoveCatchupRequest {
  catchupId: string;
}

// GET /my-queue item
export interface QueueItemResponse {
  catchupId: string;
  otherUser: {
    name: string;
    userId: string;
  };
  lastCallAt: string | null;
  callCount: number;
  status: CatchUpStatus;
  // Whether this pair has caught up (a call happened). Caught-up people stay on the
  // home list but are shown under the "Caught Up" section and skipped by rotation.
  caughtUp: boolean;
  // Per-viewer re-catch state so the client can render the right inline action.
  recatchState: RecatchState;
}

// GET /caught-up item
export type RecatchState = "idle" | "requested_by_me" | "incoming";

export interface CaughtUpItemResponse {
  catchupId: string;
  otherUser: {
    name: string;
    userId: string;
  };
  lastCallAt: string | null;
  callCount: number;
  state: RecatchState;           // computed per-viewer so the client never re-derives it
}

// GET /call-history item
export interface CallHistoryItemResponse {
  callId: string;
  otherUser: {
    name: string;
    userId: string;
  };
  startedAt: string;
  duration: number;
}

// ---------------------------------------------------------------------------
// Fastify Augmentation
// ---------------------------------------------------------------------------

declare module "fastify" {
  interface FastifyRequest {
    userId: string;
  }
}
