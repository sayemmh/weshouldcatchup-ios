import type { Message, Messaging } from "firebase-admin/messaging";
import type { Firestore } from "firebase-admin/firestore";
import type { FastifyBaseLogger } from "fastify";
import { Users, parseUser } from "../store/model.js";

// ---------------------------------------------------------------------------
// What can be sent
// ---------------------------------------------------------------------------

/** What the Lock Screen status shows. The app decodes exactly these three fields. */
export interface ActivityState {
  phase: "around" | "checkIn" | "talking";
  /** Unix seconds. While checking in, the moment it will switch off. */
  endsAt: number;
  friendName: string | null;
}

export type Notice =
  | {
      type: "offer";
      offerId: string;
      catchupId: string;
      fromId: string;
      fromName: string;
      closesAt: string;
    }
  | { type: "offer_closed"; offerId: string; fromId: string }
  | { type: "call_ready"; callId: string; fromId: string; fromName: string; expiresAt: string }
  | { type: "check_in"; sessionId: string; expiresAt: string }
  | { type: "invite_accepted"; catchupId: string; fromName: string; quiet: boolean }
  | { type: "friend_request"; catchupId: string; fromName: string; quiet: boolean }
  | { type: "just_missed"; catchupId: string; fromName: string }
  | {
      type: "state_changed";
      reason: "around_ended" | "call_ended" | "call_missed" | "friends";
      callId?: string;
    }
  | {
      type: "live_activity";
      sessionId: string;
      activityToken: string;
      event: "update" | "end";
      state: ActivityState;
      alert: boolean;
      sentAt: string;
    };

export type NoticeType = Notice["type"];

/** A notice for one device. */
export type Push = Notice & { to: string; token: string };

export interface Notifier {
  /** Resolves to "dead_token" when the address is gone for good. Throws on other failures. */
  send(push: Push): Promise<"sent" | "dead_token">;
}

// ---------------------------------------------------------------------------
// Copy and delivery (see the notification table in docs/REBUILD.md)
// ---------------------------------------------------------------------------

type Level = "passive" | "active" | "time-sensitive";

interface Alert {
  title?: string;
  body: string;
  level: Level;
  sound?: boolean;
  category?: string;
  threadId?: string;
  collapseId?: string;
  expiresAt?: string;
}

/** Apple's limit, in bytes. Our ids are ASCII. */
const MAX_COLLAPSE_ID = 64;

const CHECK_IN_COPY = {
  title: "Still around?",
  body: "Answer in a minute or we'll turn it off.",
};

const unixSeconds = (iso: string): number => Math.floor(Date.parse(iso) / 1000);

function alertFor(push: Push): Alert | null {
  switch (push.type) {
    case "offer":
      return {
        title: `${push.fromName}'s around`,
        body: "Got a few minutes?",
        level: "active",
        sound: true,
        category: "OFFER",
        threadId: "offers",
        collapseId: `offer-${push.fromId}`,
        expiresAt: push.closesAt,
      };
    case "call_ready":
      return {
        title: `${push.fromName}'s in`,
        body: "Tap to talk.",
        level: "time-sensitive",
        sound: true,
        category: "CALL",
        threadId: "calls",
        collapseId: `call-${push.callId}`,
        expiresAt: push.expiresAt,
      };
    case "check_in":
      return {
        ...CHECK_IN_COPY,
        level: "time-sensitive",
        sound: true,
        category: "CHECK_IN",
        threadId: "around",
        collapseId: "check-in",
        expiresAt: push.expiresAt,
      };
    case "invite_accepted":
      return {
        title: `${push.fromName} is in`,
        body: "You'll hear when they're around.",
        level: push.quiet ? "passive" : "active",
        sound: !push.quiet,
        threadId: "friends",
      };
    case "friend_request":
      return {
        body: `${push.fromName} wants to catch up with you.`,
        level: push.quiet ? "passive" : "active",
        sound: !push.quiet,
        threadId: "friends",
      };
    case "just_missed":
      return {
        body: `You and ${push.fromName} were both around but missed each other.`,
        level: "passive",
        threadId: "friends",
      };
    case "offer_closed":
    case "state_changed":
    case "live_activity":
      return null;
  }
}

