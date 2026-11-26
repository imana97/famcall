import { createHash, createPrivateKey, randomUUID, sign } from "node:crypto";
import { connect, type IncomingHttpHeaders } from "node:http2";
import { FieldValue, getFirestore, type DocumentReference, type DocumentSnapshot } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import { defineSecret } from "firebase-functions/params";
import type { CallRecord } from "@famcall/core";
import {
  isFreshMissedCall,
  MISSED_NOTIFICATION_TTL_MS,
  missedAndroidPush,
  missedApplePush,
} from "./missedNotification";

const apnsKey = defineSecret("APNS_PRIVATE_KEY");
const apnsKeyId = defineSecret("APNS_KEY_ID");
const apnsTeam = defineSecret("APNS_TEAM_ID");
export const pushSecrets = [apnsKey, apnsKeyId, apnsTeam];

export async function invalidateRejectedDevice(device: DocumentSnapshot) {
  await device.ref.firestore.runTransaction(async (transaction) => {
    const current = await transaction.get(device.ref);
    if (current.updateTime && device.updateTime?.isEqual(current.updateTime)) {
      // Keep the sequence until normal expiry so a late upload cannot resurrect it.
      transaction.update(device.ref, { token: FieldValue.delete(), invalidated: true });
    }
  });
}

export function incomingEvent(call: CallRecord) {
  return {
    eventId: call.id,
    serverCallId: call.id,
    hasVideo: false,
    supportsHolding: false,
    supportsDTMF: false,
    startedAt: new Date(call.createdAtMs).toISOString(),
    caller: {
      id: call.callerId,
      displayName: call.callerPhone,
      phoneNumber: call.callerPhone,
    },
  };
}

