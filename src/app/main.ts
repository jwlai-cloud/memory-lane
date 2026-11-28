import type { GenerativeModel } from "firebase/ai";
import { askQuestion, bookName, deleteQuestion, deleteStory, ensureBook, listClips, listQuestions, listStories, newBookId, ownsBook, saveClips, saveStory, updateStory, type FamilyQuestion, type SavedStory } from "../lib/book";
import { loadConfig, type AppConfig } from "../lib/config";
import { ensureSignedIn, initFirebase, traced, type Services } from "../lib/firebase";
import { startInterview, type Detail, type Interview, type Line, type VoiceClip } from "../lib/interview";
import { downloadNano, nanoStatus, type NanoStatus } from "../lib/nano";
import { makeNotesModel, readPhoto, type PhotoNotes } from "../lib/notes";
import { speak, stopSpeaking, type Reader } from "../lib/speech";
import { makeStoryModel, storyPrompt, trustworthy, writeStory, type Story } from "../lib/story";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string) => {
  const e = document.createElement(tag);
  if (text) e.textContent = text; // AI output is only ever set as text
  if (cls) e.className = cls;
  return e;
};

const SAMPLES = [
  ["wedding", "-3deg"], ["beach", "2deg"], ["birthday", "-1deg"], ["ship", "3deg"], ["car", "-2deg"], ["album", "1deg"],
] as const;
const VIEWS = ["home", "camera", "photo", "talk", "story", "book"] as const;
type View = (typeof VIEWS)[number];

let svc: Services;
let cfg: AppConfig;
let nano: NanoStatus = "unavailable";
let notesModel: GenerativeModel;
let storyModel: GenerativeModel;
const params = new URLSearchParams(location.search);
const sharedBook = params.get("book"); // a family member opened an invite link
let bookId = sharedBook ?? safeGet("ml_book") ?? "";

// current photo session
let photoB64 = "";
let photoUrl = "";
let notes: PhotoNotes | null = null;
let familyQs: FamilyQuestion[] = [];
let interview: Interview | null = null;
let details: Detail[] = [];
let lines: Line[] = [];
let story: Story | null = null;
let storyHandoff = ""; // why the story moved from Gemini Nano to the cloud, shown under the story
let clips: VoiceClip[] = [];
let savedStoryId = "";
let owner = false; // this browser created the book, so it may edit and delete
let narratorName = "";

function safeGet(k: string) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function safeSet(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private mode */
  }
}
/** A friendly pop-up message. Technical details go to the console, never on screen. Tap to close. */
function showError(msg = "", err?: unknown) {
  if (err) console.warn(msg, err);
  $("error").textContent = msg;
  $("error").hidden = !msg;
}
function go(v: View) {
  for (const name of VIEWS) $(`v-${name}`).hidden = name !== v;
  $("ask-card").hidden = !(bookId && v === "home"); // family on the invite link, or you on your own screen once the book exists
  window.scrollTo({ top: 0 });
  showError();
}
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-go]")) b.onclick = () => go(b.dataset.go as View);

// ---------- images ----------

