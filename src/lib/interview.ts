import { getLiveGenerativeModel, ResponseModality, type AI, type FunctionCall, type LiveSession } from "firebase/ai";
import type { PhotoNotes } from "./notes";

export type DetailType = "person" | "place" | "year" | "event" | "object" | "feeling";
export interface Detail {
  type: DetailType;
  value: string;
  note?: string;
}
export interface Line {
  who: "narrator" | "interviewer";
  text: string;
}

const SYSTEM = `You are Memory Lane, a warm, patient interviewer helping an older person tell the story behind an old photo they are holding. Their family will keep the story.
Speak slowly and warmly, in short sentences. Ask ONE open question at a time, then listen. Build on what they just said.
Start by mentioning one small detail you notice in the photo and asking who is in it.
Stay anchored to the photo: talk only about what is visible in it and what the narrator tells you. Never assume who people are (for example "your grandma") until the narrator says so.
If you didn't catch what they said, kindly ask them to say it again. Never guess.
Call save_detail only for facts the narrator actually said: a name, a place, a year, an event, an object or a feeling. Never save your own guesses.
Early in the conversation, call get_family_questions. Only ask the ones that fit this photo. Ask each one as written, and say who asked exactly as given (for example "Sophie, your granddaughter, wants to know..."). Never invent family questions or who asked them.
Never correct their memories. If they become sad, be gentle and offer to talk about something happier.
After about six questions, briefly sum up what you heard, thank them, and say their family will love this story.
Never say tool names, tool results or anything in brackets out loud.`;

const TOOLS = [
  {
    functionDeclarations: [
      {
        name: "save_detail",
        description: "Save a fact the narrator mentioned, so it goes into the family story.",
        parameters: {
          type: "object",
          properties: {
            type: { type: "string", enum: ["person", "place", "year", "event", "object", "feeling"] },
            value: { type: "string", description: "The name, place, year, event, object or feeling, in a few words" },
            note: { type: "string", description: "Optional short context, e.g. 'her sister'" },
          },
          required: ["type", "value"],
        },
      },
      { name: "get_family_questions", description: "Get questions family members asked to have answered about this photo." },
    ],
  },
];

export interface InterviewDeps {
  ai: AI;
  model: string;
  voice: string;
  /** BCP-47 code and display name of the storyteller's language. */
  language: { code: string; name: string };
  photoB64: string;
  notes: PhotoNotes | null;
  narrator: string;
  familyQuestions: () => { text: string; from: string }[];
  onLine: (line: Line, final: boolean) => void;
  onDetail: (d: Detail) => void;
  onTool: (name: string) => void;
  onState: (s: "connecting" | "listening" | "speaking" | "ended" | "error", msg?: string) => void;
  onNoMic?: (reason: string) => void;
}

export interface Interview {
  stop: () => Promise<void>;
  say: (text: string) => Promise<void>;
  transcript: () => Line[];
}

// Converts mic audio to 16 kHz 16-bit PCM in ~100 ms chunks (the Live API's input format).
const WORKLET = `
class Pcm16 extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Int16Array(1600); this.n = 0; }
  process(inputs) {
    const ch = inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const s = Math.max(-1, Math.min(1, ch[i]));
      this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice(0)); this.n = 0; }
    }
    return true;
  }
}
registerProcessor("pcm16", Pcm16);`;

const b64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/**
 * Live voice interview (Gemini Live API through Firebase AI Logic): mic in,
 * spoken questions out, live transcript both ways, and tool calls that save
 * the facts it hears. The photo is shared once at the start (no video stream).
 */