let jwtCache: { value: string; until: number } | undefined;
function apnsJwt() {
  if (jwtCache && Date.now() < jwtCache.until) return jwtCache.value;
  const b64 = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  const content =
    b64({ alg: "ES256", kid: apnsKeyId.value() }) +
    "." +
    b64({ iss: apnsTeam.value(), iat: Math.floor(Date.now() / 1000) });
  const signature = sign("sha256", Buffer.from(content), {
    key: createPrivateKey(apnsKey.value()),
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  jwtCache = {
    value: content + "." + signature,
    until: Date.now() + 40 * 60_000,
  };
  return jwtCache.value;
}

async function sendApns(device: DocumentSnapshot, call: CallRecord, kind: "voip" | "alert" = "voip") {
  const data = device.data()!;
  const host =
    data.apnsEnvironment === "sandbox"
      ? "api.sandbox.push.apple.com"
      : "api.push.apple.com";
  const client = connect("https://" + host);
  try {
    const result = await new Promise<{ status: number; reason?: string }>(
      (resolve, reject) => {
        client.once("error", reject);
        const req = client.request({
          ":method": "POST",
          ":path": "/3/device/" + data.token,
          authorization: "bearer " + apnsJwt(),
          "apns-push-type": kind,
          "apns-topic": "com.silvergridtech.famcall" + (kind === "voip" ? ".voip" : ""),
          "apns-priority": "10",
          "apns-expiration": kind === "voip" ? "0" : String(Math.floor(((call.endedAtMs ?? 0) + MISSED_NOTIFICATION_TTL_MS) / 1000)),
          ...(kind === "voip" ? { "apns-id": call.id } : { "apns-collapse-id": call.id }),
        });
        let headers: IncomingHttpHeaders = {};
        let body = "";
        req.on("response", (h) => {
          headers = h;
        });
        req.on("data", (chunk: Buffer) => {
          body += chunk.toString();
        });
        req.once("error", reject);
        req.setTimeout(10_000, () =>
          req.destroy(new Error("APNs request timed out")),
        );
        req.on("end", () => {
          let reason: string | undefined;
          try {
            reason = JSON.parse(body).reason;
          } catch {
            /* Empty success body. */
          }
          resolve({ status: Number(headers[":status"]), reason });
        });
        req.end(JSON.stringify(kind === "voip" ? { incomingCall: incomingEvent(call) } : missedApplePush(call)));
      },
    );
    if (result.status === 200) return;
    if (
      result.status === 410 ||
      result.reason === "BadDeviceToken" ||
      result.reason === "DeviceTokenNotForTopic"
    ) {
      await invalidateRejectedDevice(device);
      return;
    }
    // Never put push tokens or provider response bodies in logs.
    throw new Error("APNs delivery failed with status " + result.status);
  } finally {
    client.close();
  }
}

async function devicesFor(uid: string) {
  const devices = await getFirestore()
    .collection("users/" + uid + "/devices")
    .get();
  return devices.docs.filter(
    (d) => !d.data().invalidated && typeof d.data().token === "string" &&
      Number(d.data().expiresAt?.toMillis()) > Date.now(),
  );
}

async function sendFcm(
  devices: DocumentSnapshot[],
  data: Record<string, string>,
  ttl: number,
) {
  // Deduplicate installations and keep each provider request within its limit.
  for (let offset = 0; offset < devices.length; offset += 500) {
    const batch = devices.slice(offset, offset + 500);
    const result = await getMessaging().sendEachForMulticast({
      tokens: batch.map((d) => d.data()!.token as string),
      data,
      android: { priority: "high", ttl },
    });
    let retry = false;
    await Promise.all(
      result.responses.map(async (response, i) => {
        if (response.success) return;
        if (
          [
            "messaging/registration-token-not-registered",
            "messaging/invalid-registration-token",
          ].includes(response.error?.code ?? "")
        )
          await invalidateRejectedDevice(batch[i]);
        else retry = true;
      }),
    );
    if (retry) throw new Error("FCM delivery requires retry");
  }
}

export async function deliverIncoming(call: CallRecord) {
  if (process.env.FUNCTIONS_EMULATOR === "true") return;
  const devices = await devicesFor(call.calleeId);
  await Promise.all([
    sendFcm(
      devices.filter((d) => d.data().type === "FCM"),
      {
        messageType: "incomingCall",
        incomingCall: JSON.stringify(incomingEvent(call)),
      },
      Math.max(0, call.ringExpiresAtMs - Date.now()),
    ),
    ...devices
      .filter((d) => d.data().type === "APNS_VOIP")
      .map((d) => sendApns(d, call)),
  ]);
}

export async function deliverEnded(call: CallRecord) {
  if (process.env.FUNCTIONS_EMULATOR === "true") return;
  const devices = (await Promise.all(call.participants.map(devicesFor))).flat();
  // Android can end a native ring without starting JS. iOS observes Firestore after
  // PushKit launches the app; cancellation is never sent as a new VoIP call push.
  await sendFcm(
    devices.filter((d) => d.data().type === "FCM"),
    {
      messageType: "callEnded",
      callEnded: JSON.stringify({
        eventId: randomUUID(),
        serverCallId: call.id,
        reason: call.status === "missed" ? "unanswered" : "remoteEnded",
      }),
    },
    45_000,
  );
}


type DeliveryLease = { id: string; until: number; sent?: true };
type MissedDeliveryData = CallRecord & { missedPush?: Record<string, DeliveryLease> };
const MISS_PUSH_LEASE_MS = 90_000;

export async function deliverMissed(ref: DocumentReference) {
  if (process.env.FUNCTIONS_EMULATOR === "true") return;
  const call = (await ref.get()).data() as CallRecord | undefined;
  if (!isFreshMissedCall(call, Date.now())) return;
  const db = ref.firestore;
  // Share the existing 60-day TTL policy for the devices collection without
  // mixing ordinary alert tokens with ringing/VoIP tokens.
  const list = await db.collection("users/" + call.calleeId + "/devices").get();
  const uniqueTokens = new Set<string>();
  const eligible = list.docs.filter(device => {
    const { token, invalidated, expiresAt, type } = device.data();
    if (invalidated || typeof token !== "string" || !["FCM_ALERT", "APNS_ALERT"].includes(type) ||
        Number(expiresAt?.toMillis()) <= Date.now() || !expiresAt || uniqueTokens.has(token)) return false;
    uniqueTokens.add(token);
    return true;
  });

  // A Firestore event can be redelivered, including after partial provider
  // failure. Persist successful attempts per destination. Provider collapse/tag
  // additionally coalesces a replay after an ambiguous network result.
  for (const device of eligible) {
    const data = device.data();
    const key = createHash("sha256").update(device.id).digest("hex");
    const lease = { id: randomUUID(), until: Date.now() + MISS_PUSH_LEASE_MS };
    const field = "missedPush." + key;
    const claimed = await db.runTransaction(async transaction => {
      const [latest, registration, deleting, blocked] = await transaction.getAll(
        ref, device.ref, db.doc("accountDeletions/" + call.calleeId),
        db.doc("users/" + call.calleeId + "/blocked/" + call.callerPhone),
      );
      const current = latest.data() as MissedDeliveryData | undefined;
      if (!isFreshMissedCall(current, Date.now()) || deleting.exists || blocked.exists ||
          !registration.updateTime?.isEqual(device.updateTime!)) return false;
      const existing = current.missedPush?.[key];
      if (existing?.sent) return false;
      if (existing && existing.until > Date.now()) throw new Error("Missed-call alert delivery lease is active.");
      transaction.update(ref, field, lease);
      return true;
    });
    if (!claimed) continue;
    try {
      if (data.type === "FCM_ALERT")
        await sendFcm([device], missedAndroidPush(call), Math.max(0, (call.endedAtMs ?? 0) + MISSED_NOTIFICATION_TTL_MS - Date.now()));
      else await sendApns(device, call, "alert");
      await db.runTransaction(async transaction => {
        const current = (await transaction.get(ref)).data() as MissedDeliveryData | undefined;
        if (current?.missedPush?.[key]?.id === lease.id)
          transaction.update(ref, field, { ...lease, sent: true });
      });
    } catch (error) {
      await db.runTransaction(async transaction => {
        const current = (await transaction.get(ref)).data() as MissedDeliveryData | undefined;
        if (current?.missedPush?.[key]?.id === lease.id) transaction.update(ref, field, FieldValue.delete());
      });
      throw error;
    }
  }
}
