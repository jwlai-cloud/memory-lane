# Memory Lane — Devpost submission

**Tagline:** Hold up an old family photo. Memory Lane asks about it, listens, and keeps the story, in the storyteller's own words and voice.

**Try it:** https://memory-lane-bhai.web.app (Chrome, desktop or phone)
**Code:** https://github.com/jwlai-cloud/memory-lane (Apache-2.0)
**Demo video:** https://youtu.be/40Xnra7z7Bs (3 min)

---

## Inspiration

Every family has that box of old photos. You pick one up and realise you don't know who half the people are, or why everyone looks so happy. Usually there's one person left who does know, and we keep meaning to sit down and ask them. We rarely get round to it, and when we do, nobody writes it down.

So we wanted something a grandparent could use without typing or filling in forms. You hold up a photo and just talk, the way you would with a grandchild.

## What it does

You give Memory Lane one old photo and a few minutes of conversation, and you get back a family story told in the storyteller's own words, with a few clips of their real voice. Wherever it can, the AI runs on your own device, and it always tells you when it had to use the cloud instead.

1. **Family asks.** A relative opens an invite link and sends a question, such as "What was the wedding dress like?"
2. **First look, on the device.** Gemini Nano reads the photo in Chrome: the era, the setting, any handwriting, and three opening questions. A badge shows "On this device" or "Cloud" and how long it took.
3. **Just talk.** A Gemini Live voice interviewer looks at the photo and asks one question at a time. It saves names, places and years with function calls, and asks the family's questions by name.
4. **The story.** Memory Lane writes a short first-person story from what was actually said, with Gemini Nano first and the cloud as the fallback.
5. **Their own voice.** The app keeps three short clips of the storyteller's real voice.
6. **The family book.** Stories collect into a shared book that relatives can read, add questions to, and print.

## How we built it

It's a plain TypeScript and Vite web app with no server code of our own, running on Firebase's free plan, so it costs nothing to run.

- **Firebase AI Logic** does all the AI work:
  - **Hybrid inference** with `PREFER_ON_DEVICE`: Gemini Nano through Chrome's Prompt API with image input, and Gemini in the cloud as the fallback. `inferenceSource` tells the UI where each call ran.
  - **Gemini Live API** for the voice interview, with function calling (`save_detail`, `get_family_questions`) and live transcription.
  - **Gemini TTS** reads the story aloud. When its free daily limit runs out, Gemini Live reads it word for word in the same voice, and the device's voice is the last resort. A notice says which one is reading.
- **Firebase:** Firestore with owner-only security rules, Anonymous Auth, App Check, Remote Config for model names, Performance Monitoring traces tagged `on_device` or `in_cloud`, and Hosting.

