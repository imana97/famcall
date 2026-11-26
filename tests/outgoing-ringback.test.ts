import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import config from "../apps/mobile/app.config";

describe("native outgoing ringback", () => {
  it("bundles the loop as the outgoing dialtone without changing the incoming ringtone", () => {
    const entry = config.plugins?.find(plugin =>
      Array.isArray(plugin) && plugin[0] === "expo-callkit-telecom",
    );
    expect(Array.isArray(entry)).toBe(true);
    const options = Array.isArray(entry) ? entry[1] : {};
    expect(options).toMatchObject({
      sounds: ["./assets/outgoing_ringback.wav"],
      defaultDialtone: "outgoing_ringback.wav",
    });
    expect(options).not.toHaveProperty("defaultRingtoneIos");
    expect(options).not.toHaveProperty("defaultRingtoneAndroid");

    // Verify that the committed native resource is an audible PCM loop with
    // two seconds of tone and four seconds of silence, not a placeholder.
    const wav = readFileSync(new URL("../apps/mobile/assets/outgoing_ringback.wav", import.meta.url));
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
    expect(wav.readUInt16LE(20)).toBe(1); // PCM
    expect(wav.readUInt16LE(22)).toBe(1); // mono
    const sampleRate = wav.readUInt32LE(24);
    expect(sampleRate).toBe(16_000);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.toString("ascii", 36, 40)).toBe("data");
    expect(wav.readUInt32LE(40)).toBe(sampleRate * 6 * 2);
    const split = 44 + sampleRate * 2 * 2;
    expect(wav.subarray(44, split).some(byte => byte !== 0)).toBe(true);
    expect(wav.subarray(split).every(byte => byte === 0)).toBe(true);
  });
});
