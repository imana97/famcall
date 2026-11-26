import { describe, expect, it, vi } from "vitest";
import type { CallRecord } from "@famcall/core";
import { callbackPhone, missedNotificationId, openMissedCall } from "../apps/mobile/src/services/missedCallCallback";
import { isFreshMissedCall, missedAndroidPush, missedApplePush } from "../backend/src/missedNotification";

const id = "71111111-2222-4333-8444-555555555555";
const now = 200_000_000;
const call: CallRecord = {
  id, callerId: "caller", calleeId: "callee", participants: ["caller", "callee"],
  callerPhone: "+16175551000", calleePhone: "+16175552000", status: "missed",
  createdAtMs: now - 46_000, ringExpiresAtMs: now - 1_000, endedAtMs: now - 900,
};

describe("missed-call push", () => {
  it("only treats a fresh authoritative, unanswered timeout as missed", () => {
    expect(isFreshMissedCall(call, now)).toBe(true);
    expect(isFreshMissedCall({ ...call, endedAtMs: call.ringExpiresAtMs - 1 }, now)).toBe(false);
    expect(isFreshMissedCall({ ...call, acceptedAtMs: now - 900 }, now)).toBe(false);
    expect(isFreshMissedCall({ ...call, status: "cancelled" }, now)).toBe(false);
    expect(isFreshMissedCall({ ...call, status: "failed" }, now)).toBe(false);
    expect(isFreshMissedCall({ ...call, status: "ended" }, now)).toBe(false);
    expect(isFreshMissedCall(call, now + 86_400_000)).toBe(false);
  });

  it("encodes the same safe opaque reference for Expo Android and ordinary APNs alerts", () => {
    const apple = missedApplePush(call);
    const android = missedAndroidPush(call);
    expect(missedNotificationId(apple)).toBe(id);
    expect(missedNotificationId(JSON.parse(android.body))).toBe(id);
    expect(android.channelId).toBe("missed-calls");
    expect(android.tag).toBe(id);
    expect(apple.aps.alert.title).toMatch(/Missed/);
    for (const person of [call.callerPhone, call.calleePhone, '"caller"', '"callee"'])
      expect(JSON.stringify([apple, android])).not.toContain(person);
    expect(missedNotificationId({ type: "famcallMissedCall", callId: "../calls" })).toBeUndefined();
  });
});

describe("missed-call callback", () => {
  it("only resolves the original caller for the original recipient", () => {
    expect(callbackPhone(call, id, "callee", now)).toBe(call.callerPhone);
    expect(callbackPhone(call, id, "caller", now)).toBeUndefined();
    expect(callbackPhone(call, id, "stranger", now)).toBeUndefined();
    expect(callbackPhone({ ...call, status: "ended" }, id, "callee", now)).toBeUndefined();
    expect(callbackPhone(call, id, "callee", now + 86_400_000)).toBeUndefined();
  });

  it("starts a single route from the primary tap or duplicate cold-start response", async () => {
    const seen = new Set<string>();
    const dial = vi.fn();
    const hooks = {
      current: () => true, read: async () => call,
      claim: async (key: string) => { if (seen.has(key)) return false; seen.add(key); return true; },
      dial, now: () => now,
    };
    await Promise.all([openMissedCall(id, "callee", hooks), openMissedCall(id, "callee", hooks)]);
    expect(dial).toHaveBeenCalledExactlyOnceWith(call.callerPhone, id);
  });

  it("does not route when an active call or auth change makes the tap unsafe", async () => {
    let available = true;
    const claim = vi.fn(async () => true);
    const dial = vi.fn();
    const read = vi.fn(async () => { available = false; return call; });
    const hooks = { current: () => available, read, claim, dial, now: () => now };
    await openMissedCall(id, "callee", hooks);
    await openMissedCall(id, "callee", hooks);
    expect(read).toHaveBeenCalledOnce();
    expect(claim).not.toHaveBeenCalled();
    expect(dial).not.toHaveBeenCalled();
  });
});