function toJpeg(src: CanvasImageSource, w: number, h: number, max: number, q: number): string {
  const s = Math.min(1, max / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.round(w * s);
  c.height = Math.round(h * s);
  c.getContext("2d")!.drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", q);
}
async function loadImage(url: string) {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

// ---------- home / book ----------

async function renderBook() {
  const box = $("stories");
  if (!bookId) {
    box.replaceChildren(el("p", "Your stories will appear here, like pages in a book.", "empty"));
    return;
  }
  try {
    const [name, items] = await Promise.all([bookName(svc.db, bookId), listStories(svc.db, bookId)]);
    if (sharedBook && name) $("book-title").textContent = name;
    if (!items.length) {
      box.replaceChildren(el("p", sharedBook ? "No stories yet. Ask a question below to get them started." : "Your stories will appear here, like pages in a book.", "empty"));
      return;
    }
    box.replaceChildren(...items.map(storyCard));
    bookStories = items;
    $("btn-open-book").hidden = false;
  } catch (e) {
    box.replaceChildren(el("p", "We couldn't load your family book right now. Check your internet, then refresh the page.", "empty"));
    console.warn(e);
  }
}

function storyCard(s: SavedStory) {
  const b = el("button", undefined, "story-card");
  const img = el("img");
  img.src = s.thumb;
  img.alt = "";
  const body = el("div");
  body.append(el("h3", s.title), el("p", [s.year, s.place].filter(Boolean).join(" · ")), el("p", s.quote ? `“${s.quote}”` : ""));
  b.append(img, body);
  b.onclick = async () => {
    story = { ...s, ms: 0 };
    photoUrl = s.thumb;
    savedStoryId = s.id;
    clips = [];
    showStory(true);
    clips = await listClips(svc.db, bookId, s.id).catch(() => []);
    renderVoices($("story-voices"), clips);
  };
  return b;
}

$("btn-invite").onclick = async () => {
  const out = $("invite-out");
  try {
    const { user } = await ensureSignedIn(svc.app);
    if (!bookId) {
      bookId = newBookId();
      safeSet("ml_book", bookId);
      await ensureBook(svc.db, bookId, "Our family stories", user.uid);
      owner = true;
    }
    const url = `${location.origin}/?book=${bookId}`;
    const input = el("input");
    input.value = url;
    input.readOnly = true;
    out.hidden = false;
    $("ask-card").hidden = false;
    out.replaceChildren(el("span", "Send this link to your family. They can read the stories and ask questions."), input);
    if (navigator.share) await navigator.share({ title: "Our family stories", url }).catch(() => {});
    else await navigator.clipboard?.writeText(url).catch(() => {});
  } catch (e) {
    showError("We couldn't make the invite link. Check your internet and try again.", e);
  }
};

$("btn-ask").onclick = async () => {
  const text = $<HTMLTextAreaElement>("ask-text").value.trim();
  const from = $<HTMLInputElement>("ask-from").value.trim() || "Family";
  if (!text || !bookId) return;
  try {
    await ensureSignedIn(svc.app);
    await askQuestion(svc.db, bookId, text, from);
    $<HTMLTextAreaElement>("ask-text").value = "";
    $("ask-out").textContent = "Sent. It will come up in the next story.";
  } catch (e) {
    $("ask-out").textContent = "We couldn't send your question. Check your internet and try again.";
    console.warn(e);
  }
};

function questionItem(q: FamilyQuestion) {
  const li = el("li", `${q.text} (${q.from}) `);
  if (owner) {
    const x = el("button", "Remove", "link");
    x.onclick = async () => {
      try {
        await deleteQuestion(svc.db, bookId, q.id);
        familyQs = familyQs.filter((f) => f.id !== q.id);
        li.remove();
        $("family-q-card").hidden = !familyQs.length;
      } catch (e) {
        showError("We couldn't remove that question. Please try again.", e);
      }
    };
    li.append(x);
  }
  return li;
}

// ---------- add a photo ----------

let stream: MediaStream | null = null;
$("btn-camera").onclick = async () => {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1600 } }, audio: false });
    const v = $<HTMLVideoElement>("cam");
    v.srcObject = stream;
    go("camera");
    await v.play();
  } catch (e) {
    showError("We couldn't use the camera. Allow camera access for this site, or use Choose a photo.", e);
  }
};
const closeCam = () => {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
};
$("btn-cam-cancel").onclick = () => {
  closeCam();
  go("home");
};
$("btn-snap").onclick = () => {
  const v = $<HTMLVideoElement>("cam");
  const url = toJpeg(v, v.videoWidth, v.videoHeight, 1280, 0.88);
  closeCam();
  void openPhoto(url);
};
$<HTMLInputElement>("file").onchange = async (ev) => {
  const f = (ev.target as HTMLInputElement).files?.[0];
  if (f) void openPhoto(URL.createObjectURL(f));
  (ev.target as HTMLInputElement).value = "";
};

