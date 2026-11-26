export const REVIEW_COOLDOWN_MS = 90 * 24 * 60 * 60 * 1000;
export const MIN_REVIEW_CALL_MS = 10_000;

interface CompletedCall {
  id: string;
  day: string;
}

export interface ReviewState {
  calls: CompletedCall[];
  lastRequestedAt: number | null;
}

export const emptyReviewState: ReviewState = { calls: [], lastRequestedAt: null };

function localDay(ms: number): string {
  const date = new Date(ms);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join("-");
}

export function recordReviewCall(state: ReviewState, call: {
  id: string;
  status: string;
  connectedAt: number | null;
  endedAt: number;
}): ReviewState {
  if (call.status !== "ended" || call.connectedAt === null ||
      call.endedAt - call.connectedAt < MIN_REVIEW_CALL_MS ||
      state.calls.some(item => item.id === call.id)) return state;
  const entry = { id: call.id, day: localDay(call.endedAt) };
  // Keep three recent calls plus an older distinct day when needed. A long
  // day of calling should not erase the evidence from the previous day.
  const recent = [...state.calls, entry].slice(-3);
  const priorDay = state.calls.find(item => item.day !== entry.day);
  if (priorDay && recent.every(item => item.day === entry.day)) recent.unshift(priorDay);
  return { ...state, calls: recent };
}

export function canRequestReview(state: ReviewState, callId: string, now: number): boolean {
  return state.calls.at(-1)?.id === callId && state.calls.length >= 3 &&
    new Set(state.calls.map(item => item.day)).size >= 2 &&
    (state.lastRequestedAt === null || now - state.lastRequestedAt >= REVIEW_COOLDOWN_MS);
}