export async function startInterview(d: InterviewDeps): Promise<Interview> {
  d.onState("connecting");
  const live = getLiveGenerativeModel(d.ai, {
    model: d.model,
    systemInstruction: `${SYSTEM}\nThe narrator speaks ${d.language.name}. Speak only in ${d.language.name}.`,
    tools: TOOLS as never,
    generationConfig: {
      responseModalities: [ResponseModality.AUDIO],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: d.voice } }, languageCode: d.language.code },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    },
  });
  const session: LiveSession = await live.connect();

  // Speaker: 24 kHz PCM from the model, scheduled back to back; cleared when interrupted.
  const out = new AudioContext({ sampleRate: 24000 });
  let playAt = 0;
  const playing = new Set<AudioBufferSourceNode>();
  const kept: Int16Array[] = ((window as unknown as { __agentAudio?: Int16Array[] }).__agentAudio ??= []);
  const play = (data: string) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const pcm = new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
    kept.push(pcm);
    const buf = out.createBuffer(1, pcm.length, 24000);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
    const src = out.createBufferSource();
    src.buffer = buf;
    src.connect(out.destination);
    playAt = Math.max(playAt, out.currentTime);
    src.start(playAt);
    playAt += buf.duration;
    playing.add(src);
    src.onended = () => {
      playing.delete(src);
      if (!playing.size) d.onState("listening");
    };
    d.onState("speaking");
  };
  const silence = () => {
    for (const s of playing) s.stop();
    playing.clear();
    playAt = 0;
  };

  // Microphone (optional: without it the narrator can type, and the interviewer still speaks).
  let open = true;
  let mic: MediaStream | null = null;
  let inCtx: AudioContext | null = null;
  let node: AudioWorkletNode | null = null;
  try {
    mic = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    inCtx = new AudioContext({ sampleRate: 16000 });
    await inCtx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" })));
    node = new AudioWorkletNode(inCtx, "pcm16");
    inCtx.createMediaStreamSource(mic).connect(node);
    node.port.onmessage = (e: MessageEvent<Int16Array>) => {
      if (open) void session.sendAudioRealtime({ mimeType: "audio/pcm;rate=16000", data: b64(new Uint8Array(e.data.buffer)) }).catch(() => {});
    };
  } catch (e) {
    console.warn("No microphone, typing only", e);
    d.onNoMic?.(String((e as Error).message ?? e));
  }

  // Transcript.
  const lines: Line[] = [];
  let cur: Line | null = null;
  const push = (who: Line["who"], text: string) => {
    if (!cur || cur.who !== who) {
      if (cur) d.onLine(cur, true);
      cur = { who, text: "" };
      lines.push(cur);
    }
    // Occasionally a tool response leaks into the spoken transcript; strip it.
    cur.text = (cur.text + text).replace(/\s*response:\s*\w+\s*\{[^}]*\}?/g, " ");
    d.onLine(cur, false);
  };

  void (async () => {
    try {
      for await (const msg of session.receive()) {
        if (!open) break;
        const m = msg as {
          type: string;
          functionCalls?: FunctionCall[];
          modelTurn?: { parts?: { inlineData?: { data: string; mimeType: string } }[] };
          inputTranscription?: { text?: string };
          outputTranscription?: { text?: string };
          interrupted?: boolean;
          turnComplete?: boolean;
        };
        if (m.type === "toolCall") {
          const responses = [];
          for (const call of m.functionCalls ?? []) {
            d.onTool(call.name);
            let response: object = { ok: true };
            if (call.name === "save_detail") {
              const a = (call.args ?? {}) as Record<string, string>;
              d.onDetail({ type: (a.type as DetailType) ?? "event", value: String(a.value ?? ""), note: a.note });
            } else if (call.name === "get_family_questions") {
              const qs = d.familyQuestions();
              response = qs.length
                ? { questions: qs, note: "Ask only the ones that fit this photo, as written, naming who asked exactly as given." }
                : { questions: [], note: "No family questions yet." };
            }
            responses.push({ id: call.id, name: call.name, response });
          }
          await session.sendFunctionResponses(responses);
          continue;
        }
        if (m.interrupted) silence();
        if (m.inputTranscription?.text) push("narrator", m.inputTranscription.text);
        if (m.outputTranscription?.text) push("interviewer", m.outputTranscription.text);
        for (const p of m.modelTurn?.parts ?? []) if (p.inlineData?.mimeType.startsWith("audio/")) play(p.inlineData.data);
        if (m.turnComplete && cur) {
          d.onLine(cur, true);
          cur = null;
        }
      }
    } catch (e) {
      if (open) d.onState("error", String((e as Error).message ?? e));
    }
  })();

  // Share the photo and what we already know, then let the interviewer open.
  const n = d.notes;
  const intro = [
    `The narrator${d.narrator ? `, ${d.narrator},` : ""} is holding this old photo.`,
    n ? `Notes from a first look: ${n.era}; ${n.setting}; ${n.people}. Details: ${n.details.join(", ")}.${n.handwriting ? ` Written on it: "${n.handwriting}".` : ""}` : "",
    "Please greet them warmly and begin.",
  ].join(" ");
  await session.send([intro, { type: "inlineData", inlineData: { data: d.photoB64, mimeType: "image/jpeg" } }], true);
  d.onState("listening");

  return {
    transcript: () => lines.filter((l) => l.text.trim()),
    say: (text) => session.sendTextRealtime(text),
    stop: async () => {
      open = false;
      if (node) node.port.onmessage = null;
      mic?.getTracks().forEach((t) => t.stop());
      silence();
      await session.close().catch(() => {});
      await inCtx?.close().catch(() => {});
      await out.close().catch(() => {});
      d.onState("ended");
    },
  };
}