async function openPhoto(url: string) {
  showError();
  let img: HTMLImageElement;
  try {
    img = await loadImage(url);
  } catch {
    return showError("We couldn't open this photo. If it's in OneDrive or iCloud, download it to this device first. If it's a HEIC photo from an iPhone or Mac, save it as JPEG.");
  }
  photoUrl = toJpeg(img, img.naturalWidth, img.naturalHeight, 1024, 0.85);
  photoB64 = photoUrl.split(",")[1];
  notes = null;
  details = [];
  lines = [];
  story = null;
  clips = [];
  savedStoryId = "";
  $<HTMLImageElement>("photo").src = photoUrl;
  go("photo");
  $("family-q-card").hidden = true;
  $("notes-badge").textContent = "";
  $("notes-body").className = "notes-body loading";
  $("notes-body").textContent = "Getting ready…";
  await ready; // a photo tapped during start-up shows at once, then waits for Firebase and the models

  // Family questions waiting for this narrator.
  familyQs = bookId ? await listQuestions(svc.db, bookId).catch(() => []) : [];
  $("family-q-card").hidden = !familyQs.length;
  $("family-q").replaceChildren(...familyQs.map(questionItem));

  // First look: Gemini Nano on-device, cloud fallback.
  const body = $("notes-body");
  body.className = "notes-body loading";
  $("notes-badge").textContent = "";
  $("notes-badge").className = "pill";
  $("notes-q").replaceChildren();
  const onDevice = nano === "available";
  const t0 = performance.now();
  const bar = $<HTMLProgressElement>("notes-progress");
  bar.hidden = false;
  const tick = () => {
    const s = Math.round((performance.now() - t0) / 1000);
    // Fills over Nano's 25 s window; no value (a moving bar) while the cloud answers.
    if (onDevice && s < 25) bar.value = s;
    else bar.removeAttribute("value");
    body.textContent = !onDevice
      ? "Looking at your photo…"
      : s < 25
        ? `Looking at your photo on this device… ${s} s. This keeps it private, but can take up to 30 seconds.`
        : `Gemini Nano is slow right now, so we're asking the cloud instead… ${s} s`;
  };
  tick();
  const timer = setInterval(tick, 1000);
  try {
    const sleep = (ms: number) => new Promise<null>((r) => setTimeout(() => r(null), ms));
    let handedOff = false;
    const cloud = () => readPhoto(makeNotesModel(svc.ai, cfg.ml_notes_cloud_model, false, true), photoB64);
    const n = await traced(svc.perf, "first_look", async () => {
      if (!onDevice) return cloud();
      // ponytail: on-device can stall on a cold start or fail; after 25 s (or an error) ask the cloud instead.
      const r = await Promise.race([readPhoto(notesModel, photoB64).catch(() => null), sleep(25_000)]);
      handedOff = !r;
      return r ?? (await cloud());
    });
    clearInterval(timer);
    bar.hidden = true;
    notes = n;
    body.className = "notes-body";
    body.textContent = [n.era && `${n.era}.`, n.setting && `${n.setting}.`, n.people, n.handwriting && `Written on it: “${n.handwriting}”.`].filter(Boolean).join(" ");
    $("notes-badge").textContent = n.source === "on_device" ? `● On this device · ${(n.ms / 1000).toFixed(1)} s` : `● Cloud · ${(n.ms / 1000).toFixed(1)} s${handedOff ? " · Gemini Nano was too slow" : ""}`;
    $("notes-badge").className = `pill ${n.source}`;
    $("notes-where").textContent = n.source === "on_device" ? "on this device, so the photo wasn't uploaded" : "in the cloud";
    $("notes-q").replaceChildren(...n.questions.map((q) => el("span", q, "chip")));
  } catch (e) {
    clearInterval(timer);
    bar.hidden = true;
    body.className = "notes-body";
    body.textContent = "We couldn't take a first look at this photo, but you can still start talking.";
    showError("The first look didn't work this time. You can still start talking about the photo.", e);
  }
}

// ---------- interview (Gemini Live) ----------

const STATE_LABEL = { connecting: "Connecting…", listening: "Listening", speaking: "Memory Lane is speaking", ended: "Finished", error: "Connection lost" };
const TYPE_LABEL: Record<string, string> = { person: "Person", place: "Place", year: "Year", event: "Event", object: "Object", feeling: "Feeling" };

