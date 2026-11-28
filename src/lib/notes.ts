import { getGenerativeModel, InferenceMode, Schema, type AI, type GenerativeModel } from "firebase/ai";
import { withRetry } from "./retry";

/** First look at an old photo, before anyone talks. */
export interface PhotoNotes {
  era: string;
  setting: string;
  people: string;
  details: string[];
  handwriting: string;
  questions: string[];
  source: "on_device" | "in_cloud";
  ms: number;
}

const ON_DEVICE_SCHEMA = {
  type: "object",
  properties: {
    era: { type: "string" },
    setting: { type: "string" },
    people: { type: "string" },
    details: { type: "array", items: { type: "string" }, maxItems: 3 },
    handwriting: { type: "string" },
    questions: { type: "array", items: { type: "string" }, maxItems: 3 },
  },
  required: ["era", "setting", "people", "details", "handwriting", "questions"],
};

const CLOUD_SCHEMA = Schema.object({
  properties: {
    era: Schema.string(),
    setting: Schema.string(),
    people: Schema.string(),
    details: Schema.array({ items: Schema.string() }),
    handwriting: Schema.string(),
    questions: Schema.array({ items: Schema.string() }),
  },
});

const PROMPT = `This is an old family photograph that an older person is holding up to share their memories.
Describe it briefly and warmly, like a curious grandchild would:
era: your best guess of the decade or year, e.g. "about 1956".
setting: where it seems to be, in a few words.
people: who is in it and what they are doing, in one short sentence. Don't guess names.
details: up to 3 small details worth asking about (clothes, objects, the weather, a car, a dish).
handwriting: any written caption or date exactly as written, or "".
questions: 3 gentle, open questions to start a conversation, each under 14 words.
Reply as JSON.`;

/**
 * Hybrid: Gemini Nano reads the photo on-device first, so private family
 * photos don't leave the device; cloud fallback when Nano isn't available.
 */
export function makeNotesModel(ai: AI, cloudModel: string, onDeviceOnly: boolean, cloudOnly = false): GenerativeModel {
  return getGenerativeModel(ai, {
    mode: onDeviceOnly ? InferenceMode.ONLY_ON_DEVICE : cloudOnly ? InferenceMode.ONLY_IN_CLOUD : InferenceMode.PREFER_ON_DEVICE,
    onDeviceParams: {
      createOptions: {
        expectedInputs: [{ type: "text", languages: ["en"] }, { type: "image" }],
        expectedOutputs: [{ type: "text", languages: ["en"] }],
      },
      promptOptions: { responseConstraint: ON_DEVICE_SCHEMA },
    },
    inCloudParams: {
      model: cloudModel,
      generationConfig: { responseMimeType: "application/json", responseSchema: CLOUD_SCHEMA, temperature: 0.4 },
    },
  });
}

export async function readPhoto(model: GenerativeModel, jpegB64: string): Promise<PhotoNotes> {
  const t0 = performance.now();
  const res = await withRetry(() =>
    model.generateContent([PROMPT, { type: "inlineData", inlineData: { data: jpegB64, mimeType: "image/jpeg" } }]),
  );
  const o = JSON.parse(res.response.text().match(/\{[\s\S]*\}/)?.[0] ?? "{}");
  const list = (v: unknown, n: number) => (Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, n) : []);
  return {
    era: String(o.era ?? ""),
    setting: String(o.setting ?? ""),
    people: String(o.people ?? ""),
    details: list(o.details, 3),
    handwriting: String(o.handwriting ?? ""),
    questions: list(o.questions, 3),
    source: res.response.inferenceSource === "on_device" ? "on_device" : "in_cloud",
    ms: Math.round(performance.now() - t0),
  };
}
