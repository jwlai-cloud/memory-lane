import { getGenerativeModel, getLiveGenerativeModel, ResponseModality, type AI, type LiveSession } from "firebase/ai";
import { withRetry } from "./retry";

let ctx: AudioContext | undefined;
let sources: AudioBufferSourceNode[] = [];
let live: LiveSession | undefined;
let stopped = false;

export type Reader = "tts" | "live" | "device";

/**
 * Reads text aloud. Three steps, all free:
 * 1. Gemini TTS (best voice; the free tier allows only a few requests a day),
 * 2. Gemini Live reading the text word for word (bigger free quota),
 * 3. the device's own voice (Web Speech API).
 * onReader says which one is reading, so the app can tell the listener.
 */
export async function speak(ai: AI, ttsModel: string, liveModel: string, text: string, onReader: (r: Reader) => void): Promise<void> {
  stopSpeaking();
  stopped = false;
  try {
    const pcm = await ttsAudio(ai, ttsModel, text);
    onReader("tts");
    return await playAll([pcm]);
  } catch {
    if (stopped) return;
  }
  try {
    onReader("live");
    return await liveRead(ai, liveModel, text);
  } catch {
    if (stopped) return;
  }
  onReader("device");
  return speakWithBrowser(text);
}

async function ttsAudio(ai: AI, model: string, text: string): Promise<Int16Array> {
  const tts = getGenerativeModel(ai, {
    model,
    generationConfig: {
      responseModalities: [ResponseModality.AUDIO],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } },
    },
  });
  // ponytail: one retry only; a daily-quota 429 won't clear by waiting, so move on to the next reader.
  // Send the text alone: a style prefix like "Say calmly: ..." gets read aloud as part of the audio.
  const res = await withRetry(() => tts.generateContent(text), 1);
  const part = res.response.inlineDataParts()?.[0]?.inlineData;
  if (!part) throw new Error("No audio returned");
  return toPcm(part.data);
}

/** Gemini Live as a narrator: reads the text word for word and streams the audio as it comes. */
async function liveRead(ai: AI, model: string, text: string): Promise<void> {
  const m = getLiveGenerativeModel(ai, {
    model,
    systemInstruction: "You are a narrator. Read the user's text aloud exactly, word for word, calmly and warmly, like a kind friend. Do not add, change or skip any words. Say nothing else.",
    generationConfig: {
      responseModalities: [ResponseModality.AUDIO],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } }, languageCode: "en-US" },
    },
  });
  live = await m.connect();
  await live.send(`Read this aloud: ${text}`, true);
  ctx ??= new AudioContext();
  let at = ctx.currentTime + 0.1;
  let last: Promise<void> = Promise.resolve();
  let got = false;
  for await (const msg of live.receive()) {
    const mm = msg as { modelTurn?: { parts?: { inlineData?: { data: string; mimeType: string } }[] }; turnComplete?: boolean };
    for (const p of mm.modelTurn?.parts ?? []) {
      if (!p.inlineData?.mimeType.startsWith("audio/") || stopped) continue;
      got = true;
      const src = source(toPcm(p.inlineData.data));
      at = Math.max(at, ctx.currentTime);
      src.start(at);
      at += src.buffer!.duration;
      last = new Promise((r) => (src.onended = () => r()));
    }
    if (mm.turnComplete || stopped) break;
  }
  await live?.close().catch(() => {});
  live = undefined;
  if (!got && !stopped) throw new Error("No audio from Live");
  await last;
}

function toPcm(b64: string): Int16Array {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
}

function source(pcm: Int16Array): AudioBufferSourceNode {
  ctx ??= new AudioContext();
  const buf = ctx.createBuffer(1, pcm.length, 24000);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
  const s = ctx.createBufferSource();
  s.buffer = buf;
  s.connect(ctx.destination);
  sources.push(s);
  return s;
}

function playAll(chunks: Int16Array[]): Promise<void> {
  return new Promise((resolve) => {
    const s = source(chunks[0]);
    s.onended = () => resolve();
    s.start();
  });
}

function speakWithBrowser(text: string): Promise<void> {
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "en-US";
    u.onend = u.onerror = () => resolve();
    speechSynthesis.speak(u);
  });
}

export function stopSpeaking() {
  stopped = true;
  speechSynthesis.cancel();
  for (const s of sources) {
    try {
      s.stop();
    } catch {
      /* already stopped */
    }
  }
  sources = [];
  void live?.close().catch(() => {});
  live = undefined;
}
