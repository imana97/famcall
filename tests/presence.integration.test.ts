import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { deleteApp, initializeApp } from "firebase/app";
import { connectFirestoreEmulator, doc, getFirestore, onSnapshot } from "firebase/firestore";

const enabled = process.env.FAMCALL_FUNCTIONS_TEST === "1";
const project = "demo-famcall";
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "127.0.0.1:9099";
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080";
const functionsHost = process.env.FAMCALL_FUNCTIONS_EMULATOR_HOST ?? "127.0.0.1:5001";
if (enabled && ![authHost, firestoreHost, functionsHost].every(host => /^127\.0\.0\.1:\d+$/.test(host))) {
  throw new Error("Presence integration tests require local emulators.");
}
async function identity(phone: string) {
  const host = "http://" + authHost + "/identitytoolkit.googleapis.com/v1/accounts:";
  const post = async (name: string, payload: Record<string, unknown>) => {
    const response = await fetch(host + name + "?key=emulator", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    if (!response.ok) throw new Error("Auth emulator failed: " + response.status);
    return response.json();
  };
  const { sessionInfo } = await post("sendVerificationCode", { phoneNumber: phone });
  const codes = await (await fetch("http://" + authHost + "/emulator/v1/projects/" + project + "/verificationCodes")).json();
  const code = codes.verificationCodes.find((item: { sessionInfo: string }) => item.sessionInfo === sessionInfo)?.code;
  const result = await post("signInWithPhoneNumber", { sessionInfo, code });
  return { uid: result.localId as string, phone, token: result.idToken as string };
}
type Identity = Awaited<ReturnType<typeof identity>>;
async function call(user: Identity | null, name: string, data: unknown = {}) {
  const response = await fetch("http://" + functionsHost + "/" + project + "/us-east1/" + name, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(user ? { Authorization: "Bearer " + user.token } : {}) },
    body: JSON.stringify({ data }),
  });
  return { http: response.status, ...await response.json() };
}
async function read(viewer: Identity | null, path: string) {
  const response = await fetch("http://" + firestoreHost + "/v1/projects/" + project + "/databases/(default)/documents/" + path, {
    headers: viewer ? { Authorization: "Bearer " + viewer.token } : {},
  });
  return { http: response.status, ...await response.json() };
}
function activity(user: Identity, deviceId: string, sequence: number, active: boolean, enabled?: boolean) {
  return call(user, "updatePresence", { userId: user.uid, deviceId, sequence, active, enabled });
}

describe.skipIf(!enabled)("presence phone accounts and rules", () => {
  it("requires mutual saved contacts, hides on opt-out, and exposes only fresh activity on opt-in", async () => {
    const [a, b, c] = await Promise.all([
      identity("+15085550177"), identity("+15085550178"), identity("+15085550179"),
    ]);
    for (const user of [a, b, c]) expect((await call(user, "registerProfile")).http).toBe(200);
    const statusPath = "users/" + b.uid + "/presenceView/status";
    const secretPath = "users/" + b.uid + "/presence/state";
    const listPath = "users/" + b.uid + "/presenceView";
    const device1 = randomUUID(), device2 = randomUUID();
    expect((await activity(b, device1, 1, true)).result).toEqual({ enabled: true });
    expect((await read(b, statusPath)).http).toBe(200);
    expect((await read(b, secretPath)).http).toBe(403);
    expect((await read(a, statusPath)).http).toBe(403);
    expect((await read(null, statusPath)).http).toBe(403);
    expect((await call(null, "resolvePresenceContacts", { phones: [b.phone] })).http).toBe(401);
    expect((await call(a, "updatePresence", { userId: b.uid, deviceId: device1, sequence: 2, active: false })).http).toBe(403);

    expect((await call(a, "saveContact", { phone: b.phone, name: "B" })).http).toBe(200);
    expect((await call(a, "resolvePresenceContacts", { phones: [b.phone] })).result).toEqual({ contacts: [] });
    expect((await read(a, statusPath)).http).toBe(403);
    expect((await call(b, "saveContact", { phone: a.phone, name: "A" })).http).toBe(200);
    expect((await call(a, "resolvePresenceContacts", { phones: [b.phone, c.phone] })).result)
      .toEqual({ contacts: [{ uid: b.uid, phone: b.phone }] });
    expect((await read(a, listPath)).http).toBe(403);
    expect((await read(c, statusPath)).http).toBe(403);
    const online = await read(a, statusPath);
    expect(online.fields.visible.booleanValue).toBe(true);
    expect(Number(online.fields.onlineUntilMs.integerValue)).toBeGreaterThan(Date.now());

    expect((await activity(b, device2, 1, true)).http).toBe(200);
    expect((await activity(b, device1, 2, false)).http).toBe(200);
    expect(Number((await read(a, statusPath)).fields.onlineUntilMs.integerValue)).toBeGreaterThan(Date.now());
    expect((await activity(b, device2, 2, false)).http).toBe(200);
    const lastSeen = await read(a, statusPath);
    expect(Number(lastSeen.fields.onlineUntilMs.integerValue)).toBe(0);
    expect(lastSeen.fields.lastSeenAtMs).toBeDefined();

    // Keep a viewer subscribed throughout both privacy changes. REST reads
    // alone would not prove the existing viewer sees a server retraction.
    const viewer = initializeApp({ projectId: project }, "presence-viewer");
    const firestore = getFirestore(viewer);
    connectFirestoreEmulator(firestore, "127.0.0.1", Number(firestoreHost.split(":")[1]), { mockUserToken: a.token });
    let observed: Record<string, unknown> | undefined;
    const unsubscribe = onSnapshot(doc(firestore, statusPath), { includeMetadataChanges: true }, snapshot => {
      if (!snapshot.metadata.fromCache) observed = snapshot.data();
    });
    try {
      await vi.waitFor(() => expect(observed?.visible).toBe(true), 5000);
      expect((await activity(b, device2, 3, true, false)).result).toEqual({ enabled: false });
      await vi.waitFor(() => {
        expect(observed?.visible).toBe(false);
        expect(observed?.lastSeenAtMs).toBeUndefined();
        expect(observed?.onlineUntilMs).toBeUndefined();
      }, 5000);
      const hidden = await read(a, statusPath);
      expect(hidden.fields.visible.booleanValue).toBe(false);
      expect(hidden.fields.lastSeenAtMs).toBeUndefined();
      expect(hidden.fields.enabled).toBeUndefined();
      expect((await read(a, "users/" + b.uid + "/presencePrefs/visibility")).http).toBe(403);
      expect((await read(b, "users/" + b.uid + "/presencePrefs/visibility")).fields.enabled.booleanValue).toBe(false);
      expect(hidden.fields.onlineUntilMs).toBeUndefined();
      expect((await activity(b, device1, 3, true)).result).toEqual({ enabled: false });
      expect((await activity(b, device2, 4, true, true)).result).toEqual({ enabled: true });
      await vi.waitFor(() => expect(observed?.lastSeenAtMs).toBeDefined(), 5000);
      expect((await read(a, statusPath)).fields.lastSeenAtMs).toBeDefined();
    } finally {
      unsubscribe();
      await deleteApp(viewer);
    }

    expect((await call(b, "setBlocked", { phone: a.phone, blocked: true })).http).toBe(200);
    expect((await read(a, statusPath)).http).toBe(403);
    expect((await call(a, "resolvePresenceContacts", { phones: [b.phone] })).result).toEqual({ contacts: [] });
  }, 60_000);
});
