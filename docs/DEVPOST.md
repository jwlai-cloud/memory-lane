# Memory Lane — Devpost submission

**Tagline:** Hold up an old family photo. Memory Lane asks about it, listens, and keeps the story, in the storyteller's own words and voice.

**Try it:** https://memory-lane-bhai.web.app (Chrome, desktop or phone)
**Code:** https://github.com/jwlai-cloud/memory-lane (Apache-2.0)
**Demo video:** https://youtu.be/76fkf2fy0-Y (3 min)

---

## Inspiration

Every family has a box of old photos. Too often, only one person still knows who is in them, where they were taken, and why that day mattered. When that person is gone, the photos become strangers.

Most of us mean to sit down with a grandparent and ask. We rarely do, and when we do, nobody writes it down. We wanted something a grandparent could use on their own, with no typing and no forms: hold up a photo and just talk.

## What it does

Memory Lane turns one old photo and a few minutes of conversation into a family story, kept in the storyteller's own words and own voice. The private parts run on the device first; the cloud is the fallback, and the app always shows which one ran.

1. **Family asks.** A relative opens an invite link and asks a question ("What was the wedding dress like?").
2. **First look, on the device.** Hold up a photo. Gemini Nano reads it in Chrome: the era, the setting, handwriting on the print, and three gentle opening questions. No Nano? The same step falls back to Gemini in the cloud. A badge shows "On this device" or "Cloud" and how long it took.
3. **Just talk.** A Gemini Live voice interviewer looks at the photo and asks one question at a time. While the storyteller talks, it saves names, places and years with function calls, and fetches the family's questions with a tool call, asking them by name. The storyteller can answer by voice or type.
4. **The story.** Memory Lane writes a short first-person story in English from what was actually said. It tries Gemini Nano first, so the conversation can stay on the device, and falls back to a chain of cloud models.
5. **Their own voice.** The app keeps the three longest answers as short audio clips from the storyteller's microphone, so the family can hear the real voice, not a synthetic one.
6. **The family book.** Stories collect into a shared book: photo, story, quote and voice clips. Relatives read it from the invite link, send new questions for the next interview, and print it or save it as a PDF.

## How we built it

- **Web app:** TypeScript and Vite, installable as a PWA. No server code of our own.
- **Firebase AI Logic (web SDK)**, the core of the app:
  - **Hybrid inference** with `InferenceMode.PREFER_ON_DEVICE`: Gemini Nano through Chrome's Prompt API, with image input and a JSON `responseConstraint` on the device, and a `responseSchema` in the cloud. `inferenceSource` tells the UI where each call ran.
  - **Gemini Live API** (`gemini-3.1-flash-live-preview`) through `getLiveGenerativeModel`. The mic is streamed as 16 kHz PCM from an AudioWorklet, and native audio plays back at 24 kHz. Input and output transcription are on. The photo is sent once at the start of the session.
  - **Function calling inside the live session:** `save_detail` (person, place, year, event, object, feeling) and `get_family_questions`.
  - **Story writing:** Gemini Nano first, then a cloud chain of free models if Nano isn't available, stalls, or fails a trust check.
  - **Read aloud:** Gemini TTS first. When its free daily quota runs out, Gemini Live reads the story word for word in the same voice, and the device's own voice is the last resort. A notice says which one is reading.
- **Firebase:**
  - **Firestore** for books, stories with small thumbnails, family questions and voice clips, with fixed-shape security rules.
  - **Anonymous Auth.**
  - **App Check** on every AI Logic call.
  - **Remote Config** for every model name and the interviewer's voice.
  - **Performance Monitoring:** custom traces `first_look` and `write_story`, each tagged `ran: on_device` or `in_cloud`, so the console compares Gemini Nano with the cloud on real devices.
  - **Hosting.**
- **Cost:** $0. The project runs on the free Spark plan with no billing account, so it can't create a bill.

