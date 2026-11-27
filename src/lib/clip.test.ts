import { expect, it } from "vitest";
import { cutClip } from "./interview";

it("cuts a time range of the mic log into an 8 kHz WAV", () => {
  // 5 s of 100 ms chunks (1600 samples each at 16 kHz), timestamped 0..4900 ms
  // 10 s of 100 ms chunks: silence, then speech from 3.0 s to 5.9 s, then silence
  const log = Array.from({ length: 100 }, (_, i) => ({ t: i * 100, pcm: new Int16Array(1600).fill(i >= 30 && i < 60 ? 3000 : 0) }));
  const clip = cutClip(log, 4000, 5000, "hello")!; // transcript bounds are late and short
  expect(clip.seconds).toBe(4); // whole 3 s of speech + 0.2 s lead-in + 0.4 s tail, rounded
  const wav = Uint8Array.from(atob(clip.audio.split(",")[1]), (c) => c.charCodeAt(0));
  expect(String.fromCharCode(...wav.slice(0, 4))).toBe("RIFF");
  expect(new DataView(wav.buffer).getUint32(24, true)).toBe(8000);
  expect(wav.length).toBe(44 + 35 * 800 * 2); // 35 chunks: 2 lead-in + 30 speech + 3 tail (window ends at 6.5 s)
});

it("skips clips under a second", () => {
  expect(cutClip([{ t: 0, pcm: new Int16Array(1600).fill(3000) }], 0, 100, "x")).toBeNull();
  expect(cutClip(Array.from({ length: 30 }, (_, i) => ({ t: i * 100, pcm: new Int16Array(1600) })), 0, 3000, "silent")).toBeNull();
});