$("btn-talk").onclick = async () => {
  await ready;
  go("talk");
  $<HTMLImageElement>("talk-photo").src = photoUrl;
  $("transcript").replaceChildren();
  $("saved").replaceChildren();
  // A question typed on the photo page joins the family questions for this interview (and the book, if there is one).
  const qText = $<HTMLTextAreaElement>("photo-q").value.trim();
  if (qText) {
    const from = $<HTMLInputElement>("photo-q-from").value.trim() || "Family";
    familyQs = [{ id: "", text: qText, from }, ...familyQs];
    if (bookId) void askQuestion(svc.db, bookId, qText, from).catch((e) => console.warn(e));
    $<HTMLTextAreaElement>("photo-q").value = "";
  }
  const bubbles = new Map<Line, HTMLElement>();
  try {
    interview = await startInterview({
      ai: svc.ai,
      model: cfg.ml_live_model,
      voice: cfg.ml_live_voice,
      photoB64,
      notes,
      narrator: $<HTMLInputElement>("narrator").value.trim(),
      familyQuestions: () => familyQs.map((q) => ({ text: q.text, from: q.from })),
      onLine: (line) => {
        let b = bubbles.get(line);
        if (!b) {
          b = el("div", "", `bubble ${line.who}`);
          bubbles.set(line, b);
          $("transcript").append(b);
        }
        b.textContent = line.text.trim();
        b.scrollIntoView({ block: "nearest" });
      },
      onDetail: (d) => {
        if (!d.value || details.some((x) => x.value.toLowerCase() === d.value.toLowerCase())) return;
        details.push(d);
        const c = el("span", undefined, "chip");
        c.append(el("b", TYPE_LABEL[d.type] ?? d.type), document.createTextNode(d.value));
        $("saved").append(c);
      },
      onTool: (name) => {
        if (name === "get_family_questions") $("transcript").append(el("div", familyQs.length ? `Checking ${familyQs.length} question(s) from your family` : "Checking for family questions", "bubble tool"));
      },
      onNoMic: () => showError("No microphone here, so please type your answers below. Memory Lane will still talk."),
      onState: (s, msg) => {
        $("talk-state").textContent = STATE_LABEL[s];
        $("orb").className = `orb ${s}`;
        if (s === "error") showError("The conversation was interrupted. You can type your answers below, or go back and start again.", msg);
      },
    });
  } catch (e) {
    $("orb").className = "orb";
    $("talk-state").textContent = "Couldn't start";
    showError("We couldn't start the conversation. Check your internet and microphone, or type your answers below.", e);
  }
};

$<HTMLFormElement>("type-form").onsubmit = async (ev) => {
  ev.preventDefault();
  const input = $<HTMLInputElement>("type-input");
  const t = input.value.trim();
  if (!t || !interview) return;
  input.value = "";
  $("transcript").append(el("div", t, "bubble narrator"));
  lines.push({ who: "narrator", text: t });
  await interview.say(t);
};

$("btn-finish").onclick = async () => {
  const b = $<HTMLButtonElement>("btn-finish");
  const heard = [...(interview?.transcript() ?? []), ...lines].some((l) => l.who === "narrator" && l.text.trim().length > 10);
  if (!heard) return showError("Nothing has been told yet. Say a little about the photo first, or type it below.");
  b.disabled = true;
  b.textContent = nano === "available" ? "Writing the story on this device… this can take up to a minute" : "Writing the story…";
  const said = [...(interview?.transcript() ?? []), ...lines];
  clips = interview?.clips(3) ?? [];
  narratorName = $<HTMLInputElement>("narrator").value.trim();
  await interview?.stop();
  interview = null;
  try {
    const prompt = storyPrompt(said, details, notes, $<HTMLInputElement>("narrator").value.trim());
    const sleep = (ms: number) => new Promise<null>((r) => setTimeout(() => r(null), ms));
    // On-device first (private); the cloud chain if Nano isn't available, stalls, or fails.
    storyHandoff = "";
    story = await traced(svc.perf, "write_story", async () => {
      let s: Story | null = null;
      if (nano === "available") {
        s = await Promise.race([writeStory(storyModel, prompt).catch(() => null), sleep(40_000)]);
        if (!s) storyHandoff = "Gemini Nano didn't finish in 40 s, so ";
        else if (!trustworthy(s, said)) { s = null; storyHandoff = "Gemini Nano's draft didn't match what was said, so "; } // invented quote or stray characters
      }
      return s ?? (await writeInCloud(prompt));
    });
    showStory(false);
  } catch (e) {
    showError("We couldn't write the story just now. Please try again in a moment.", e);
  }
  b.disabled = false;
  b.textContent = "Finish & write the story";
};

