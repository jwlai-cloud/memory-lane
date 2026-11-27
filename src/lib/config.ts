import type { FirebaseApp } from "firebase/app";
import { fetchAndActivate, getRemoteConfig, getValue } from "firebase/remote-config";

/** Defaults used until Remote Config answers. Keep in sync with remoteconfig.template.json. */
export const DEFAULTS = {
  ml_notes_cloud_model: "gemini-3.5-flash-lite",
  /** Comma-separated, tried in order (free models are sometimes overloaded). */
  ml_story_cloud_model: "gemini-4-hydrogen,gemini-3.5-flash-lite,gemini-3.8-flash",
  ml_live_model: "gemini-3.1-flash-live-preview",
  ml_tts_model: "gemini-3.8-flash-tts",
  ml_live_voice: "Sulafat",
};
export type AppConfig = typeof DEFAULTS;

export async function loadConfig(app: FirebaseApp): Promise<AppConfig> {
  const rc = getRemoteConfig(app);
  rc.settings.minimumFetchIntervalMillis = import.meta.env.DEV ? 0 : 3_600_000;
  rc.defaultConfig = DEFAULTS;
  try {
    await Promise.race([fetchAndActivate(rc), new Promise((r) => setTimeout(r, 3000))]);
  } catch (e) {
    console.warn("Remote Config unavailable, using defaults", e);
  }
  const out = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS) as (keyof AppConfig)[]) out[k] = getValue(rc, k).asString() || DEFAULTS[k];
  return out;
}
