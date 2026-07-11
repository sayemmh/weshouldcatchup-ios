import admin from "firebase-admin";
import { clearUserFcmToken } from "./firestoreService.js";

/** FCM error codes that mean the token is dead and should be pruned. */
function isStaleTokenError(err: any): boolean {
  return (
    err?.code === "messaging/invalid-registration-token" ||
    err?.code === "messaging/registration-token-not-registered"
  );
}

/**
 * Prune a dead token from the owner's user doc (fire-and-forget).
 * Previously we only logged "Token should be removed" — now we remove it.
 */
function pruneStaleToken(ownerUserId: string | undefined, context: string): void {
  if (!ownerUserId) {
    console.warn(`Stale FCM token (${context}); owner unknown, cannot prune.`);
    return;
  }
  console.warn(`Stale FCM token (${context}); pruning for user=${ownerUserId}.`);
  clearUserFcmToken(ownerUserId).catch((err) => {
    console.error(`Failed to prune stale FCM token for user=${ownerUserId}:`, err);
  });
}

/**
 * Send a "catch up ping" push notification to a user.
 *
 * This is the notification a user sees when someone in their queue goes live
 * and the rotation engine picks them. The notification carries data the client
 * needs to join the call immediately.
 *
 * @param fcmToken - The recipient's FCM device token.
 * @param fromUserName - Display name of the user who went live.
 * @param fromUserId - UID of the user who went live.
 * @param catchupId - The catch-up relationship ID.
 * @param callId - The pre-created call document ID.
 */
export async function sendCatchUpPing(
  fcmToken: string,
  fromUserName: string,
  fromUserId: string,
  catchupId: string,
  callId: string,
  recipientUserId?: string,
): Promise<void> {
  const message: admin.messaging.Message = {
    token: fcmToken,
    notification: {
      title: "We Should Catch Up",
      body: `${fromUserName} is free to catch up \u{1F44B}`,
    },
    data: {
      type: "catch_up_ping",
      fromUserId,
      fromUserName,
      catchupId,
      callId,
    },
    android: {
      priority: "high",
      collapseKey: `ping-${fromUserId}`,
    },
    apns: {
      headers: {
        "apns-collapse-id": `ping-${fromUserId}`,
        "apns-expiration": `${Math.floor(Date.now() / 1000) + 25}`,
      },
      payload: {
        aps: {
          sound: "default",
          contentAvailable: true,
          "interruption-level": "time-sensitive",
        },
      },
    },
  };

  try {
    await admin.messaging().send(message);
  } catch (err: any) {
    if (isStaleTokenError(err)) pruneStaleToken(recipientUserId, `catch_up_ping catchup=${catchupId}`);
    throw err;
  }
}

/**
 * Send a silent "rotation_update" push to the live user (User A) so their
 * client can show who is currently being pinged.  This is a data-only message
 * — no notification banner.
 */
export async function sendRotationUpdate(
  fcmToken: string,
  pingingUserName: string,
  pingingUserId: string,
  recipientUserId?: string,
): Promise<void> {
  const message: admin.messaging.Message = {
    token: fcmToken,
    data: {
      type: "rotation_update",
      pingingUserName,
      pingingUserId,
    },
    android: {
      priority: "high",
    },
    apns: {
      payload: {
        aps: {
          contentAvailable: true,
        },
      },
    },
  };

  try {
    await admin.messaging().send(message);
  } catch (err: any) {
    if (isStaleTokenError(err)) pruneStaleToken(recipientUserId, "rotation_update");
    throw err;
  }
}

/**
 * Replace a stale ping notification with a "missed" message.
 * Uses the same collapse-id so it overwrites the original "is free" notification
 * rather than stacking a new one. This is more reliable than silent pushes
 * which iOS throttles.
 */
export async function sendPingExpired(
  fcmToken: string,
  fromUserId: string,
  fromUserName: string,
  recipientUserId?: string,
): Promise<void> {
  const message: admin.messaging.Message = {
    token: fcmToken,
    notification: {
      title: "We Should Catch Up",
      body: `You missed ${fromUserName} — they moved on. Next time!`,
    },
    data: {
      type: "ping_expired",
      fromUserId,
    },
    android: {
      priority: "high",
      collapseKey: `ping-${fromUserId}`,
    },
    apns: {
      headers: {
        "apns-collapse-id": `ping-${fromUserId}`,
      },
      payload: {
        aps: {
          sound: "",
        },
      },
    },
  };

  try {
    await admin.messaging().send(message);
  } catch (err: any) {
    if (isStaleTokenError(err)) pruneStaleToken(recipientUserId, "ping_expired");
  }
}

