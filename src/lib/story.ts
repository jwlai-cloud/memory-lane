import { getGenerativeModel, InferenceMode, Schema, type AI, type GenerativeModel } from "firebase/ai";
import type { Detail, Line } from "./interview";
import type { PhotoNotes } from "./notes";
import { withRetry } from "./retry";

export interface Story {
  title: string;
  story: string;
  quote: string;
  people: string[];
  place: string;
  year: string;
  source: "on_device" | "in_cloud";
  ms: number;
}

const ON_DEVICE_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    story: { type: "string" },
    quote: { type: "string" },
    people: { type: "array", items: { type: "string" }, maxItems: 6 },
    place: { type: "string" },
    year: { type: "string" },
  },
  required: ["title", "story", "quote", "people", "place", "year"],
};

const CLOUD_SCHEMA = Schema.object({
  properties: {
    title: Schema.string(),
    story: Schema.string(),
    quote: Schema.string(),
    people: Schema.array({ items: Schema.string() }),
    place: Schema.string(),
    year: Schema.string(),
  },
});

/**
 * Story writer. Hybrid: Gemini Nano writes it on-device when available, so the
 * conversation stays private; the cloud model writes it otherwise.
 */
export function makeStoryModel(ai: AI, cloudModel: string, onDeviceOnly: boolean, cloudOnly = false): GenerativeModel {
  return getGenerativeModel(ai, {
    mode: onDeviceOnly ? InferenceMode.ONLY_ON_DEVICE : cloudOnly ? InferenceMode.ONLY_IN_CLOUD : InferenceMode.PREFER_ON_DEVICE,
    onDeviceParams: {
      createOptions: {
        expectedInputs: [{ type: "text", languages: ["en"] }],
        expectedOutputs: [{ type: "text", languages: ["en"] }],
      },
      promptOptions: { responseConstraint: ON_DEVICE_SCHEMA },
    },
    inCloudParams: {
      model: cloudModel,
      generationConfig: { responseMimeType: "application/json", responseSchema: CLOUD_SCHEMA, temperature: 0.6 },
    },
  });
}

export function storyPrompt(lines: Line[], details: Detail[], notes: PhotoNotes | null, narrator: string): string {
  // ponytail: transcript capped at 12k chars to stay inside Gemini Nano's context window.
  const said = lines
    .map((l) => `${l.who === "narrator" ? narrator || "Narrator" : "Interviewer"}: ${l.text.trim()}`)
    .join("\n")
    .slice(-12000);
  return `Write a short family story from this conversation about an old photo.
Write it in English, in the first person, as ${narrator || "the narrator"}, using their own words and phrases wherever possible. Warm, simple, 120 to 200 words.
The conversation is speech-to-text and may mis-hear some words. Where the saved facts below spell a name, place or year differently, trust the saved facts. Skip words that make no sense rather than guessing.
Only include what they actually said. Don't invent names, places, dates, sayings or quotes.
Plain text only: no markdown, no asterisks, no emoji.
Every sentence must add something new: never repeat a fact or a phrase. Short paragraphs. End with one warm closing line.
title: a short title, like a chapter in a family book.
quote: one memorable sentence they said, word for word.
people, place, year: what they mentioned ("" if unknown).
${notes ? `Photo: ${notes.era}, ${notes.setting}, ${notes.people}.` : ""}
Facts saved during the conversation: ${details.map((x) => `${x.type}: ${x.value}${x.note ? ` (${x.note})` : ""}`).join("; ") || "none"}

Conversation:
"""
${said}
"""
Reply as JSON.`;
}

export async function writeStory(model: GenerativeModel, prompt: string): Promise<Story> {
  const t0 = performance.now();
  // ponytail: 25 s cap per attempt, 2 attempts; an overloaded free model can otherwise hang for minutes.
  const res = await withRetry(() => model.generateContent(prompt, { timeout: 25_000 }), 2);
  const o = JSON.parse(res.response.text().match(/\{[\s\S]*\}/)?.[0] ?? "{}");
  if (!o.story) throw new Error("The story came back empty. Please try again.");
  return {
    title: String(o.title ?? "A memory"),
    story: String(o.story),
    quote: String(o.quote ?? "").trim().replace(/^["\u201c\u201d']+|["\u201c\u201d']+$/g, ""),
    people: Array.isArray(o.people) ? o.people.map(String).slice(0, 6) : [],
    place: String(o.place ?? ""),
    year: String(o.year ?? ""),
    source: res.response.inferenceSource === "on_device" ? "on_device" : "in_cloud",
    ms: Math.round(performance.now() - t0),
  };
}

/** Small on-device models sometimes invent quotes or slip in stray characters. Returns false when the story can't be trusted. */
export function trustworthy(s: Story, lines: Line[]): boolean {
  const heard = lines.filter((l) => l.who === "narrator").map((l) => l.text).join(" ");
  const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const text = `${s.title} ${s.story} ${s.quote}`;
  // Any non-Latin character must be one the storyteller actually used.
  for (const ch of text) if (ch.codePointAt(0)! > 0x2ff && !/[\u2010-\u206f]/.test(ch) && !heard.includes(ch)) return false;
  if (/[*_#]/.test(text)) return false;
  return !s.quote || norm(heard).includes(norm(s.quote));
}
