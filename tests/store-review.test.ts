import { describe, expect, it } from "vitest";
import { canRequestReview, emptyReviewState, MIN_REVIEW_CALL_MS, recordReviewCall, REVIEW_COOLDOWN_MS, type ReviewState } from "../apps/mobile/src/services/reviewEligibility";

const at = (day: number, minute = 0) => new Date(2026, 10, day, 17, minute).getTime();
const completed = (state: ReviewState, id: string, day: number, minute = 0) =>
  recordReviewCall(state, { id, status: "ended", connectedAt: at(day, minute) - MIN_REVIEW_CALL_MS, endedAt: at(day, minute) });

describe("store review eligibility", () => {
  it("waits for a third distinct completed call, spread across at least two days", () => {
    const one = completed(emptyReviewState, "a", 25);
    const two = completed(one, "b", 25, 1);
    expect(canRequestReview(two, "b", at(25, 1))).toBe(false);
    const three = completed(two, "c", 26);
    expect(canRequestReview(three, "c", at(26))).toBe(true);
    expect(canRequestReview(three, "b", at(26))).toBe(false);
  });

  it("does not treat three same-day calls as eligible", () => {
    const state = ["a", "b", "c"].reduce((memo, id, i) => completed(memo, id, 25, i), emptyReviewState);
    expect(canRequestReview(state, "c", at(25, 2))).toBe(false);
    const next = completed(state, "d", 26);
    expect(canRequestReview(next, "d", at(26))).toBe(true);
  });

  it.each(["cancelled", "missed", "declined", "failed", "ringing", "accepted"])("ignores %s calls", status => {
    expect(recordReviewCall(emptyReviewState, { id: "a", status, connectedAt: at(25), endedAt: at(25, 1) })).toBe(emptyReviewState);
  });

  it("does not count calls that never connected, calls under 10 seconds, or duplicate events", () => {
    const endedAt = at(26);
    expect(recordReviewCall(emptyReviewState, { id: "a", status: "ended", connectedAt: null, endedAt })).toBe(emptyReviewState);
    expect(recordReviewCall(emptyReviewState, { id: "b", status: "ended", connectedAt: endedAt - MIN_REVIEW_CALL_MS + 1, endedAt })).toBe(emptyReviewState);
    const state = completed(emptyReviewState, "c", 26);
    expect(completed(state, "c", 26)).toBe(state);
  });

  it("keeps the cooldown even after more calls and accepts the exact boundary", () => {
    const first = completed(emptyReviewState, "a", 25);
    const state = completed(completed(first, "b", 25, 1), "c", 26);
    const requestAt = at(26);
    const next = completed({ ...state, lastRequestedAt: requestAt }, "d", 26, 3);
    expect(canRequestReview(next, "d", requestAt + REVIEW_COOLDOWN_MS - 1)).toBe(false);
    expect(canRequestReview(next, "d", requestAt + REVIEW_COOLDOWN_MS)).toBe(true);
  });

  it("retains prior-day evidence in a bounded history", () => {
    const first = completed(emptyReviewState, "earlier", 25);
    const state = Array.from({ length: 20 }, (_, i) => i).reduce((memo, i) => completed(memo, String(i), 26, i), first);
    expect(state.calls).toHaveLength(4);
    expect(canRequestReview(state, "19", at(26, 19))).toBe(true);
  });
});