Architecture and sequence diagrams, plus the code behind each step, are in [docs/TUTORIAL.md](https://github.com/jwlai-cloud/memory-lane/blob/main/docs/TUTORIAL.md).

## Where the hybrid code lives

Hybrid inference is the heart of the app, so here is exactly where it happens. Every step tries Gemini Nano on the device first and falls back to the cloud in three layers.

API docs: [Hybrid on-device inference](https://firebase.google.com/docs/ai-logic/hybrid-on-device-inference) · [JS reference: `InferenceMode`, `getGenerativeModel`](https://firebase.google.com/docs/reference/js/ai) · [`OnDeviceParams`](https://firebase.google.com/docs/reference/js/ai.ondeviceparams) · [Live API](https://firebase.google.com/docs/ai-logic/live-api) · [Function calling](https://firebase.google.com/docs/ai-logic/function-calling) · [App Check](https://firebase.google.com/docs/ai-logic/app-check)

**1. One model object, two backends** ([src/lib/notes.ts#L54-L69](https://github.com/jwlai-cloud/memory-lane/blob/main/src/lib/notes.ts#L54-L69), and the same pattern for the story in [src/lib/story.ts#L45-L60](https://github.com/jwlai-cloud/memory-lane/blob/main/src/lib/story.ts#L45-L60)):

```ts
getGenerativeModel(ai, {
  mode: InferenceMode.PREFER_ON_DEVICE,                 // Gemini Nano if Chrome has it, otherwise the cloud
  onDeviceParams: {
    createOptions: { expectedInputs: [{ type: "text", languages: ["en"] }, { type: "image" }] },
    promptOptions: { responseConstraint: ON_DEVICE_SCHEMA },   // Nano returns JSON
  },
  inCloudParams: {
    model: cloudModel,                                   // from Remote Config
    generationConfig: { responseMimeType: "application/json", responseSchema: CLOUD_SCHEMA },
  },
});
// res.response.inferenceSource is "on_device" or "in_cloud": the badge on screen comes from it.
```

**2. A timeout when Nano stalls** ([src/app/main.ts#L230-L234](https://github.com/jwlai-cloud/memory-lane/blob/main/src/app/main.ts#L230-L234) for the first look, [#L332-L336](https://github.com/jwlai-cloud/memory-lane/blob/main/src/app/main.ts#L332-L336) for the story):

```ts
const first = readPhoto(notesModel, photoB64);                       // PREFER_ON_DEVICE
let n = nano === "available" ? await Promise.race([first, sleep(25_000)]) : await first;
if (!n) n = await readPhoto(makeNotesModel(ai, cloudModel, false), photoB64);   // Nano stalled: ask the cloud
```

**3. A trust check on Nano's story** ([src/lib/story.ts, `trustworthy`](https://github.com/jwlai-cloud/memory-lane/blob/main/src/lib/story.ts), tested in [src/lib/story.test.ts](https://github.com/jwlai-cloud/memory-lane/blob/main/src/lib/story.test.ts)):

```ts
if (nano === "available") s = await Promise.race([writeStory(storyModel, prompt).catch(() => null), sleep(40_000)]);
if (s && !trustworthy(s, said)) s = null;   // invented quote or stray characters: let the cloud write it
if (!s) s = await writeInCloud(prompt);      // ONLY_IN_CLOUD, across a chain of models
```

**4. Read aloud has its own fallback chain** ([src/lib/speech.ts#L18-L36](https://github.com/jwlai-cloud/memory-lane/blob/main/src/lib/speech.ts#L18-L36), Gemini Live as a narrator in [#L54](https://github.com/jwlai-cloud/memory-lane/blob/main/src/lib/speech.ts#L54)):

```ts
try { const pcm = await ttsAudio(ai, ttsModel, text); onReader("tts"); return await playAll([pcm]); } catch {}  // Gemini TTS
try { onReader("live"); return await liveRead(ai, liveModel, text); } catch {}  // Gemini Live reads it word for word
onReader("device"); return speakWithBrowser(text);                                 // the device's own voice
```

The free tier allows only 10 Gemini TTS requests a day. When they run out, Gemini Live reads the story in the same voice, told by a system instruction not to change a word, and the app shows a notice: "Gemini TTS has reached today's free limit, so Gemini Live is reading instead." The demo video shows this happening on the live site.

**5. Every handoff is measured.** Firebase Performance Monitoring times the first look and the story as custom traces, each tagged with where it ran (`traced()` in [src/lib/firebase.ts](https://github.com/jwlai-cloud/memory-lane/blob/main/src/lib/firebase.ts)), so the console compares Gemini Nano with the cloud on real devices.

The voice interview is cloud-only by design: Nano on the web is single-turn and has no audio or tools, so the live conversation runs on the Gemini Live API.

## Challenges we ran into

- **Voice clips cut off the start of each sentence.** Live transcripts arrive up to about 7 seconds after the words are spoken, so clips cut by transcript timing missed the beginning. We now keep a timestamped log of the mic audio and find the actual speech in it. The clips went from 4.4 s to the full 6–7 s answers.
- **Gemini Nano can stall on a cold start.** The first on-device call sometimes hung with no error. Every Nano call now races a timeout and falls back to the cloud, and the UI says where the result came from.
- **Small models make things up.** In testing, Nano's story invented a quote the storyteller never said and slipped in stray characters. A trust check now rejects a story whose quote wasn't actually spoken, or which uses characters the storyteller never used, and hands it to the cloud. Cantonese words the storyteller really said are kept.
- **The interviewer guessed.** Early versions assumed who was in the photo and invented family details. The prompt now keeps it on the photo, asks instead of guessing, saves only facts that were said, and quotes family questions word for word with the right name.
- **The wrong language in transcripts.** Without a language hint, English speech was sometimes transcribed as Chinese or Vietnamese. Setting the Live API `languageCode` to English fixed it, and the story writer trusts the facts the interviewer saved over the raw transcript.
- **Free-plan limits.** Cloud Storage needs a paid plan, so thumbnails and 8 kHz WAV clips are stored as data URLs in Firestore, under the 1 MB document limit and enforced by the security rules. Gemini TTS allows only 10 requests a day on the free tier, so Read aloud falls back to Gemini Live reading the story word for word, then to the device's own voice, and tells the listener which one is reading.

## Accomplishments that we're proud of

- **On-device by default, honest about it.** In our recorded demo, the photo's first look ran on Gemini Nano in 35.3 s on a laptop. The same step in the cloud took 5.2 s. The app shows both paths truthfully instead of hiding the trade-off.
- **A real conversation, not a form.** In the demo, the interviewer asked the granddaughter's question by name, saved 12 facts while Grandma talked, and wrote a story where every fact came from the conversation.
- **Every fallback is visible and was tested on the live site.** When Gemini TTS hit its daily limit, the notice appeared within about a second and Gemini Live started reading 3.3 s after the tap. When Nano is slow or its draft fails the check, the badge says why the cloud took over, for example "Cloud · 4.5 s · Gemini Nano was too slow".
- **The real voice is kept.** Each story keeps up to three clips of the storyteller's own voice.
- **$0 to run,** and no Gemini API key in the app: every call goes through Firebase AI Logic with App Check.

## What we learned

- Free quotas shape the design. Gemini TTS allows 10 requests a day, so a second Firebase AI Logic model, Gemini Live, became the backup narrator. It costs nothing extra and keeps the same voice.

- Hybrid AI is a product decision as much as a technical one. On-device is private and free, but slower to start and less reliable. The fallback, the timeouts and a visible "where it ran" badge matter as much as the model.
- A small on-device model needs guardrails that a big model rarely does. A cheap check against the source transcript caught the errors that mattered.
- Live voice is the right interface for older people. Nobody has to learn an app; they just talk about a photo they already love.

## What's next

- A private offline mode for the interview: Chrome's speech recognition, Gemini Nano for the next question, and the device's own voice. Today Firebase AI Logic's on-device inference is single-turn text only, and the Gemini Live API isn't supported on-device, so the live voice interview runs in the cloud.

- An Android app using Firebase AI Logic's hybrid inference on Android, so a grandparent can use a phone they already have.
- Longer voice recordings once we move to Cloud Storage, so a whole interview can be kept.
- More languages: interviews in the storyteller's own language, with the app and the story translated to match.
- A printed hardcover family book.

## New or existing app?

New. Memory Lane was built from scratch during the submission period (November 2026), and the whole history is in the GitHub repo. It has no public users yet; the hosted demo is for judging.

## Built with

Firebase AI Logic, Gemini Nano, Chrome Prompt API, Gemini Live API, Gemini API, Gemini TTS, Firebase App Check, Cloud Firestore, Firebase Authentication, Firebase Remote Config, Firebase Performance Monitoring, Firebase Hosting, TypeScript, Vite, Web Audio API, AudioWorklet, PWA

## Testing instructions for judges

1. Open https://memory-lane-bhai.web.app in Chrome and tap the wedding photo, or take a photo of a real one.
2. Optional: to see the first look and the story run on your device, use Chrome 139+ on desktop with Gemini Nano enabled (`chrome://flags`, "Prompt API for Gemini Nano"). On phones and other browsers, the same steps run in the cloud.
3. Tap **Start talking** and allow the microphone. No mic? Type your answers; Memory Lane still talks.
4. Tap **Finish & write the story**, then **Save to family book**, then **Invite family** to see the relatives' view.

All sample photos are AI-generated and show fictional people. In the demo video, Grandma Rose is voiced by a Gemini voice for the demo. The hosted app uses a judging-only App Check debug token, which we'll revoke after judging.