/** Cloud story writing, trying each configured model in turn. */
async function writeInCloud(prompt: string): Promise<Story> {
  let last: unknown;
  for (const m of cfg.ml_story_cloud_model.split(",").map((x) => x.trim()).filter(Boolean)) {
    try {
      return await writeStory(makeStoryModel(svc.ai, m, false, true), prompt);
    } catch (e) {
      last = e;
      console.warn(`Story: ${m} failed`, e);
    }
  }
  throw last;
}

// ---------- own-voice clips ----------

let playingAudio: HTMLAudioElement | null = null;
function renderVoices(box: HTMLElement, list: VoiceClip[], who = "their") {
  box.hidden = !list.length;
  if (!list.length) return box.replaceChildren();
  box.replaceChildren(
    el("h4", `In ${who} own voice`),
    ...list.map((c) => {
      const b = el("button", undefined, "voice");
      b.dataset.audio = c.audio;
      b.append(el("span", "▶", "play"), el("span", `“${c.text}” · ${c.seconds} s`, "t"));
      b.onclick = () => {
        playingAudio?.pause();
        document.querySelectorAll(".voice.playing").forEach((x) => x.classList.remove("playing"));
        const a = new Audio(c.audio);
        playingAudio = a;
        b.classList.add("playing");
        a.onended = () => b.classList.remove("playing");
        void a.play();
      };
      return b;
    }),
  );
}

// ---------- the family book ----------

let bookStories: SavedStory[] = [];
const yearOf = (s: SavedStory) => Number(/\d{4}/.exec(s.year)?.[0] ?? 9999);
$("btn-open-book").onclick = async () => {
  go("book");
  $("cover-title").textContent = $("book-title").textContent?.includes("stories") ? $("book-title").textContent! : (await bookName(svc.db, bookId)) || "Our family stories";
  const sorted = [...bookStories].sort((a, b) => yearOf(a) - yearOf(b));
  const years = sorted.map(yearOf).filter((y) => y < 9999);
  $("cover-sub").textContent = `${sorted.length} ${sorted.length === 1 ? "story" : "stories"}${years.length ? ` · ${Math.min(...years)} to ${Math.max(...years)}` : ""}`;
  $("book-pages").replaceChildren(
    ...sorted.map((s) => {
      const page = el("article", undefined, "book-page");
      const fig = el("figure", undefined, "print small");
      const img = el("img");
      img.src = s.thumb;
      img.alt = "";
      fig.append(img);
      const text = el("div", undefined, "story-text");
      text.append(...s.story.split(/\n+/).map((p) => el("p", p)));
      const quote = el("blockquote", s.quote ? `“${s.quote}”` : "");
      const voices = el("div", undefined, "voices");
      page.append(fig, el("p", [s.year, s.place].filter(Boolean).join(" · "), "eyebrow"), el("h2", s.title), text, quote, voices);
      void listClips(svc.db, bookId, s.id).then((c) => renderVoices(voices, c)).catch(() => {});
      return page;
    }),
  );
};
$("btn-print").onclick = () => window.print();

// ---------- story ----------

function showStory(saved: boolean) {
  if (!story) return;
  go("story");
  $<HTMLImageElement>("story-photo").src = photoUrl;
  $("story-meta").textContent = [story.year, story.place].filter(Boolean).join(" · ");
  $("story-title").textContent = story.title;
  $("story-text").replaceChildren(...story.story.split(/\n+/).map((p) => el("p", p)));
  $("story-quote").textContent = story.quote ? `“${story.quote}”` : "";
  $("story-chips").replaceChildren(...story.people.map((p) => el("span", p, "chip")));
  $("story-badge").textContent = saved ? "" : story.source === "on_device" ? "Written on this device by Gemini Nano. The conversation never left it." : `${storyHandoff || ""}${storyHandoff ? "it was written by Gemini in the cloud." : "Written by Gemini in the cloud."}`;
  $("story-badge").className = `small pill ${story.source}`;
  $("story-badge").hidden = saved;
  renderVoices($("story-voices"), clips);
  $("btn-save").hidden = saved || !!sharedBook;
  $("btn-edit").hidden = $("btn-delete").hidden = !(saved && owner && savedStoryId);
  setEditing(false);
  $("save-out").textContent = "";
}

