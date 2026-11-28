# Memory Lane

**Try it: https://memory-lane-bhai.web.app** (Chrome on desktop or phone; on-device Gemini Nano needs Chrome 139+ on desktop, and phones use the cloud)

**Demo video: https://youtu.be/dQdThLk99Q4** (3 min)

Every old family photo has a story, and too often the only person who knows it is a grandparent. Memory Lane helps families keep those stories before they're lost.

1. **Hold up an old photo.** Gemini Nano takes a first look **on your device**: the era, the setting, handwriting on the print, and three gentle questions to start with. Private family photos don't need to be uploaded.
2. **Just talk.** A warm **Gemini Live** voice interviewer looks at the photo and asks one question at a time, building on each answer. As it listens, it saves names, places and years, and asks the questions your family sent.
3. **Get the story.** Memory Lane writes a short story in the storyteller's own words, on-device when possible. Tap **Read aloud** to hear it.
4. **Share it with family.** Relatives open an invite link, read the family book, and ask questions ("Nana, what was your wedding dress like?"). The next interview asks them.

Built for [#BuildHybridAI 2026](https://firebasehybridaihackathon.devpost.com/) with Firebase AI Logic. Platform: Web (Chrome), installable like an app.

## How it uses Firebase AI Logic

| Step | Where it runs | API |
|---|---|---|
| First look at the photo (image in, JSON out) | **On-device**, Gemini Nano; cloud fallback | `InferenceMode.PREFER_ON_DEVICE`, `responseConstraint` / `responseSchema` |
| Voice interview | Cloud: **Gemini Live API**, native audio both ways, live transcripts | `getLiveGenerativeModel`, `sendAudioRealtime`, `inputAudioTranscription`, `outputAudioTranscription` |
| Interviewer's tools | Function calling inside the live conversation | `save_detail`, `get_family_questions` |
| Writing the story | **On-device** when Nano is available (the conversation stays local); a chain of free cloud models otherwise | `PREFER_ON_DEVICE`, then `ONLY_IN_CLOUD` |
| Read aloud | Cloud: Gemini TTS; Gemini Live reads it word for word when the free TTS quota runs out; the device's own voice as a last resort | `responseModalities: [AUDIO]`, `getLiveGenerativeModel` |

The app always shows where each step ran: **On this device** or **Cloud**.

Also used: **Firestore** (family books, stories with small thumbnails, family questions; fixed-shape security rules), **Anonymous Auth**, **Remote Config** (every model name and the interviewer's voice), **App Check**, **Performance Monitoring** (custom traces for the first look and the story, tagged with where they ran), **Firebase Hosting**.

## How it works
See [docs/TUTORIAL.md](docs/TUTORIAL.md) for the architecture diagrams, the code behind each step, and how this compares with ADK and LangGraph.

![Topology](docs/diagrams/topology.png)

## Try it as a judge
1. Open https://memory-lane-bhai.web.app and tap a sample photo, or take a photo of a real one.
2. Optional: enable Gemini Nano in `chrome://flags` ("Gemma 4 for Built-in AI" or "Prompt API for Gemini Nano"). The first look then runs on your device.
3. Tap **Start talking** and allow the microphone. No mic? Type your answers instead; Memory Lane still talks.
4. **Finish & write the story**, then **Save to family book**, then **Invite family** to see the relatives' view.

All sample photos are AI-generated and show fictional people. The hosted demo uses a judging-only App Check debug token, which we'll revoke after judging.

## Run it yourself
Requirements: Node 20+, Chrome 139+, a Firebase project on the free Spark plan with AI Logic, Firestore and Anonymous Auth enabled.

```bash
npm install
cp .env.example .env.local   # web app config + an App Check debug token
npm run dev                  # http://localhost:5177
```
Register the debug token with `npx firebase appcheck:debugtokens:create --app <appId>`. Deploy with `npx firebase deploy --only hosting,firestore:rules`.

## License
[Apache-2.0](LICENSE)
