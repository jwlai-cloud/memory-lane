import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Firestore,
} from "firebase/firestore";
import type { Detail, VoiceClip } from "./interview";
import type { Story } from "./story";

/** A family book: stories with small thumbnails, plus questions family members want asked. */
export interface SavedStory extends Omit<Story, "ms"> {
  id: string;
  thumb: string; // small JPEG data URL (Cloud Storage needs a paid plan; a ~60 KB thumbnail fits in Firestore)
  details: Detail[];
}
export interface FamilyQuestion {
  id: string;
  text: string;
  from: string;
}

export function newBookId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 20);
}

/** Creates the book if needed. The browser that creates it (its anonymous user) is the owner. */
export async function ensureBook(db: Firestore, bookId: string, name: string, uid: string): Promise<void> {
  const ref = doc(db, "books", bookId);
  if (!(await getDoc(ref)).exists()) await setDoc(ref, { name: name.slice(0, 80), ownerUid: uid, createdAt: serverTimestamp() });
}

/** True if this user owns the book. Books made before owners existed are claimed by the creator's browser. */
export async function ownsBook(db: Firestore, bookId: string, uid: string, mayClaim: boolean): Promise<boolean> {
  const ref = doc(db, "books", bookId);
  const snap = await getDoc(ref);
  if (!snap.exists()) return false;
  const owner = snap.data().ownerUid as string | undefined;
  if (owner) return owner === uid;
  if (!mayClaim) return false;
  // ponytail: first claim wins; only legacy books without an owner can be claimed (rules enforce it).
  await updateDoc(ref, { ownerUid: uid });
  return true;
}

export async function updateStory(db: Firestore, bookId: string, storyId: string, title: string, story: string): Promise<void> {
  await updateDoc(doc(db, "books", bookId, "stories", storyId), { title: title.slice(0, 120), story: story.slice(0, 4000) });
}

/** Deletes a story and its voice clips (owner only). */
export async function deleteStory(db: Firestore, bookId: string, storyId: string): Promise<void> {
  await Promise.all(["0", "1", "2"].map((c) => deleteDoc(doc(db, "books", bookId, "stories", storyId, "clips", c))));
  await deleteDoc(doc(db, "books", bookId, "stories", storyId));
}

export async function deleteQuestion(db: Firestore, bookId: string, qId: string): Promise<void> {
  await deleteDoc(doc(db, "books", bookId, "questions", qId));
}

export async function bookName(db: Firestore, bookId: string): Promise<string | null> {
  const s = await getDoc(doc(db, "books", bookId));
  return s.exists() ? String(s.data().name ?? "") : null;
}

export async function saveStory(db: Firestore, bookId: string, s: Story, thumb: string, details: Detail[]): Promise<string> {
  const ref = await addDoc(collection(db, "books", bookId, "stories"), {
    title: s.title.slice(0, 120),
    story: s.story.slice(0, 4000),
    quote: s.quote.slice(0, 400),
    people: s.people.slice(0, 6).map((p) => p.slice(0, 60)),
    place: s.place.slice(0, 120),
    year: s.year.slice(0, 40),
    source: s.source,
    thumb,
    details: details.slice(0, 30).map((d) => ({ type: d.type, value: d.value.slice(0, 100), note: (d.note ?? "").slice(0, 100) })),
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

export async function listStories(db: Firestore, bookId: string): Promise<SavedStory[]> {
  const snap = await getDocs(query(collection(db, "books", bookId, "stories"), orderBy("createdAt", "desc")));
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SavedStory, "id">) }));
}

export async function askQuestion(db: Firestore, bookId: string, text: string, from: string): Promise<void> {
  await addDoc(collection(db, "books", bookId, "questions"), {
    text: text.slice(0, 200),
    from: from.slice(0, 40),
    createdAt: serverTimestamp(),
  });
}

export async function listQuestions(db: Firestore, bookId: string): Promise<FamilyQuestion[]> {
  const snap = await getDocs(query(collection(db, "books", bookId, "questions"), orderBy("createdAt", "desc")));
  return snap.docs.map((d) => ({ id: d.id, text: String(d.data().text), from: String(d.data().from) }));
}

/** Saves the narrator's own-voice clips under the story (each a small 8 kHz WAV, well under Firestore's 1 MB doc limit). */
export async function saveClips(db: Firestore, bookId: string, storyId: string, clips: VoiceClip[]): Promise<void> {
  await Promise.all(
    clips.slice(0, 3).map((c, i) =>
      setDoc(doc(db, "books", bookId, "stories", storyId, "clips", String(i)), {
        text: c.text.slice(0, 600),
        audio: c.audio,
        seconds: c.seconds,
        createdAt: serverTimestamp(),
      }),
    ),
  );
}

export async function listClips(db: Firestore, bookId: string, storyId: string): Promise<VoiceClip[]> {
  const snap = await getDocs(collection(db, "books", bookId, "stories", storyId, "clips"));
  return snap.docs.map((d) => d.data() as VoiceClip);
}