/**
 * Send a silent push to trigger the recipient's app to refresh their queue.
 * Used when someone removes a catchup so the other person's queue updates.
 */
export async function sendQueueUpdated(
  fcmToken: string,
): Promise<void> {
  const message: admin.messaging.Message = {
    token: fcmToken,
    data: {
      type: "queue_updated",
    },
    android: { priority: "high" },
    apns: {
      payload: {
        aps: { contentAvailable: true },
      },
    },
  };

  try {
    await admin.messaging().send(message);
  } catch {
    // Best effort.
  }
}

/**
 * Send a "call ready" push to User A when User B accepts the ping.
 *
 * This tells User A that someone accepted their catch-up request and
 * they should call /join-call to get Agora credentials and enter the call.
 */
export async function sendCallReady(
  fcmToken: string,
  fromUserName: string,
  fromUserId: string,
  catchupId: string,
  callId: string,
  recipientUserId?: string,
): Promise<void> {
  const message: admin.messaging.Message = {
    token: fcmToken,
    notification: {
      title: "We Should Catch Up",
      body: `${fromUserName} is joining your call!`,
    },
    data: {
      type: "call_ready",
      fromUserId,
      fromUserName,
      catchupId,
      callId,
    },
    android: {
      priority: "high",
    },
    apns: {
      payload: {
        aps: {
          sound: "default",
          contentAvailable: true,
          "interruption-level": "time-sensitive",
        },
      },
    },
  };

  try {
    await admin.messaging().send(message);
  } catch (err: any) {
    if (isStaleTokenError(err)) pruneStaleToken(recipientUserId, `call_ready callId=${callId}`);
    throw err;
  }
}

/**
 * Send a "call ended" push notification to the other participant.
 *
 * This is a backup mechanism: Agora's didOfflineOfUid should fire when
 * one side leaves, but if the connection was flaky it may be delayed.
 * This push ensures the other device dismisses the call UI promptly.
 */
export async function sendCallEnded(
  fcmToken: string,
  callerName: string,
  callId: string,
  duration: number,
  recipientUserId?: string,
): Promise<void> {
  const message: admin.messaging.Message = {
    token: fcmToken,
    data: {
      type: "call_ended",
      callId,
      callerName,
      duration: String(duration),
    },
    android: { priority: "high" },
    apns: {
      headers: {
        "apns-priority": "10",
      },
      payload: {
        aps: { contentAvailable: true },
      },
    },
  };

  try {
    await admin.messaging().send(message);
  } catch (err: any) {
    if (isStaleTokenError(err)) pruneStaleToken(recipientUserId, "call_ended");
    // Non-fatal — Agora's own disconnect detection is the primary mechanism.
  }
}

/**
 * Send a "{name} wants to catch up again" push to the OTHER person when someone
 * taps "Catch up again" on a caught-up pair. Tapping it opens the Caught Up list
 * where they can Accept.
 */
export async function sendRecatchRequest(
  fcmToken: string,
  fromUserName: string,
  fromUserId: string,
  catchupId: string,
  recipientUserId?: string,
): Promise<void> {
  const message: admin.messaging.Message = {
    token: fcmToken,
    notification: {
      title: "We Should Catch Up",
      body: `${fromUserName} wants to catch up again \u{1F44B}`,
    },
    data: {
      type: "recatch_request",
      fromUserId,
      fromUserName,
      catchupId,
    },
    android: { priority: "high" },
    apns: {
      payload: {
        aps: {
          sound: "default",
        },
      },
    },
  };

  try {
    await admin.messaging().send(message);
  } catch (err: any) {
    if (isStaleTokenError(err)) pruneStaleToken(recipientUserId, `recatch_request catchup=${catchupId}`);
    // Non-fatal — the request is also visible in the Caught Up list on refresh.
  }
}

