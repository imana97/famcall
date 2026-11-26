/** App-controlled lease; storage and Firestore authority remain server-side. */
export const PRESENCE_LEASE_MS = 85_000;
const MAX_DEVICES = 8;
const KEEP_SEQUENCE_MS = 86_400_000;

export interface PresenceState {
  enabled?: boolean;
  lastSeenAtMs?: number;
  heartbeatWindow?: { minute: number; count: number };
  devices?: Record<string, { sequence: number; updatedAtMs: number; activeUntilMs: number }>;
}
export interface PresenceEvent { deviceId: string; sequence: number; active: boolean; enabled?: boolean }

export function updatePresenceState(current: PresenceState, event: PresenceEvent, now: number) {
  const prior = current.devices?.[event.deviceId];
  const enabled = typeof current.enabled === "boolean" ? current.enabled : true;
  if (prior && event.sequence <= prior.sequence) return { changed: false, enabled } as const;
  const nextEnabled = event.enabled ?? enabled;
  const reset = nextEnabled !== enabled;
  if (event.enabled === undefined && (!nextEnabled || (!event.active && !prior))) return { changed: false, enabled: nextEnabled } as const;
  if (event.enabled === undefined && event.active && prior?.activeUntilMs && prior.activeUntilMs > now &&
      now - prior.updatedAtMs < 15_000) return { changed: false, enabled: nextEnabled } as const;
  const minute = Math.floor(now / 60_000);
  const count = current.heartbeatWindow?.minute === minute ? current.heartbeatWindow.count : 0;
  if (event.enabled === undefined && event.active && count >= 16) return { changed: false, enabled: nextEnabled } as const;
  const devices = Object.fromEntries(
    Object.entries(current.devices ?? {}).filter(([, item]) => now - item.updatedAtMs <= KEEP_SEQUENCE_MS)
      .map(([id, item]) => [id, { ...item }])
  );
  // Keep ordering receipts when sharing is off, but no lease or activity history.
  if (reset || !nextEnabled)
    for (const device of Object.values(devices)) device.activeUntilMs = 0;
  const activeUntilMs = nextEnabled && event.active ? now + PRESENCE_LEASE_MS : 0;
  devices[event.deviceId] = { sequence: event.sequence, updatedAtMs: now, activeUntilMs };
  const bounded = Object.fromEntries(Object.entries(devices)
    .sort(([left, a], [right, b]) => Number(right === event.deviceId) - Number(left === event.deviceId) || b.updatedAtMs - a.updatedAtMs)
    .slice(0, MAX_DEVICES));
  const previousLastSeen = reset ? undefined : current.lastSeenAtMs;
  const lastSeenAtMs = nextEnabled
    ? event.active || (enabled && (prior?.activeUntilMs ?? 0) > now) ? now : previousLastSeen
    : undefined;
  const state: PresenceState = {
    enabled: nextEnabled, devices: bounded,
    heartbeatWindow: { minute, count: count + Number(event.enabled === undefined && event.active) },
  };
  if (lastSeenAtMs !== undefined) state.lastSeenAtMs = lastSeenAtMs;
  const onlineUntilMs = Math.max(0, ...Object.values(bounded).map(device => device.activeUntilMs));
  return { changed: true, enabled: nextEnabled, state,
    view: nextEnabled && lastSeenAtMs !== undefined
      ? { visible: true as const, onlineUntilMs, lastSeenAtMs: Math.floor(lastSeenAtMs / 60_000) * 60_000 }
      : { visible: false as const },
  } as const;
}
