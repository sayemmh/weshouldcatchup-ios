/** Every timer and limit in the product, in one place. See docs/REBUILD.md. */

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Rule 1: a new offer every 15 seconds, at most 3 open, each open for 45 seconds. */
export const OFFER_INTERVAL_MS = 15 * SECOND;
export const OFFER_OPEN_MS = 45 * SECOND;
export const MAX_OPEN_OFFERS = 3;

/** Rule 10: how long "Still around?" waits for an answer. */
export const CHECK_IN_MS = 60 * SECOND;

/** Rule 9: both people must be in the channel by then, and keep reporting in. */
export const CALL_CONNECT_MS = 60 * SECOND;
export const HEARTBEAT_TIMEOUT_MS = 90 * SECOND;

/** Bounds for both starting and extending; the end is never further away than the maximum. */
export const MIN_AROUND_MINUTES = 15;
export const MAX_AROUND_MINUTES = 240;
export const DEFAULT_AROUND_MINUTES = 60;

export const DEFAULT_RHYTHM_DAYS = 30;
export const MAX_RHYTHM_DAYS = 365;

export const DEFAULT_DAILY_LIMIT = 4;
export const MAX_DAILY_LIMIT = 20;

/** "You two just missed each other": at most one a week. */
export const JUST_MISSED_GAP_MS = 7 * DAY;

export const PERSONAL_INVITE_TTL_MS = 60 * DAY;
/** For a while the link says that it ran out. Then Firestore deletes the invite. */
export const INVITE_KEPT_AFTER_EXPIRY_MS = 7 * DAY;

/** After a request is declined, asking again is quietly ignored for this long. */
export const DECLINED_REQUEST_COOLDOWN_MS = 30 * DAY;

/** Offers are kept briefly so a late tap still finds its friend, then expire by TTL. */
export const OFFER_RETENTION_MS = 7 * DAY;

export const AGORA_TOKEN_TTL_SECONDS = 2 * 60 * 60;

export const toIso = (ms: number): string => new Date(ms).toISOString();
export const toMs = (iso: string): number => Date.parse(iso);