function setEditing(on: boolean) {
  for (const id of ["story-title", "story-text"]) {
    $(id).contentEditable = on ? "plaintext-only" : "false";
    $(id).classList.toggle("editing", on);
  }
  $("btn-edit").textContent = on ? "Save changes" : "Edit";
  if (on) $("story-title").focus();
}

$("btn-edit").onclick = async () => {
  if (!story) return;
  if ($("btn-edit").textContent === "Edit") return setEditing(true);
  const title = $("story-title").innerText.trim() || story.title;
  const text = $("story-text").innerText.split(/\n+/).map((p) => p.trim()).filter(Boolean).join("\n");
  try {
    await updateStory(svc.db, bookId, savedStoryId, title, text);
    story = { ...story, title, story: text };
    showStory(true);
    $("save-out").textContent = "Changes saved.";
    void renderBook();
  } catch (e) {
    showError("We couldn't save your changes. Please try again.", e);
  }
};

$("btn-delete").onclick = async () => {
  if (!confirm("Delete this story and its voice clips from the family book? This can't be undone.")) return;
  try {
    await deleteStory(svc.db, bookId, savedStoryId);
    savedStoryId = "";
    story = null;
    go("home");
    void renderBook();
  } catch (e) {
    showError("We couldn't delete the story. Please try again.", e);
  }
};

$("btn-read").onclick = async () => {
  if (!story) return;
  const b = $<HTMLButtonElement>("btn-read");
  if (b.textContent === "Stop") {
    stopSpeaking();
    return;
  }
  b.textContent = "Stop";
  try {
    const note: Record<Reader, string> = {
      tts: "",
      live: "Gemini TTS has reached today's free limit, so Gemini Live is reading instead.",
      device: "The Gemini voices are busy, so your device's own voice is reading instead.",
    };
    await speak(svc.ai, cfg.ml_tts_model, cfg.ml_live_model, `${story.title}. ${story.story}`, (r) => ($("save-out").textContent = note[r]));
  } catch (e) {
    showError("Read aloud isn't working right now. Please try again later.", e);
  }
  b.textContent = "Read aloud";
};

$("btn-save").onclick = async () => {
  if (!story) return;
  const b = $<HTMLButtonElement>("btn-save");
  b.disabled = true;
  try {
    const { user } = await ensureSignedIn(svc.app);
    if (!bookId) {
      bookId = newBookId();
      safeSet("ml_book", bookId);
    }
    const name = $<HTMLInputElement>("narrator").value.trim();
    await ensureBook(svc.db, bookId, name ? `${name}'s stories` : "Our family stories", user.uid);
    owner ||= await ownsBook(svc.db, bookId, user.uid, !sharedBook);
    const img = await loadImage(photoUrl);
    savedStoryId = await saveStory(svc.db, bookId, story, toJpeg(img, img.naturalWidth, img.naturalHeight, 420, 0.72), details);
    if (clips.length) await saveClips(svc.db, bookId, savedStoryId, clips);
    $("save-out").textContent = clips.length ? `Saved to your family book, with ${clips.length} clip(s) in their own voice.` : "Saved to your family book.";
    b.hidden = true;
    void renderBook();
  } catch (e) {
    showError("We couldn't save the story to your book. Check your internet and try again.", e);
  }
  b.disabled = false;
};

// ---------- boot ----------