Diagrams and a code walkthrough are in [docs/TUTORIAL.md](https://github.com/jwlai-cloud/memory-lane/blob/main/docs/TUTORIAL.md).

## Where the hybrid code lives

One model object has two backends ([src/lib/notes.ts](https://github.com/jwlai-cloud/memory-lane/blob/main/src/lib/notes.ts), and the same pattern in [src/lib/story.ts](https://github.com/jwlai-cloud/memory-lane/blob/main/src/lib/story.ts)):

```ts
getGenerativeModel(ai, {
  mode: InferenceMode.PREFER_ON_DEVICE,                 // Gemini Nano if Chrome has it, otherwise the cloud
  onDeviceParams: {
    createOptions: { expectedInputs: [{ type: "text", languages: ["en"] }, { type: "image" }] },
    promptOptions: { responseConstraint: ON_DEVICE_SCHEMA },   // Nano returns JSON
  },
  inCloudParams: { model: cloudModel, generationConfig: { responseMimeType: "application/json", responseSchema: CLOUD_SCHEMA } },
});
// res.response.inferenceSource is "on_device" or "in_cloud": the badge on screen comes from it.
```

When Nano stalls, fails, or writes something untrustworthy, the cloud takes over ([src/app/main.ts](https://github.com/jwlai-cloud/memory-lane/blob/main/src/app/main.ts)):

```ts
const r = await Promise.race([readPhoto(notesModel, photoB64).catch(() => null), sleep(25_000)]);
return r ?? (await readPhoto(makeNotesModel(ai, cloudModel, false, true), photoB64));   // ONLY_IN_CLOUD

if (s && !trustworthy(s, said)) s = null;   // Nano's story invented a quote: let the cloud write it
```

The voice interview is cloud-only by design: Nano on the web is single-turn and has no audio or tools.

## Challenges we ran into

- **The voice clips kept missing the first few words.** Live transcripts can arrive up to 7 seconds after someone speaks, so cutting clips by transcript timing chopped off the start. We ended up keeping a timestamped log of the mic audio and finding the actual speech in it.
- **Gemini Nano is sometimes slow, or just stalls.** On our laptop the first look could take over half a minute. Now every Nano call has a time limit, the screen shows a progress bar while you wait, and if the cloud takes over, the app says why.
- **Small models make things up.** In testing, Nano once gave Grandma a quote she never said. We added a simple check: if the quote isn't in what she actually said, the cloud rewrites the story.
- **The interviewer liked to guess.** Early on it would decide who was in the photo and invent names. Now it asks instead of guessing, and only names family members the way they named themselves.
- **Free-plan limits.** Cloud Storage needs a paid plan, so thumbnails and short voice clips live in Firestore as small data URLs, with size limits in the security rules.

## Accomplishments that we're proud of

- **It's honest about where things run.** In our recording, Nano took 19.3 s for the first look, and the badge on screen says so. When Nano stalls past 25 s, the cloud answers in about 5 s. We show the real wait rather than pretend on-device is free.
- **It feels like a conversation, not a form.** In the demo, the interviewer asked the granddaughter's question by name, picked up names, places and years as Grandma talked, and every fact in the story came from what she said.
- **The fallbacks really work.** We tested each one on the live site, including Gemini Live stepping in when TTS ran out of free requests for the day.
- **Family stories stay in the family.** A book only opens from its invite link, only the person who made it can change it, and there's no Gemini API key in the app.

## What we learned

- Hybrid AI is as much a product choice as a technical one. The time limits, the fallbacks and the little "where it ran" badge ended up mattering as much as the model.
- Small on-device models need guardrails, but they don't have to be fancy. One cheap check against the transcript caught the mistakes that mattered.
- Voice really is the right way in for older people. Nobody has to learn an app. They just talk about a photo they already love.

## What's next

- An offline interview using Chrome's speech recognition and Gemini Nano, once on-device inference supports multi-turn chat.
- An Android app with Firebase AI Logic's hybrid inference.
- More languages, with the app and the story translated to match.
- A printed hardcover family book.

## New or existing app?

New. We built it from scratch in November 2026, and the full history is in the GitHub repo.

## Built with

Firebase AI Logic, Gemini Nano, Chrome Prompt API, Gemini Live API, Gemini TTS, Firebase App Check, Cloud Firestore, Firebase Authentication, Firebase Remote Config, Firebase Performance Monitoring, Firebase Hosting, TypeScript, Vite, Web Audio API

## Testing instructions for judges

1. Open https://memory-lane-bhai.web.app in Chrome and tap the wedding photo, or choose your own (download it first if it's in OneDrive or iCloud).
2. To see Gemini Nano run on your device, use desktop Chrome 139+ with "Prompt API for Gemini Nano" enabled in `chrome://flags`. Elsewhere, the same steps run in the cloud.
3. Optionally type a question and your name, then tap **Start talking** and allow the microphone. No mic? Type your answers.
4. Tap **Finish & write the story**, then **Save to family book**, then **Invite family** to see the relatives' view.

Sample photos are AI-generated and show fictional people. In the demo video, Grandma Rose is voiced by a Gemini voice. The hosted app uses a judging-only App Check debug token, which we'll revoke after judging.
