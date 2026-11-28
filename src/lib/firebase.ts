import { initializeApp, type FirebaseApp } from "firebase/app";
import { CustomProvider, initializeAppCheck } from "firebase/app-check";
import { getAI, GoogleAIBackend, type AI } from "firebase/ai";
import { getFirestore, type Firestore } from "firebase/firestore";
import { getAuth, signInAnonymously, type UserCredential } from "firebase/auth";
import { getPerformance, trace, type FirebasePerformance } from "firebase/performance";

declare global {
  // eslint-disable-next-line no-var
  var FIREBASE_APPCHECK_DEBUG_TOKEN: string | boolean | undefined;
}

export interface Services {
  app: FirebaseApp;
  ai: AI;
  db: Firestore;
  perf: FirebasePerformance;
}

const env = import.meta.env;

export function initFirebase(): Services {
  const config = {
    apiKey: env.VITE_FIREBASE_API_KEY,
    authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: env.VITE_FIREBASE_PROJECT_ID,
    storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: env.VITE_FIREBASE_APP_ID,
  };
  if (!config.apiKey || !config.appId) {
    throw new Error("Firebase config missing. Copy .env.example to .env.local, fill it in, and rebuild.");
  }
  const app = initializeApp(config);

  // App Check protects every Firebase AI Logic call. The hosted demo uses the
  // debug provider with a judging-only token (the hackathon allows it); for
  // production, swap in ReCaptchaEnterpriseProvider or ReCaptchaV3Provider and
  // turn on enforcement. The CustomProvider is never asked for a token while a
  // debug token is set.
  globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN = env.VITE_APPCHECK_DEBUG_TOKEN || true;
  initializeAppCheck(app, {
    provider: new CustomProvider({
      getToken: () => Promise.reject(new Error("Set VITE_APPCHECK_DEBUG_TOKEN in .env.local")),
    }),
    isTokenAutoRefreshEnabled: true,
  });

  return {
    app,
    ai: getAI(app, { backend: new GoogleAIBackend(), useLimitedUseAppCheckTokens: true }),
    db: getFirestore(app),
    // Performance Monitoring: page load and network timings automatically, plus the custom traces below.
    perf: getPerformance(app),
  };
}

let signedIn: Promise<UserCredential> | undefined;
/** Anonymous sign-in, needed before reading or writing the family book. */
export function ensureSignedIn(app: FirebaseApp): Promise<UserCredential> {
  signedIn ??= signInAnonymously(getAuth(app));
  return signedIn;
}

/**
 * Times one AI step as a Performance Monitoring trace, tagged with where it ran
 * ("on_device" or "in_cloud"), so the console compares Gemini Nano with the cloud.
 */
export async function traced<T extends { source: string }>(perf: FirebasePerformance, name: string, run: () => Promise<T>): Promise<T> {
  const t = trace(perf, name);
  t.start();
  try {
    const out = await run();
    t.putAttribute("ran", out.source);
    return out;
  } finally {
    t.stop();
  }
}