async function boot() {
  $("samples").replaceChildren(
    ...SAMPLES.map(([n, r]) => {
      const b = el("button", undefined, "sample");
      b.style.setProperty("--r", r);
      const img = el("img");
      img.src = `/samples/${n}.jpg`;
      img.alt = `Sample photo: ${n}`;
      b.append(img);
      b.onclick = () => void openPhoto(`/samples/${n}.jpg`);
      return b;
    }),
  );
  try {
    svc = initFirebase();
  } catch (e) {
    return showError("Memory Lane couldn't start. Please refresh the page.", e);
  }
  cfg = await loadConfig(svc.app);
  notesModel = makeNotesModel(svc.ai, cfg.ml_notes_cloud_model, false);
  storyModel = makeStoryModel(svc.ai, cfg.ml_story_cloud_model.split(",")[0].trim(), false);
  nano = await nanoStatus(true);
  if (nano === "downloadable") {
    // Offer the on-device model once; downloading needs a tap (user activation).
    const b = el("button", "Download Gemini Nano for private, on-device photo reading", "link");
    b.onclick = () => void downloadNano(notesModel, (p) => (b.textContent = `Downloading ${Math.round(p * 100)}%`)).then(async () => (nano = await nanoStatus(true)));
    $("v-home").querySelector(".hero")!.append(b);
  }
  if (sharedBook) $("book-title").textContent = "Our family stories";
  if (bookId) $("ask-card").hidden = false;
  // The family book is readable only by signed-in (anonymous) users who have its link.
  if (bookId) {
    try {
      const { user } = await ensureSignedIn(svc.app);
      owner = await ownsBook(svc.db, bookId, user.uid, !sharedBook);
    } catch (e) {
      console.warn("sign-in failed", e);
    }
  }
  await renderBook();
}
const ready = boot();
$("error").onclick = () => showError();
// Anything unexpected still gets a friendly message instead of silence.
window.addEventListener("unhandledrejection", (ev) => showError("Something went wrong. Please try again.", ev.reason));

// ---------- full-screen photo viewer (pinch / wheel / double-tap zoom, drag to pan) ----------

const lb = $("lightbox");
const lbImg = $<HTMLImageElement>("lb-img");
let zoom = 1, panX = 0, panY = 0;
const pts = new Map<number, { x: number; y: number }>();
let pinchStart = 0, zoomStart = 1, lastTap = 0;

function applyZoom() {
  zoom = Math.min(6, Math.max(1, zoom));
  if (zoom === 1) panX = panY = 0;
  lbImg.style.transform = `translate(calc(-50% + ${panX}px), calc(-50% + ${panY}px)) scale(${zoom})`;
}
function openViewer(src: string) {
  if (!src) return;
  lbImg.src = src;
  zoom = 1;
  applyZoom();
  lb.hidden = false;
}
function closeViewer() {
  lb.hidden = true;
  pts.clear();
}
$("lb-close").onclick = closeViewer;
document.addEventListener("keydown", (e) => e.key === "Escape" && !lb.hidden && closeViewer());
lb.addEventListener("wheel", (e) => {
  e.preventDefault();
  zoom *= e.deltaY < 0 ? 1.15 : 1 / 1.15;
  applyZoom();
}, { passive: false });
lb.addEventListener("pointerdown", (e) => {
  if (e.target === $("lb-close")) return;
  lb.setPointerCapture(e.pointerId);
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pts.size === 2) {
    const [a, b] = [...pts.values()];
    pinchStart = Math.hypot(a.x - b.x, a.y - b.y);
    zoomStart = zoom;
  }
  const now = Date.now();
  if (pts.size === 1 && now - lastTap < 300) {
    zoom = zoom > 1 ? 1 : 2.5; // double-tap toggles
    applyZoom();
  }
  lastTap = now;
});
lb.addEventListener("pointermove", (e) => {
  const prev = pts.get(e.pointerId);
  if (!prev) return;
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pts.size === 2) {
    const [a, b] = [...pts.values()];
    zoom = zoomStart * (Math.hypot(a.x - b.x, a.y - b.y) / pinchStart);
  } else if (zoom > 1) {
    panX += e.clientX - prev.x;
    panY += e.clientY - prev.y;
  }
  applyZoom();
});
const lift = (e: PointerEvent) => pts.delete(e.pointerId);
lb.addEventListener("pointerup", lift);
lb.addEventListener("pointercancel", lift);

$("talk-zoom").onclick = () => openViewer(photoUrl);
for (const id of ["photo", "story-photo"]) {
  const img = $<HTMLImageElement>(id);
  img.style.cursor = "zoom-in";
  img.onclick = () => openViewer(img.src);
}
