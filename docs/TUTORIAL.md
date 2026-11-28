# How Memory Lane works (and how we built it)

A learning guide to the app: the architecture, each piece of Firebase AI Logic it uses, the problems we hit, and how this approach compares with agent frameworks like ADK and LangGraph.

- **Live app:** https://memory-lane-bhai.web.app
- **Code:** https://github.com/jwlai-cloud/memory-lane
- **Interactive diagrams** (zoom, search, light/dark): download [topology.html](diagrams/topology.html) or [interview.html](diagrams/interview.html) and open locally

---

## 1. What it does, in one minute

1. **Hold up an old photo.** Gemini Nano, running inside Chrome, takes a first look: the era, the setting, any handwriting, and three gentle questions.
2. **Just talk.** A Gemini Live voice interviewer asks one question at a time, in any of nine languages, and saves the names, places and years it hears.
3. **Get the story.** The conversation becomes a short first-person story, written on-device when possible, plus short clips of the storyteller's own voice.
4. **Share it.** The family opens an invite link, reads and listens to the book, and asks new questions for the next interview.

---

## 2. Architecture

![Topology](diagrams/topology.png)

Two zones:

| Zone | What runs there | Why |
|---|---|---|
| **The storyteller's device** | The web app and **Gemini Nano** | Private family photos and the conversation can stay local. Free, works offline, no network delay. |
| **Google Cloud / Firebase** | Firebase AI Logic → Gemini Live, Gemini models, Gemini TTS; Firestore | Things only the cloud can do: real-time voice, a bigger model when Nano is missing, speech output, and shared storage for the family. |

There is **no server of our own**. The app talks to Firebase directly. That's the main point of Firebase AI Logic.

### Where each step runs

The private, single-shot steps run on the device when Gemini Nano is there. The live conversation can't: Firebase AI Logic's on-device inference is single-turn text generation only, and the Gemini Live API isn't supported on the device ([hybrid inference docs](https://firebase.google.com/docs/ai-logic/hybrid-on-device-inference)).

| Step | Where | Why |
|---|---|---|
| First look at the photo | **On this device**, then cloud | One image in, JSON out: what on-device inference supports. The family photo isn't uploaded. |
| Writing the story | **On this device**, then cloud | One prompt in, text out. The conversation can stay local. |
| Voice interview | **Cloud** | Live audio both ways, many turns and tool calls: none of these run on the device. |
| Read aloud | **Cloud**, device voice last | Nano produces no audio. Gemini TTS, then Gemini Live, then the device's own voice. |

On-device Gemini Nano needs Chrome 139 or later on desktop. On phones, the same steps run in the cloud.

### The full journey

![One photo, one story](diagrams/interview.png)

---

## 3. Each piece, with the code

