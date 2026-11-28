// Records the demo for real: the storyteller's answers play from the laptop speaker,
// the real microphone hears them, and Gemini Live answers through the speaker.
//   node scripts/capture-demo.mjs   ->  video/raw/page.webm (screen), video/raw/room.wav (mic), video/raw/events.json
import { chromium } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";

const URL = process.env.URL ?? "https://memory-lane-bhai.web.app/";
const OUT = "video/raw";
const A = "video/answers";
mkdirSync(OUT, { recursive: true });

const t0 = Date.now();
const events = [];
const mark = (what) => { events.push({ t: (Date.now() - t0) / 1000, what }); console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${what}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const play = (name) => { mark(`play ${name}`); execFileSync("afplay", [`${A}/${name}.wav`]); mark(`done ${name}`); };

// Room mic: everything that comes out of the speaker (Memory Lane, the storyteller, clips, Read aloud).
const room = spawn("ffmpeg", ["-y", "-v", "error", "-f", "avfoundation", "-i", ":MacBook Pro Microphone", "-ac", "1", "-ar", "48000", `${OUT}/room.wav`]);
mark("room mic start");

// Real Chrome with a copy of your Gemini Nano model (Playwright's own launch flags hide the model).
const PROFILE = process.env.NANO_PROFILE;
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  `--user-data-dir=${PROFILE}`, "--remote-debugging-port=9333", "--no-first-run", "--no-default-browser-check",
  "--autoplay-policy=no-user-gesture-required", "--window-size=1300,940", "about:blank",
], { stdio: "ignore" });
await sleep(4000);
const browser = await chromium.connectOverCDP("http://127.0.0.1:9333");
// Warm up Gemini Nano in an unrecorded tab so the filmed first look isn't a cold start.
{
  const warm = browser.contexts()[0].pages()[0];
  await warm.goto(URL);
  mark("nano warm-up: " + await warm.evaluate(async () => {
    if (typeof LanguageModel === "undefined") return "no Prompt API";
    const s = await LanguageModel.create({ expectedInputs: [{ type: "image" }] });
    await s.prompt("Say hi in two words.");
    return "ready";
  }).catch((e) => "failed " + e.message));
}
const ctx = await browser.newContext({
  permissions: ["microphone", "clipboard-read", "clipboard-write"],
  viewport: { width: 1280, height: 800 },
  recordVideo: { dir: OUT, size: { width: 1280, height: 800 } },
});
await ctx.addInitScript(() => {
  try { delete Navigator.prototype.share; } catch {} // no native share sheet
  // Clean copy of Memory Lane's voice: the app keeps each 24 kHz chunk in window.__agentAudio; note when each arrives.
  window.__agent = [];
  const kept = [];
  kept.push = (pcm) => { window.__agent.push({ t: Date.now(), pcm }); return Array.prototype.push.call(kept, pcm); };
  window.__agentAudio = kept;
  // When each transcript bubble first appears and what it finally says.
  window.__bubbles = [];
  addEventListener("DOMContentLoaded", () => {
    const seen = new Map();
    new MutationObserver(() => {
      document.querySelectorAll("#transcript .bubble").forEach((el) => {
        let r = seen.get(el);
        if (!r) { r = { t: Date.now(), who: el.className.split(" ")[1] }; seen.set(el, r); window.__bubbles.push(r); }
        r.text = el.textContent; r.tEnd = r.tEnd && r.text === r.last ? r.tEnd : Date.now(); r.last = r.text;
      });
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  // Voice clips play through <audio>: log when and what.
  window.__media = [];
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { if (this.src.startsWith("data:audio")) window.__media.push({ t: Date.now(), src: this.src }); return play.call(this); };
});
const page = await ctx.newPage();
const tVideo = Date.now();
mark("video start");
page.on("console", (m) => m.type() === "error" && console.log("console:", m.text().slice(0, 160)));
const state = () => page.textContent("#talk-state");
const lastAgent = () => page.evaluate(() => [...document.querySelectorAll("#transcript .bubble.interviewer")].at(-1)?.textContent ?? "");
// Wait until Memory Lane has spoken and then gone quiet.
async function agentTurn(maxMs = 45000) {
  // Done = Memory Lane is listening, its last line ends a sentence, and it stays quiet for 2 s.
  // (A shorter wait lets the storyteller barge in while it pauses mid-question.)
  const end = Date.now() + maxMs;
  while (Date.now() < end && (await state()) !== "Memory Lane is speaking") await sleep(200);
  while (Date.now() < end) {
    if ((await state()) === "Listening" && /[?.!]["”]?\s*$/.test(await lastAgent())) {
      await sleep(2000);
      if ((await state()) === "Listening") return;
    }
    await sleep(200);
  }
  mark("agent turn timeout");
}

await page.goto(URL);
await sleep(3000);
mark("home");

// A relative asks a question from the invite link.
await page.click("#btn-invite");
const link = await page.inputValue("#invite-out input");
await sleep(1500);
const fam = await ctx.newPage();
await fam.goto(link);
await fam.waitForSelector("#ask-card:not([hidden])");
await sleep(1200);
await fam.fill("#ask-from", "Mei");
await fam.type("#ask-text", "What was the wedding dress like?", { delay: 35 });
await fam.click("#btn-ask");
await sleep(2500);
mark("family asked");
await fam.close();
await page.bringToFront();
await page.reload();
await sleep(2500);

// First look.
await page.locator(".sample").first().click();
mark("photo");
await page.waitForFunction(() => { const b = document.getElementById("notes-body"); return b && !b.classList.contains("loading") && b.textContent; }, null, { timeout: 120000 });
mark("first look done: " + (await page.textContent("#notes-badge")));
await sleep(5000);
await page.fill("#narrator", "");
await page.type("#narrator", "Grandma Rose", { delay: 60 });
await sleep(800);
await page.click("#btn-talk");
mark("talk");

// The conversation.
const queue = ["a1", "a2", "a4", "a5", "a6"];
let dressDone = false, turns = 0;
await agentTurn(60000);
while (queue.length || !dressDone) {
  const asked = /dress|wear|lace|gown/i.test(await lastAgent());
  const next = !dressDone && (asked || turns >= 3) ? "dress" : queue.shift() ?? "dress";
  if (next === "dress") dressDone = true;
  play(next);
  turns++;
  if (turns === 2) { await sleep(1500); await page.click("#talk-zoom"); await sleep(3500); await page.click("#lb-close"); }
  await agentTurn();
}
play("a7");
await agentTurn(20000);
await sleep(1500);

// Story.
await page.click("#btn-finish");
mark("finish");
await page.waitForSelector("#v-story:not([hidden])", { timeout: 150000 });
mark("story shown: " + (await page.textContent("#story-badge")));
await sleep(4000);
await page.mouse.wheel(0, 500);
await sleep(3000);
const voice = page.locator("#story-voices .voice").first();
if (await voice.count()) { await voice.scrollIntoViewIfNeeded(); await voice.click(); mark("clip play"); await sleep(9000); }
await page.click("#btn-read");
mark("read aloud");
await sleep(9000);
await page.click("#btn-read").catch(() => {});
await page.click("#btn-save");
await page.waitForFunction(() => document.getElementById("save-out").textContent, null, { timeout: 30000 });
mark("saved");
await sleep(2500);

// Family book.
await page.click('#v-story [data-go="home"]');
await page.waitForSelector("#btn-open-book:not([hidden])", { timeout: 15000 });
await sleep(2500);
await page.click("#btn-open-book");
mark("book");
await sleep(3000);
for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, 350); await sleep(1200); }
const bookVoice = page.locator(".book-page .voice").first();
if (await bookVoice.count()) { await bookVoice.scrollIntoViewIfNeeded(); await bookVoice.click(); mark("book clip"); await sleep(8000); }
await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
await sleep(3000);
mark("end");

// Dump Memory Lane's audio chunks, the transcript timing and the clip plays.
const dump = await page.evaluate(() => ({
  agent: window.__agent.map((c) => ({ t: c.t, b64: btoa(String.fromCharCode(...new Uint8Array(c.pcm.buffer, c.pcm.byteOffset, c.pcm.byteLength))) })),
  bubbles: window.__bubbles.map(({ t, tEnd, who, text }) => ({ t, tEnd, who, text })),
  media: window.__media,
}));
// Rebuild the agent track the way the app schedules it: each chunk starts on arrival or right after the previous one.
const pcms = dump.agent.map((c) => Buffer.from(c.b64, "base64"));
const end = Math.max(0, ...dump.agent.map((c, i) => (c.t - tVideo) / 1000 + pcms[i].length / 48000)) + 30;
const track = Buffer.alloc(Math.ceil(end * 24000) * 2);
let at = 0;
dump.agent.forEach((c, i) => {
  at = Math.max(at, (c.t - tVideo) / 1000);
  pcms[i].copy(track, Math.floor(at * 24000) * 2);
  at += pcms[i].length / 48000;
});
const h = Buffer.alloc(44);
h.write("RIFF", 0); h.writeUInt32LE(36 + track.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(track.length, 40);
writeFileSync(`${OUT}/agent.wav`, Buffer.concat([h, track]));
writeFileSync(`${OUT}/tracks.json`, JSON.stringify({ tVideo, t0,
  bubbles: dump.bubbles.map((b) => ({ ...b, t: (b.t - tVideo) / 1000, tEnd: (b.tEnd - tVideo) / 1000 })),
  media: dump.media.map((m) => ({ start: (m.t - tVideo) / 1000, src: m.src })) }, null, 1));
const vid = page.video();
await ctx.close();
chrome.kill();
renameSync(await vid.path(), `${OUT}/page.webm`);
for (const f of readdirSync(OUT)) if (f.endsWith(".webm") && f !== "page.webm") renameSync(`${OUT}/${f}`, `${OUT}/family-${f}`);
room.stdin.write("q");
await new Promise((r) => room.on("close", r));
writeFileSync(`${OUT}/events.json`, JSON.stringify(events, null, 1));
console.log("done");
