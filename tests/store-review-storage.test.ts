import { beforeEach, describe, expect, it, vi } from "vitest";
const storage = vi.hoisted(() => new Map<string, string>());
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => { storage.set(key, value); },
  },
}));
import { noteCompletedCall, requestReviewAfterCall } from "../apps/mobile/src/services/reviewStorage";

function recordThree(uid: string) {
  for (const [id, date] of [["a", 24], ["b", 25], ["c", 26]] as const) {
    const endedAt = new Date(2026, 10, date, 10).getTime();
    noteCompletedCall(uid, { id, status: "ended", connectedAt: endedAt - 30_000, endedAt });
  }
}

describe("native store review request orchestration", () => {
  beforeEach(() => storage.clear());

  it("requests only once even when the same home interaction is delivered twice", async () => {
    const uid = "one";
    recordThree(uid);
    const request = vi.fn(async () => undefined);
    const ask = () => requestReviewAfterCall(uid, "c", () => true, async () => true, request);
    await Promise.all([ask(), ask()]);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does not consume a review when the store is unavailable or the home screen loses focus", async () => {
    const uid = "two";
    recordThree(uid);
    const request = vi.fn(async () => undefined);
    let ready = true;
    await requestReviewAfterCall(uid, "c", () => ready, async () => false, request);
    await requestReviewAfterCall(uid, "c", () => ready, async () => { ready = false; return true; }, request);
    expect(request).not.toHaveBeenCalled();
    ready = true;
    await requestReviewAfterCall(uid, "c", () => ready, async () => true, request);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does not let one account's completed calls cause a review on another", async () => {
    recordThree("three");
    const request = vi.fn(async () => undefined);
    await requestReviewAfterCall("other", "c", () => true, async () => true, request);
    expect(request).not.toHaveBeenCalled();
  });
});