/**
 * Send a "{name} is back in your queue" push to the requester when the other
 * person accepts their re-catch request. Carries a queue refresh hint.
 */
export async function sendRecatchAccepted(
  fcmToken: string,
  fromUserName: string,
  fromUserId: string,
  catchupId: string,
  recipientUserId?: string,
): Promise<void> {
  const message: admin.messaging.Message = {
    token: fcmToken,
    notification: {
      title: "We Should Catch Up",
      body: `${fromUserName} is back in your queue`,
    },
    data: {
      type: "recatch_accepted",
      fromUserId,
      fromUserName,
      catchupId,
    },
    android: { priority: "high" },
    apns: {
      payload: {
        aps: {
          sound: "default",
          contentAvailable: true,
        },
      },
    },
  };

  try {
    await admin.messaging().send(message);
  } catch (err: any) {
    if (isStaleTokenError(err)) pruneStaleToken(recipientUserId, `recatch_accepted catchup=${catchupId}`);
    // Non-fatal.
  }
}

/**
 * Send a notification when someone accepts a catch-up invite.
 *
 * @param fcmToken - The recipient's (invite creator's) FCM device token.
 * @param userName - Display name of the user who accepted.
 * @param catchupId - The catch-up relationship ID.
 */
export async function sendInviteAccepted(
  fcmToken: string,
  userName: string,
  catchupId: string,
  recipientUserId?: string,
): Promise<void> {
  const message: admin.messaging.Message = {
    token: fcmToken,
    notification: {
      title: "Invite Accepted!",
      body: `${userName} accepted your catch-up invite.`,
    },
    data: {
      type: "invite_accepted",
      userName,
      catchupId,
    },
    android: {
      priority: "high",
    },
    apns: {
      payload: {
        aps: {
          sound: "default",
        },
      },
    },
  };

  try {
    await admin.messaging().send(message);
  } catch (err: any) {
    if (isStaleTokenError(err)) pruneStaleToken(recipientUserId, `invite_accepted catchup=${catchupId}`);
    throw err;
  }
}

/**
 * Missed-connection nudge: both of you were around at once recently but no
 * call happened. Heavily rate-limited by the caller (days apart, per user).
 */
export async function sendMissedConnection(
  fcmToken: string,
  otherName: string,
  recipientUserId?: string,
): Promise<void> {
  const message: admin.messaging.Message = {
    token: fcmToken,
    notification: {
      title: "We Should Catch Up",
      body: `You and ${otherName} were both around this week — the timing just missed. One of you only has to tap first 👋`,
    },
    data: {
      type: "missed_connection",
    },
    android: {
      priority: "normal",
      collapseKey: "missed-connection",
    },
    apns: {
      headers: {
        "apns-collapse-id": "missed-connection",
      },
      payload: {
        aps: {
          sound: "",
          "interruption-level": "passive",
        },
      },
    },
  };

  try {
    await admin.messaging().send(message);
  } catch (err: any) {
    if (isStaleTokenError(err)) pruneStaleToken(recipientUserId, "missed_connection");
    // Non-fatal — purely a re-engagement nicety.
  }
}

/**
 * Soft "still around?" check-in, sent after a long stretch of being around with
 * no app activity. Ignoring it long enough lets the sweeper quietly auto-pause
 * availability — this notification is the advance warning, so the auto-pause
 * itself never surprises anyone.
 */
export async function sendStillAround(
  fcmToken: string,
  recipientUserId?: string,
): Promise<void> {
  const message: admin.messaging.Message = {
    token: fcmToken,
    notification: {
      title: "Still around?",
      body: "Your line's been open a while. Open the app to stay around — or ignore this and we'll quietly turn it off.",
    },
    data: {
      type: "still_around",
    },
    android: {
      priority: "normal",
      collapseKey: "still-around",
    },
    apns: {
      headers: {
        "apns-collapse-id": "still-around",
      },
      payload: {
        aps: {
          sound: "",
          "interruption-level": "passive",
        },
      },
    },
  };

  try {
    await admin.messaging().send(message);
  } catch (err: any) {
    if (isStaleTokenError(err)) pruneStaleToken(recipientUserId, "still_around");
    // Non-fatal — worst case the auto-pause happens without the warning.
  }
}
