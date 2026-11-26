import { createContext, useContext, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { useNetInfo } from "@react-native-community/netinfo";
import { randomUUID } from "expo-crypto";
import { doc, onSnapshot } from "@react-native-firebase/firestore";
import { api, auth, database } from "../services/firebase";
import { useSession } from "./Session";

export interface ContactPresence {
  onlineUntilMs: number;
  lastSeenAtMs: number;
}

interface Preferences {
  uid: string;
  enabled: boolean;
  ready: boolean;
}

const Context = createContext<{
  enabled: boolean;
  ready: boolean;
  setEnabled: (enabled: boolean) => Promise<void>;
}>({ enabled: true, ready: false, async setEnabled() {} });
const HEARTBEAT_MS = 42_000;
const device = { id: "", sequence: 0 };

async function publish(uid: string, active: boolean, enabled?: boolean) {
  if (auth.currentUser?.uid !== uid) throw new Error("Account changed.");
  if (!device.id) device.id = randomUUID();
  const sequence = ++device.sequence;
  return api<{ enabled: boolean }>("updatePresence", { userId: uid, deviceId: device.id, sequence, active, enabled });
}

export function PresenceProvider({ children }: React.PropsWithChildren) {
  const { user } = useSession();
  const uid = user?.uid;
  const [preference, setPreference] = useState<Preferences>();
  const latest = uid && preference?.uid === uid ? preference : undefined;
  const sharing = latest?.enabled ?? true;
  const ready = latest?.ready ?? false;
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const heartbeat = useEffectEvent((account: string, active: boolean) => {
    const operation = queue.current.then(() => publish(account, active));
    queue.current = operation.catch(() => undefined);
    return operation;
  });

  useEffect(() => {
    if (!uid) return;
    return onSnapshot(doc(database, "users", uid, "presencePrefs", "visibility"), { includeMetadataChanges: true }, snap => {
      if (auth.currentUser?.uid !== uid) return;
      if (snap.metadata.fromCache) {
        setPreference(prev => ({ uid, enabled: prev?.uid === uid ? prev.enabled : true, ready: false }));
        return;
      }
      setPreference({ uid, enabled: snap.data()?.enabled !== false, ready: true });
    }, () => {
      if (auth.currentUser?.uid === uid)
        setPreference(prev => ({ uid, enabled: prev?.uid === uid ? prev.enabled : true, ready: false }));
    });
  }, [uid]);

  useEffect(() => {
    if (!uid || !ready || !sharing) return;
    let lastActive: boolean | undefined;
    // Initial boot can precede the server's acknowledgment of registerProfile.
    const update = (force = false) => {
      const active = AppState.currentState === "active";
      if (active === lastActive && !force) return;
      lastActive = active;
      void heartbeat(uid, active).catch(() => undefined);
    };
    update();
    const sub = AppState.addEventListener("change", () => update());
    const timer = setInterval(() => { if (AppState.currentState === "active") update(true); }, HEARTBEAT_MS);
    return () => {
      clearInterval(timer);
      sub.remove();
      if (lastActive) void heartbeat(uid, false).catch(() => undefined);
    };
  }, [uid, ready, sharing]);

  async function setEnabled(enabled: boolean) {
    if (!uid || !ready) return;
    const task = queue.current.then(() => publish(uid, AppState.currentState === "active", enabled));
    queue.current = task.catch(() => undefined);
    await task;
  }

  return <Context.Provider value={{ enabled: sharing, ready, setEnabled }}>{children}</Context.Provider>;
}

export const usePresenceSettings = () => useContext(Context);

/** These snapshots are never stored by the application. Cached or pending
 * Firestore results are not rendered; the live projection retracts status. */
export function useContactPresence(phones: string[], active: boolean): Record<string, ContactPresence> {
  const uid = useSession().user?.uid;
  const net = useNetInfo();
  const connected = net.isConnected !== false && net.isInternetReachable !== false;
  const phoneKey = phones.join(",");
  // A new scope identity, even when refocusing the same account/list,
  // prevents rendering statuses from an earlier subscription.
  const scope = useMemo(() => ({ uid, phoneKey, active, connected }), [uid, phoneKey, active, connected]);
  const [contacts, setContacts] = useState<{ scope: typeof scope; items: Record<string, ContactPresence> }>();
  useEffect(() => {
    if (!uid || !active || !connected || !phoneKey) return;
    let alive = true;
    let refreshing = false;
    let revision = 0;
    const subscriptions = new Map<string, { uid: string; unsubscribe: () => void }>();
    const drop = (invalidate = true) => {
      if (invalidate) revision++;
      subscriptions.forEach(item => item.unsubscribe());
      subscriptions.clear();
      setContacts({ scope, items: {} });
    };
    const notify = (phone: string, value?: ContactPresence) => {
      if (!alive) return;
      setContacts(prev => {
        const items = prev?.scope === scope ? { ...prev.items } : {};
        if (value) items[phone] = value;
        else delete items[phone];
        return { scope, items };
      });
    };
    const check = async () => {
      if (AppState.currentState !== "active" || refreshing || auth.currentUser?.uid !== uid) return;
      refreshing = true;
      const request = ++revision;
      try {
        const numbers = phoneKey.split(",").slice(0, 250);
        const found = [];
        for (let i = 0; i < numbers.length; i += 50) {
          const batch = await api<{ contacts: { uid: string; phone: string }[] }>("resolvePresenceContacts", {
            phones: numbers.slice(i, i + 50),
          });
          found.push(...batch.contacts);
          if (!alive || request !== revision || AppState.currentState !== "active") return;
        }
        const eligible = new Map(found.map(item => [item.phone, item.uid]));
        for (const [phone, item] of subscriptions) {
          if (eligible.get(phone) !== item.uid) {
            item.unsubscribe();
            subscriptions.delete(phone);
            notify(phone);
          }
        }
        for (const [phone, subject] of eligible) {
          if (subscriptions.has(phone)) continue;
          const entry = { uid: subject, unsubscribe: () => {} };
          subscriptions.set(phone, entry);
          entry.unsubscribe = onSnapshot(doc(database, "users", subject, "presenceView", "status"), { includeMetadataChanges: true },
            snap => {
              if (!alive || subscriptions.get(phone) !== entry ||
                  AppState.currentState !== "active" || auth.currentUser?.uid !== uid) return;
              const item = snap.data();
              if (snap.metadata.fromCache || snap.metadata.hasPendingWrites ||
                  item?.visible !== true || item.phone !== phone ||
                  typeof item.lastSeenAtMs !== "number" || typeof item.onlineUntilMs !== "number") notify(phone);
              else notify(phone, { onlineUntilMs: item.onlineUntilMs > Date.now() ? item.onlineUntilMs : 0, lastSeenAtMs: item.lastSeenAtMs });
            },
            () => {
              if (subscriptions.get(phone) !== entry) return;
              subscriptions.delete(phone);
              notify(phone);
            },
          );
        }
      } catch {
        if (alive && request === revision) drop(false);
      } finally {
        refreshing = false;
        if (alive && request !== revision && AppState.currentState === "active") void check();
      }
    };
    const sub = AppState.addEventListener("change", state => {
      if (state !== "active") drop();
      else void check();
    });
    const timer = setInterval(() => { void check(); }, 45_000);
    void check();
    return () => {
      alive = false;
      sub.remove();
      clearInterval(timer);
      subscriptions.forEach(item => item.unsubscribe());
    };
  }, [active, connected, uid, phoneKey, scope]);
  return active && connected && contacts?.scope === scope ? contacts.items : {};
}
