import { isTerminal, type CallRecord } from "@famcall/core";

const kind = "famcallMissedCall";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ttl = 24 * 60 * 60_000;

export function missedNotificationId(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return;
  const { type, callId } = data as { type?: unknown; callId?: unknown };
  if (type === kind && typeof callId === "string" && uuid.test(callId)) return callId;
}

export function callbackPhone(call: CallRecord | undefined, callId: string, uid: string, now: number): string | undefined {
  if (!call || call.id !== callId || call.calleeId !== uid || call.callerId === uid ||
      !call.participants.includes(uid) || !isTerminal(call.status) || call.status !== "missed" ||
      call.acceptedAtMs != null || typeof call.endedAtMs !== "number" ||
      call.endedAtMs < call.ringExpiresAtMs || call.endedAtMs > now || now - call.endedAtMs >= ttl ||
      !/^\+[1-9]\d{6,14}$/.test(call.callerPhone)) return;
  return call.callerPhone;
}

interface CallbackHooks {
  current: () => boolean;
  read: (id: string) => Promise<CallRecord | undefined>;
  claim: (id: string) => Promise<boolean>;
  dial: (phone: string, originalCallId: string) => void;
  now: () => number;
}

/** Retain no phone number from the notification; only the server may supply it. */
export async function openMissedCall(id: string, uid: string, hooks: CallbackHooks): Promise<void> {
  if (!hooks.current()) return;
  const call = await hooks.read(id);
  if (!hooks.current()) return;
  const phone = callbackPhone(call, id, uid, hooks.now());
  if (!phone || !await hooks.claim(id) || !hooks.current()) return;
  hooks.dial(phone, id);
}
