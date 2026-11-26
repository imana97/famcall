import AsyncStorage from "@react-native-async-storage/async-storage";
import { canRequestReview, emptyReviewState, recordReviewCall, type ReviewState } from "./reviewEligibility";

let operation: Promise<unknown> = Promise.resolve();
const eligibleCalls = new Map<string, string>();
const key = (uid: string) => `famcall:store-review:v1:${uid}`;
function serialize(task: () => Promise<void>): Promise<void> {
  const next = operation.then(task);
  operation = next.catch(() => undefined);
  return next;
}
async function load(uid: string): Promise<ReviewState> {
  const value = await AsyncStorage.getItem(key(uid));
  if (!value) return emptyReviewState;
  const parsed = JSON.parse(value) as ReviewState;
  return Array.isArray(parsed.calls) &&
    (parsed.lastRequestedAt === null || typeof parsed.lastRequestedAt === "number")
    ? parsed : emptyReviewState;
}

export function noteCompletedCall(uid: string, call: Parameters<typeof recordReviewCall>[1]): void {
  void serialize(async () => {
    const state = await load(uid);
    const next = recordReviewCall(state, call);
    if (next === state) return;
    await AsyncStorage.setItem(key(uid), JSON.stringify(next));
    eligibleCalls.set(uid, call.id);
  }).catch(() => undefined);
}

export function requestReviewAfterCall(uid: string, callId: string, ready: () => boolean,
  available: () => Promise<boolean>, request: () => Promise<void>): Promise<void> {
  return serialize(async () => {
    if (!ready() || eligibleCalls.get(uid) !== callId) return;
    const state = await load(uid);
    if (!canRequestReview(state, callId, Date.now()) || !await available() || !ready()) return;
    // The OS does not report whether it displayed the prompt or received a review.
    const now = Date.now();
    await AsyncStorage.setItem(key(uid), JSON.stringify({ ...state, lastRequestedAt: now }));
    if (!ready()) {
      await AsyncStorage.setItem(key(uid), JSON.stringify(state));
      return;
    }
    eligibleCalls.delete(uid);
    await request();
  });
}
