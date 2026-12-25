import { createRequire } from "node:module";
import type { Message } from "firebase-admin/messaging";
import { describe, expect, test } from "vitest";
import { toFcmMessage, type Notice } from "../../src/services/push.js";

// The check firebase-admin itself runs before sending. It also puts Apple's names on fields.
const require = createRequire(import.meta.url);
const { validateMessage } = require("../../node_modules/firebase-admin/lib/messaging/messaging-internal.js") as {
  validateMessage(message: Message): void;
};

function sent(notice: Notice) {
  const message = toFcmMessage({ ...notice, to: "ben", token: "phone-ben" });
  validateMessage(message);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return message as any;
}

const closesAt = "2026-12-25T17:00:45.000Z";
const closesAtSeconds = Date.parse(closesAt) / 1000;

describe("what reaches the phone", () => {
  test("offer", () => {
    const message = sent({
      type: "offer",
      offerId: "o1",
      catchupId: "p1",
      fromId: "ana",
      fromName: "Ana",
      closesAt,
    });
    expect(message.token).toBe("phone-ben");
    expect(message.notification).toEqual({ title: "Ana's around", body: "Got a few minutes?" });
    expect(message.data).toEqual({
      type: "offer",
      offerId: "o1",
      catchupId: "p1",
      fromId: "ana",
      fromName: "Ana",
      closesAt,
    });
    expect(message.apns.headers).toEqual({
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-collapse-id": "offer-ana",
      "apns-expiration": String(closesAtSeconds),
    });
    expect(message.apns.payload.aps).toEqual({
      "interruption-level": "active",
      sound: "default",
      category: "OFFER",
      "thread-id": "offers",
    });
  });

  test("call ready and check-in break through, and check-in has its buttons", () => {
    const ready = sent({ type: "call_ready", callId: "c1", fromId: "b", fromName: "Ben", expiresAt: closesAt });
    expect(ready.notification).toEqual({ title: "Ben's in", body: "Tap to talk." });
    expect(ready.apns.payload.aps["interruption-level"]).toBe("time-sensitive");

    const checkIn = sent({ type: "check_in", sessionId: "s1", expiresAt: closesAt });
    expect(checkIn.notification).toEqual({
      title: "Still around?",
      body: "Answer in a minute or we'll turn it off.",
    });
    expect(checkIn.apns.payload.aps).toMatchObject({
      category: "CHECK_IN",
      "interruption-level": "time-sensitive",
    });
  });

  test("friend news is active, and silent in a quiet time", () => {
    const loud = sent({ type: "friend_request", catchupId: "p", fromName: "Ben", quiet: false });
    expect(loud.notification).toEqual({ body: "Ben wants to catch up with you." });
    expect(loud.apns.payload.aps).toMatchObject({ "interruption-level": "active", sound: "default" });
    const quiet = sent({ type: "invite_accepted", catchupId: "p", fromName: "Ben", quiet: true });
    expect(quiet.notification).toEqual({ title: "Ben is in", body: "You'll hear when they're around." });
    expect(quiet.apns.payload.aps["interruption-level"]).toBe("passive");
    expect(quiet.apns.payload.aps.sound).toBeUndefined();
  });

  test("just missed is passive and makes no sound", () => {
    const message = sent({ type: "just_missed", catchupId: "p", fromName: "Ben" });
    expect(message.notification.body).toBe("You and Ben were both around but missed each other.");
    expect(message.apns.payload.aps["interruption-level"]).toBe("passive");
    expect(message.apns.payload.aps.sound).toBeUndefined();
  });

  test("silent ones are background pushes with nothing to show", () => {
    for (const notice of [
      { type: "offer_closed", offerId: "o1", fromId: "ana" },
      { type: "state_changed", reason: "call_ended", callId: "c1" },
    ] as const) {
      const message = sent(notice);
      expect(message.notification).toBeUndefined();
      expect(message.apns.headers).toEqual({ "apns-push-type": "background", "apns-priority": "5" });
      expect(message.apns.payload.aps).toEqual({ "content-available": 1 });
    }
  });

  test("Live Activity updates carry exactly the agreed state", () => {
    const state = { phase: "checkIn", endsAt: closesAtSeconds, friendName: null } as const;
    const base = {
      type: "live_activity",
      sessionId: "s1",
      activityToken: "activity-1",
      state,
      sentAt: "2026-12-25T17:00:00.000Z",
    } as const;
    const update = sent({ ...base, event: "update", alert: true });
    expect(update).toEqual({
      token: "phone-ben",
      apns: {
        live_activity_token: "activity-1",
        headers: { "apns-priority": "10" },
        payload: {
          aps: {
            timestamp: closesAtSeconds - 45,
            event: "update",
            "content-state": state,
            alert: { title: "Still around?", body: "Answer in a minute or we'll turn it off." },
          },
        },
      },
    });
    const end = sent({ ...base, event: "end", alert: false });
    expect(end.apns.payload.aps).toEqual({
      timestamp: closesAtSeconds - 45,
      event: "end",
      "content-state": state,
      "dismissal-date": closesAtSeconds - 45,
    });
  });
});
