import { useEffect, useState } from "react";
import { AppState, Linking, Platform } from "react-native";
import {
  addPushTokenListener, AndroidImportance, getDevicePushTokenAsync,
  getPermissionsAsync, requestPermissionsAsync, setNotificationChannelAsync,
} from "expo-notifications";
import { api, auth, isE2E } from "./firebase";
import { prepareDeviceRegistration } from "./deviceRegistrationStorage";

const paused = new Set<string>();
const lastRegistered = new Map<string, { token: string; at: number }>();
const maxAge = 12 * 60 * 60_000;
export function useMissedAlertsSupported(uid: string | undefined) {
  const [supportedUid, setSupportedUid] = useState<string>();
  useEffect(() => {
    if (!uid || (Platform.OS !== "ios" && Platform.OS !== "android")) return;
    let active = true;
    let revision = 0;
    const refresh = async () => {
      const attempt = ++revision;
      const supported = await api<{ supported: boolean }>("missedAlertAvailability")
        .then(result => result.supported === true, () => false);
      if (active && revision === attempt && auth.currentUser?.uid === uid)
        setSupportedUid(supported ? uid : undefined);
    };
    void refresh();
    const subscription = AppState.addEventListener("change", state => {
      if (state === "active") void refresh();
    });
    return () => { active = false; subscription.remove(); };
  }, [uid]);
  return !!uid && supportedUid === uid;
}

export const missedAlertChannel = "missed-calls";

export function pauseMissedAlertRegistration(uid: string) {
  paused.add(uid);
  lastRegistered.delete(uid);
  return () => paused.delete(uid);
}

async function prepareChannel() {
  if (Platform.OS === "android")
    await setNotificationChannelAsync(missedAlertChannel, {
      name: "Missed calls",
      importance: AndroidImportance.DEFAULT,
    });
}

/** The operating-system prompt is shown only from the user's settings action. */
export async function enableMissedAlerts() {
  if (isE2E || AppState.currentState !== "active") return;
  await prepareChannel();
  const permission = await getPermissionsAsync();
  if (!permission.granted && !permission.canAskAgain) { await Linking.openSettings(); return false; }
  if (!permission.granted && !(await requestPermissionsAsync()).granted) return false;
  const uid = auth.currentUser?.uid;
  if (uid) await registerMissedAlerts(uid);
  return true;
}

export async function registerMissedAlerts(uid: string, supplied?: string, alive = () => true) {
  const current = () => alive() && auth.currentUser?.uid === uid && !paused.has(uid) && AppState.currentState === "active";
  if (isE2E || (Platform.OS !== "ios" && Platform.OS !== "android") || !current()) return;
  await prepareChannel();
  if (!current() || !(await getPermissionsAsync()).granted) return;
  const token = supplied ?? (await getDevicePushTokenAsync()).data;
  if (!current() || typeof token !== "string") return;
  const registered = lastRegistered.get(uid);
  if (registered?.token === token && Date.now() - registered.at < maxAge) return;
  const registration = await prepareDeviceRegistration();
  if (!current()) return;
  await api("registerMissedAlertDevice", {
    userId: uid,
    ...registration,
    token,
    type: Platform.OS === "ios" ? "APNS_ALERT" : "FCM_ALERT",
  });
  if (current()) lastRegistered.set(uid, { token, at: Date.now() });
}

export function watchMissedAlertRegistration(uid: string) {
  if (isE2E || (Platform.OS !== "ios" && Platform.OS !== "android")) return () => {};
  let alive = true;
  // Token and foreground events can arrive together. Keep native reads ordered
  // and let the registration sequence settle any server response reordering.
  let pending: Promise<void> = Promise.resolve();
  const refresh = (token?: string) => {
    pending = pending.then(() => registerMissedAlerts(uid, token, () => alive)).catch(() => undefined);
  };
  const rotation = addPushTokenListener(token => {
    if (typeof token.data === "string") refresh(token.data);
  });
  const app = AppState.addEventListener("change", state => { if (state === "active") refresh(); });
  refresh();
  return () => { alive = false; rotation.remove(); app.remove(); };
}
