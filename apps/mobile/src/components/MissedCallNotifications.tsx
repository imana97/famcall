import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { router, useRootNavigationState } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  clearLastNotificationResponse, getLastNotificationResponse, DEFAULT_ACTION_IDENTIFIER, setNotificationHandler, useLastNotificationResponse,
} from "expo-notifications";
import type { CallRecord } from "@famcall/core";
import { useSession } from "../state/Session";
import { useCalling } from "../state/Calling";
import { useCallReadiness } from "../state/CallReadiness";
import { api, auth } from "../services/firebase";
import { missedNotificationId, openMissedCall } from "../services/missedCallCallback";
import { useMissedAlertsSupported, watchMissedAlertRegistration } from "../services/missedAlertRegistration";

if (Platform.OS === "ios" || Platform.OS === "android")
  setNotificationHandler({
    handleNotification: async notification => {
      const isMissed = !!missedNotificationId(notification.request.content.data);
      return { shouldShowBanner: isMissed, shouldShowList: isMissed, shouldPlaySound: isMissed, shouldSetBadge: false };
    },
  });

// Serialize the cold-start response and listener delivery. Persist the last
// consumed IDs so a stale native response cannot call again after a restart.
let serial: Promise<unknown> = Promise.resolve();
function claimCallback(uid: string, id: string): Promise<boolean> {
  const current = serial.then(async () => {
    const key = "famcall-missed-taps:" + uid;
    const stored = await AsyncStorage.getItem(key);
    const ids: string[] = stored ? JSON.parse(stored) : [];
    if (ids.includes(id)) return false;
    await AsyncStorage.setItem(key, JSON.stringify([...ids.slice(-199), id]));
    return true;
  });
  serial = current.catch(() => undefined);
  return current;
}

export function MissedCallNotifications() {
  const result = useLastNotificationResponse();
  const nav = useRootNavigationState();
  const { ready, user } = useSession();
  const { checked } = useCallReadiness();
  const { canStartOutgoing } = useCalling();
  const uid = user?.uid;
  const supported = useMissedAlertsSupported(uid);
  useEffect(() => uid && supported ? watchMissedAlertRegistration(uid) : undefined, [uid, supported]);

  useEffect(() => {
    if (!ready || !checked || !nav?.key || result?.actionIdentifier !== DEFAULT_ACTION_IDENTIFIER) return;
    const id = missedNotificationId(result.notification.request.content.data);
    if (!id) return;
    let mounted = true;
    let started = false;
    const consume = () => {
      if (!mounted || started || AppState.currentState !== "active") return;
      started = true;
      // Do not carry a notification tap into a different auth session, and do
      // not retry automatically after a busy call or permission denial.
      const clearIfCurrent = () => {
        if (getLastNotificationResponse()?.notification.request.identifier === result.notification.request.identifier)
          clearLastNotificationResponse();
      };
      if (!uid) { clearIfCurrent(); return; }
      const current = () => mounted && AppState.currentState === "active" &&
        auth.currentUser?.uid === uid && canStartOutgoing();
      void openMissedCall(id, uid, {
        current,
        read: callId => api<CallRecord>("resolveMissedCallback", { callId }),
        claim: callbackId => claimCallback(uid, callbackId),
        dial: (phone, missedCallId) => router.push({
          pathname: "/call/[id]", params: { id: "new", phone, missedCallId },
        }),
        now: Date.now,
      }).catch(() => undefined).finally(clearIfCurrent);
    };
    const app = AppState.addEventListener("change", consume);
    consume();
    return () => { mounted = false; app.remove(); };
  }, [ready, checked, nav?.key, result, uid, canStartOutgoing]);
  return null;
}
