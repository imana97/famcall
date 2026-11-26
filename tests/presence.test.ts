import { describe, expect, it } from "vitest";
import { PRESENCE_LEASE_MS, updatePresenceState, type PresenceState } from "../backend/src/presence";

const now = 1_800_000_010_000;
const event = (deviceId: string, sequence: number, active: boolean, enabled?: boolean) =>
  ({ deviceId, sequence, active, enabled });

function apply(state: PresenceState, e: ReturnType<typeof event>, date = now) {
  const next = updatePresenceState(state, e, date);
  if (!next.changed) throw new Error("Expected a change.");
  return next;
}

describe("presence projection", () => {
  it("is on by default and publishes a finite, coarse activity projection", () => {
    const result = apply({}, event("a", 1, true));
    expect(result.enabled).toBe(true);
    expect(result.view).toEqual({
      visible: true, onlineUntilMs: now + PRESENCE_LEASE_MS,
      lastSeenAtMs: Math.floor(now / 60_000) * 60_000,
    });
  });

  it("stays online when one device leaves, then falls back to last seen when both leave", () => {
    const first = apply({}, event("a", 1, true));
    const second = apply(first.state, event("b", 1, true), now + 1000);
    const third = apply(second.state, event("a", 2, false), now + 2000);
    expect(third.view).toMatchObject({ visible: true, onlineUntilMs: now + 1000 + PRESENCE_LEASE_MS });
    const fourth = apply(third.state, event("b", 2, false), now + 3000);
    expect(fourth.view).toMatchObject({ visible: true, onlineUntilMs: 0 });
  });

  it("hides and deletes last activity on opt-out, including for other devices", () => {
    const first = apply({}, event("a", 1, true));
    const second = apply(first.state, event("b", 1, true), now + 1000);
    const off = apply(second.state, event("a", 2, true, false), now + 3000);
    expect(off.view).toEqual({ visible: false });
    expect(off.state.lastSeenAtMs).toBeUndefined();
    expect(Object.values(off.state.devices ?? {}).every(device => device.activeUntilMs === 0)).toBe(true);
    expect(updatePresenceState(off.state, event("b", 2, true), now + 8000)).toEqual({ changed: false, enabled: false });
  });

  it("does not resurrect prior timestamps on opt-in until it sees new activity", () => {
    const first = apply({}, event("a", 1, true));
    const off = apply(first.state, event("a", 2, true, false), now + 1000);
    const on = apply(off.state, event("a", 3, false, true), now + 2000);
    expect(on.view).toEqual({ visible: false });
    const active = apply(on.state, event("a", 4, true), now + 60_000);
    expect(active.view).toMatchObject({ visible: true, lastSeenAtMs: Math.floor((now + 60_000) / 60_000) * 60_000 });
  });

  it("ignores old and retried device sequences", () => {
    const first = apply({}, event("a", 4, true));
    const stopped = apply(first.state, event("a", 5, false), now + 1000);
    expect(updatePresenceState(stopped.state, event("a", 4, true), now + 15_000)).toEqual({ changed: false, enabled: true });
  });

  it("caps account heartbeat churn without blocking opt-out", () => {
    let state: PresenceState = {};
    for (let i = 0; i < 16; i++) state = apply(state, event(String(i), 1, true)).state;
    expect(Object.keys(state.devices ?? {})).toHaveLength(8);
    expect(updatePresenceState(state, event("excess", 1, true), now)).toEqual({ changed: false, enabled: true });
    expect(apply(state, event("excess", 2, true, false)).view).toEqual({ visible: false });
  });
});