Start here: [Firebase AI Logic, get started on the web](https://firebase.google.com/docs/ai-logic/get-started) and the [JavaScript API reference](https://firebase.google.com/docs/reference/js/ai).

### 3.1 Hybrid inference: on-device first, cloud fallback
**Files:** [`src/lib/notes.ts`](../src/lib/notes.ts) (first look) and [`src/lib/story.ts`](../src/lib/story.ts) (story).
**API docs:** [Hybrid on-device inference (guide)](https://firebase.google.com/docs/ai-logic/hybrid-on-device-inference) · [`InferenceMode`, `getGenerativeModel` (JS reference)](https://firebase.google.com/docs/reference/js/ai) · [`HybridParams`](https://firebase.google.com/docs/reference/js/ai.hybridparams) · [`OnDeviceParams`](https://firebase.google.com/docs/reference/js/ai.ondeviceparams) · [Structured output](https://firebase.google.com/docs/ai-logic/generate-structured-output) · [Chrome Prompt API (Gemini Nano)](https://developer.chrome.com/docs/ai/prompt-api)

```ts
getGenerativeModel(ai, {
  mode: InferenceMode.PREFER_ON_DEVICE,          // Nano if available, otherwise cloud
  onDeviceParams: {
    createOptions: { expectedInputs: [{ type: "text" }, { type: "image" }] },
    promptOptions: { responseConstraint: JSON_SCHEMA },   // Nano returns JSON
  },
  inCloudParams: {
    model: "gemini-3.5-flash-lite",
    generationConfig: { responseMimeType: "application/json", responseSchema: SCHEMA },
  },
});
// result.response.inferenceSource tells you which one answered: "on_device" or "in_cloud"
```

- **The four modes:** `PREFER_ON_DEVICE`, `ONLY_ON_DEVICE`, `PREFER_IN_CLOUD`, `ONLY_IN_CLOUD`. You create one model object per mode.
- **The badge** ("● On this device · 10.8 s" or "● Cloud") comes from `inferenceSource`, so the user always knows where their data went.
- **Gotcha we hit:** Chrome's on-device model can stall silently on a cold start, with no error. The app gives Nano 25 s, then asks the cloud and says so on screen.
- **Three layers of fallback:** `PREFER_ON_DEVICE` picks the backend; a timeout catches a stalled Nano (25 s for the first look, 40 s for the story, in [`src/app/main.ts`](../src/app/main.ts)); and a trust check catches a bad Nano story.
- **The trust check** (`trustworthy` in [`src/lib/story.ts`](../src/lib/story.ts), tests in [`src/lib/story.test.ts`](../src/lib/story.test.ts)): in testing, Nano's story once invented a quote ("'oh là là!' she'd say") and slipped in stray Chinese characters. A story is now rejected, and written in the cloud instead, if its quote wasn't actually said, if it uses characters the storyteller never used, or if it contains markdown. Words the storyteller really said in Cantonese are kept.
- **Nano's limits on the web:** single-turn only, text plus JPEG/PNG in, text or JSON out, about 9k tokens, no tools, no audio. That's why voice has to be cloud.

### 3.2 The live voice interview (Gemini Live API)
**API docs:** [Live API (guide)](https://firebase.google.com/docs/ai-logic/live-api) · [Live API configuration: voice, language, transcription](https://firebase.google.com/docs/ai-logic/live-api/configuration) · [Live API capabilities](https://firebase.google.com/docs/ai-logic/live-api/capabilities) · [`LiveSession` (JS reference)](https://firebase.google.com/docs/reference/js/ai.livesession) · [Function calling](https://firebase.google.com/docs/ai-logic/function-calling)
**File:** [`src/lib/interview.ts`](../src/lib/interview.ts)

```ts
const live = getLiveGenerativeModel(ai, {
  model: "gemini-3.1-flash-live-preview",
  systemInstruction: SYSTEM,                 // warm interviewer rules
  tools: [{ functionDeclarations: [save_detail, get_family_questions] }],
  generationConfig: {
    responseModalities: [ResponseModality.AUDIO],
    speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Sulafat" } }, languageCode: "en-US" },
    inputAudioTranscription: {}, outputAudioTranscription: {},   // live captions both ways
  },
});
const session = await live.connect();       // a WebSocket straight from the browser to Gemini
await session.send([intro, photoAsImagePart], true);   // the photo, once
```

- **Audio in:** an `AudioWorklet` turns the microphone into 16 kHz, 16-bit PCM in 100 ms chunks, sent with `session.sendAudioRealtime()`.
- **Audio out:** the model streams 24 kHz PCM. We schedule the chunks back to back with the Web Audio API, and stop them instantly if the speaker interrupts.
- **Why not the SDK's `startAudioConversation()` helper?** It's simpler, but it hides the transcripts, and we need those to write the story. So we built our own small audio pipeline.
- **Why send the photo once instead of streaming video?** Video sessions are limited to about 2 minutes; audio-only sessions allow about 15.
- **Tools inside the conversation.** When the storyteller mentions a name or place, the model calls `save_detail`, and a chip appears on screen. Early on it calls `get_family_questions` to fetch what relatives asked. Gemini Live does the turn-taking, interruptions and tool calls; no agent framework is needed.
- **Languages.** `speechConfig.languageCode` fixes speech recognition to the storyteller's language. Without it, English was sometimes transcribed as Chinese or Vietnamese. The story is always written in English for the family.

### 3.3 Her own voice: cutting clips from the mic
**Function:** `cutClip()` in [`src/lib/interview.ts`](../src/lib/interview.ts), tested in [`src/lib/clip.test.ts`](../src/lib/clip.test.ts).

- Every 100 ms mic chunk is also kept locally, with a timestamp.
- **The gotcha:** transcripts arrive up to about 7 s *after* the words are spoken, and turn detection sometimes splits a sentence at a pause. So "cut from the transcript's start to its end" lost the first half of each answer.
- **The fix:** find the real stretches of speech by loudness (sound separated by less than 1.2 s of quiet), and keep the stretch that overlaps the transcript's answer the most.
- Each clip is saved as a small 8 kHz WAV (about 16 KB per second) in Firestore. Cloud Storage would need the paid plan.

### 3.4 The family book (Firestore, Auth, rules)
**Files:** [`src/lib/book.ts`](../src/lib/book.ts), [`firestore.rules`](../firestore.rules).

```
books/{bookId}                         name
books/{bookId}/stories/{id}            title, story, quote, people, place, year, thumb, details
books/{bookId}/stories/{id}/clips/0..2 text, audio (WAV data URL), seconds
books/{bookId}/questions/{id}          text, from
```

- The book ID is a long random string, shared only through the invite link.
- **Anonymous Auth** signs every visitor in silently. The rules only allow signed-in users, and only **fixed-shape, size-limited** writes: for example, at most three clips per story, each under 700 KB and genuinely a WAV.
- **Print / Save as PDF** is plain CSS (`@media print`), one story per page.

### 3.5 Security: why there's no API key to leak
**API docs:** [App Check for Firebase AI Logic](https://firebase.google.com/docs/ai-logic/app-check)
- The `apiKey` in the Firebase config is a **public project identifier**, not a secret.
- **App Check** proves each request comes from our real app. The demo uses App Check's *debug provider* (allowed by the hackathon), behind a custom provider so no third-party script loads.
- **For production:** switch to reCAPTCHA v3 or Enterprise attestation, so no debug token sits in the page, then turn on App Check enforcement.

### 3.6 Remote Config and Read aloud
**API docs:** [Change the model name remotely with Remote Config](https://firebase.google.com/docs/ai-logic/change-model-name-remotely) · [Generate speech (Gemini TTS)](https://firebase.google.com/docs/ai-logic/generate-speech)
- **Performance Monitoring** (`traced()` in [`src/lib/firebase.ts`](../src/lib/firebase.ts)) records page load and network timings automatically, plus custom traces `first_look` and `write_story`, each tagged `ran: on_device` or `in_cloud`. That gives real-world numbers for how much slower or faster Nano is than the cloud. ([Docs](https://firebase.google.com/docs/perf-mon/get-started-web))
- **Remote Config** ([`src/lib/config.ts`](../src/lib/config.ts)) holds every model name, the fallback chain and the interviewer's voice, so a model can be swapped without redeploying.
- **Read aloud** ([`src/lib/speech.ts`](../src/lib/speech.ts)) asks a Gemini TTS model for audio and plays the 24 kHz PCM it returns. The free tier allows only 10 TTS requests a day, so there are two fallbacks: Gemini Live reads the story word for word in the same Kore voice (a system instruction tells it not to change a word), and then the device's own voice (Web Speech API). The app tells the listener which one is reading.

---

## 4. Firebase AI Logic vs ADK vs LangGraph

| | **Firebase AI Logic** | **Google ADK** | **LangGraph** |
|---|---|---|---|
| What it is | Client SDKs for Web, Android, iOS, Flutter and Unity that call Gemini from the app | A framework for building agents on a server (Python, Java, TS) | A graph-based framework for stateful agents on a server, works with many model vendors |
| Where it runs | **In the app** | Your server (Cloud Run, Agent Engine…) | Your server |
| On-device AI | **Yes**: Gemini Nano (Chrome, Android) and Apple Foundation Models (iOS), behind the same API with automatic fallback | No | No |
| Real-time voice | Gemini Live straight from the device, no relay | You'd relay audio through your server | You'd build it yourself |
| Security | App Check, no secrets in the app | You manage keys, auth and scaling | Same |
| Best for | AI features inside one app: chat, vision, voice, simple tools | Multi-step or multi-agent workflows, long-running jobs, server-side data and secrets, evaluation | Complex branching agent graphs with persistent state, any model vendor |

**Why we used Firebase AI Logic:**
1. **The hackathon requires it.** All of the app's AI must go through Firebase AI Logic.
2. **Hybrid only exists here.** Nano with cloud fallback is a Firebase AI Logic feature.
3. **Our agent is simple enough.** Gemini Live already does turn-taking and tool calls, and our two tools run in the browser.
4. **No servers** to deploy, scale or secure, and it all fits the free tier.

**When we'd add ADK or LangGraph:** for a server-side job. For example, a nightly agent that gathers all of a family's stories, checks names and dates across them, and lays out a printed book. The app would keep using Firebase AI Logic; the backend agent would be extra.

---

## 5. How we built it

| Step | What we did | Tools |
|---|---|---|
| Idea | Brainstormed per track and audited against what Google already ships. That's why we dropped the scam checker: it overlapped Chrome's and Google Messages' own scam detection. | `hackathon-brainstorm` skill |
| Docs first | Read the installed SDK's type definitions (`ai-public.d.ts`) and the official Friendly Meals sample instead of guessing APIs | `firebase-ai-logic-basics` skill, GitHub API |
| Firebase setup, from the CLI | Created the project, web app and hosting site; enabled AI Logic; created App Check debug tokens (`firebase appcheck:debugtokens:create`); deployed rules | Firebase CLI |
| Testing without a microphone | Headless Chromium with a fake mic playing a recorded "grandma" WAV, so the real Live interviewer hears her and the test checks transcript, facts, story, clips and book | Playwright, [`scripts/test-voice.mjs`](../scripts/test-voice.mjs) |
| Diagrams | Typed JSON specs, validated and rendered to interactive HTML | `archify` skill |

### CLI and environment gotchas worth knowing
- **firebase-tools turns non-interactive when it detects a coding agent.** Pass `--interactive` to answer prompts such as `init ailogic`.
- **The Firestore emulator needs Java 21+.** Only the rules tests use it; the app doesn't.
- **A shell-wide `GOOGLE_APPLICATION_CREDENTIALS`** (for example a work service account) can silently override your personal Firebase login in scripts.
- **Firebase Hosting caches HTML for an hour by default.** We set `Cache-Control: no-cache` on HTML so judges always get the latest build.
- **macOS `say -v "<Personal Voice>"` silently falls back to the default voice** unless the calling app is allowed to use Personal Voice.

---

## 6. What it costs

- **Today: $0.** The project is on Firebase's free **Spark** plan with no billing account, so it can't be charged; at worst, free limits are reached and the app retries or falls back.
- **On-device steps are always free.** That's another argument for doing private, frequent work on Nano.
- **To estimate a paid deployment:** read `usageMetadata` (token counts) from each response, multiply by the official per-token prices, and add Firestore reads and writes. Audio is about 32 tokens per second each way; a photo is a few hundred tokens.

---

## 7. Lessons from the build

1. **Measure, don't assume.** Google Search grounding looked free but returned 429 on every free-tier model, and free models were sometimes overloaded. Fallback chains plus per-call time limits fixed both.
2. **Small models need clear rules.** Nano over-warned until the prompt described what *normal* looks like. The Live interviewer assumed relationships ("your grandma") until told to stick to the photo and what it hears.
3. **Real speech is messy.** Transcripts lag, turn detection splits sentences, and servers occasionally leak artifacts into transcripts. Each needed a specific fix.
4. **Test the real thing.** The fake-microphone test caught a start-up race, an empty-story bug and the clipped voice recordings, none of which unit tests would have found.

---

## 8. Primary sources

- Firebase AI Logic overview and models list: https://firebase.google.com/docs/ai-logic and https://firebase.google.com/docs/ai-logic/models
- Hybrid on-device inference (web): https://firebase.google.com/docs/ai-logic/hybrid/web/get-started
- Gemini Live API with Firebase AI Logic: https://firebase.google.com/docs/ai-logic/live-api
- App Check for Firebase AI Logic: https://firebase.google.com/docs/ai-logic/app-check
- Chrome Prompt API (Gemini Nano): https://developer.chrome.com/docs/ai/prompt-api
- Friendly Meals sample (Android): https://github.com/FirebaseExtended/FriendlyMeals-Android
- Agent Development Kit: https://google.github.io/adk-docs/
- LangGraph: https://langchain-ai.github.io/langgraph/
