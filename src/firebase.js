const readEnv = (name) => import.meta.env[name]?.trim();

export const firebaseConfig = {
  apiKey: readEnv('VITE_FIREBASE_API_KEY'),
  authDomain: readEnv('VITE_FIREBASE_AUTH_DOMAIN'),
  projectId: readEnv('VITE_FIREBASE_PROJECT_ID'),
  storageBucket: readEnv('VITE_FIREBASE_STORAGE_BUCKET'),
  messagingSenderId: readEnv('VITE_FIREBASE_MESSAGING_SENDER_ID'),
  appId: readEnv('VITE_FIREBASE_APP_ID'),
};

export const firebaseConfigured = Boolean(
  firebaseConfig.apiKey && firebaseConfig.projectId
);

export const firebaseConfigMessage = firebaseConfigured
  ? ''
  : 'Firebase is not configured yet. Add the Firebase web configuration values to a .env file.';
import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';


const app = firebaseConfigured ? initializeApp(firebaseConfig) : null;
export const firebaseAuth = app ? getAuth(app) : null;

// Keep local MFA testing independent of the live reCAPTCHA network flow.
// Firebase still requires a configured test phone number and fixed code.
// Production builds keep app verification enabled.
if (firebaseAuth && import.meta.env.DEV) {
  firebaseAuth.settings.appVerificationDisabledForTesting = true;
}
