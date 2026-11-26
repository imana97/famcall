import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { useIsFocused } from "expo-router";
import * as StoreReview from "expo-store-review";
import { useCalling } from "../state/Calling";
import { isE2E } from "./firebase";
import { recordTestMetric } from "./e2eDiagnostics";

import { requestReviewAfterCall } from "./reviewStorage";

export function useCallReview(uid: string | undefined, idleHome: boolean): void {
  const focused = useIsFocused();
  const { call, cancelledBeforeStart } = useCalling();
  const callId = call?.id;
  const status = call?.status;
  useEffect(() => {
    if (!uid || !focused || !idleHome || !callId || status !== "ended" || cancelledBeforeStart ||
        (Platform.OS !== "ios" && Platform.OS !== "android")) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ready = () => alive && AppState.currentState === "active";
    const schedule = () => {
      if (timer) clearTimeout(timer);
      if (!ready()) return;
      timer = setTimeout(() => {
        void requestReviewAfterCall(uid, callId, ready,
          () => isE2E ? Promise.resolve(true) : StoreReview.isAvailableAsync(),
          async () => {
            if (isE2E) recordTestMetric({ kind: "native-review-request-eligible" });
            else await StoreReview.requestReview();
          },
        ).catch(() => undefined);
      }, 1200);
    };
    schedule();
    const sub = AppState.addEventListener("change", schedule);
    return () => { alive = false; if (timer) clearTimeout(timer); sub.remove(); };
  }, [uid, focused, idleHome, callId, status, cancelledBeforeStart]);
}
