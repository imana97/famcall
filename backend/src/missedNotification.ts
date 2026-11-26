import type { CallRecord } from "@famcall/core";

export const MISSED_NOTIFICATION_TTL_MS = 24 * 60 * 60_000;
export const MISSED_NOTIFICATION_CHANNEL = "missed-calls";
export const MISSED_NOTIFICATION_TYPE = "famcallMissedCall";
export const missedNotificationTitle = "Missed FamCall call";
export const missedNotificationBody = "Tap to call back.";

export function isFreshMissedCall(call: CallRecord | undefined, now: number): call is CallRecord {
  return !!call && call.status === "missed" && call.acceptedAtMs == null &&
    typeof call.endedAtMs === "number" && call.endedAtMs >= call.ringExpiresAtMs &&
    now >= call.endedAtMs && now - call.endedAtMs < MISSED_NOTIFICATION_TTL_MS;
}

export function missedNotificationData(call: CallRecord) {
  // Do not include the phone number, caller ID, or any contact name in the push.
  // The recipient looks up the authorized call after tapping.
  return { type: MISSED_NOTIFICATION_TYPE, callId: call.id };
}

export function missedAndroidPush(call: CallRecord) {
  return {
    title: missedNotificationTitle,
    message: missedNotificationBody,
    body: JSON.stringify(missedNotificationData(call)),
    channelId: MISSED_NOTIFICATION_CHANNEL,
    tag: call.id,
  };
}

export function missedApplePush(call: CallRecord) {
  return {
    aps: {
      alert: { title: missedNotificationTitle, body: missedNotificationBody },
      sound: "default",
    },
    ...missedNotificationData(call),
  };
}