/** The app reads these. FCM only carries strings. */
function dataFor(push: Push): Record<string, string> {
  const { to: _to, token: _token, ...rest } = push;
  const data: Record<string, string> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (typeof value === "string") data[key] = value;
  }
  return data;
}

export function toFcmMessage(push: Push): Message {
  if (push.type === "live_activity") {
    const sentAt = unixSeconds(push.sentAt);
    return {
      token: push.token,
      apns: {
        liveActivityToken: push.activityToken,
        headers: { "apns-priority": "10" },
        payload: {
          aps: {
            timestamp: sentAt,
            event: push.event,
            "content-state": push.state,
            ...(push.alert ? { alert: CHECK_IN_COPY } : {}),
            ...(push.event === "end" ? { "dismissal-date": sentAt } : {}),
          },
        },
      },
    };
  }

  const alert = alertFor(push);
  if (!alert) {
    return {
      token: push.token,
      data: dataFor(push),
      apns: {
        headers: { "apns-push-type": "background", "apns-priority": "5" },
        payload: { aps: { contentAvailable: true } },
      },
    };
  }
  return {
    token: push.token,
    notification: { ...(alert.title ? { title: alert.title } : {}), body: alert.body },
    data: dataFor(push),
    apns: {
      headers: {
        "apns-push-type": "alert",
        "apns-priority": alert.level === "passive" ? "5" : "10",
        ...(alert.collapseId ? { "apns-collapse-id": alert.collapseId.slice(0, MAX_COLLAPSE_ID) } : {}),
        ...(alert.expiresAt ? { "apns-expiration": String(unixSeconds(alert.expiresAt)) } : {}),
      },
      payload: {
        aps: {
          "interruption-level": alert.level,
          ...(alert.sound ? { sound: "default" } : {}),
          ...(alert.category ? { category: alert.category } : {}),
          ...(alert.threadId ? { threadId: alert.threadId } : {}),
        },
      },
    },
  };
}

const DEAD_TOKEN_CODES = new Set([
  "messaging/invalid-registration-token",
  "messaging/registration-token-not-registered",
]);

export class FcmNotifier implements Notifier {
  constructor(private readonly messaging: Messaging) {}

  async send(push: Push): Promise<"sent" | "dead_token"> {
    try {
      await this.messaging.send(toFcmMessage(push));
      return "sent";
    } catch (err) {
      if (DEAD_TOKEN_CODES.has((err as { code?: string }).code ?? "")) return "dead_token";
      throw err;
    }
  }
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

/**
 * Sends after the commit, without holding up the request or the tick. A failed push is logged
 * and dropped: whatever it announced has already happened, and the app shows it when opened.
 */
export class PushSender {
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly notifier: Notifier,
    private readonly db: Firestore,
    private readonly log: FastifyBaseLogger,
  ) {}

  send(pushes: Push[]): void {
    for (const push of pushes) {
      const task = this.deliver(push)
        .catch((err: unknown) => {
          this.log.warn({ err, push: push.type, to: push.to }, "Push failed");
        })
        .finally(() => this.inFlight.delete(task));
      this.inFlight.add(task);
    }
  }

  /** Waits for pushes already on their way. */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.all(this.inFlight);
  }

  private async deliver(push: Push): Promise<void> {
    if ((await this.notifier.send(push)) === "sent") return;
    this.log.info({ push: push.type, to: push.to }, "Dropping a dead push token");
    const ref = this.db.collection(Users.name).doc(push.to);
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return;
      const user = parseUser(snap.id, snap.data()!);
      // Only if it is still the same token: the device may have registered a new one.
      if (push.type === "live_activity") {
        if (user.around?.activityToken === push.activityToken) {
          tx.update(ref, { "around.activityToken": null });
        }
      } else if (user.fcmToken === push.token) {
        tx.update(ref, { fcmToken: null });
      }
    });
  }
}
