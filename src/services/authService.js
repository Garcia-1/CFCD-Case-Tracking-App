import { firebaseAuth, firebaseConfig, firebaseConfigured, firebaseConfigMessage } from '../firebase';
import {
  getMultiFactorResolver,
  multiFactor,
  PhoneAuthProvider,
  PhoneMultiFactorGenerator,
  RecaptchaVerifier,
  sendEmailVerification,
  signInWithEmailAndPassword,
  TotpMultiFactorGenerator,
} from 'firebase/auth';

const SESSION_KEY = 'cfcd.firebase.session.v1';
const ACTIVE_STATUS = 'active';
const DEFAULT_RUNTIME_CONFIG = { sessionTimeout: 15, maintenanceMode: false, requireTwoFactor: true };
let pendingMfaResolver = null;
let pendingMfaPortal = '';
let pendingMfaHint = null;
let pendingPhoneVerificationId = '';
let pendingPhoneEnrollment = null;
let phoneRecaptchaVerifier = null;

function firestoreDocumentUrl(collection, id) {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(firebaseConfig.projectId)}/databases/(default)/documents/${encodeURIComponent(collection)}/${encodeURIComponent(id)}`;
}

function tokenUrl() {
  return `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
}

function readFirestoreValue(value) {
  if (!value || typeof value !== 'object') return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return value.timestampValue;
  if ('nullValue' in value) return null;
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(readFirestoreValue);
  if ('mapValue' in value) return readFirestoreFields(value.mapValue.fields || {});
  return null;
}

function readFirestoreFields(fields = {}) {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [key, readFirestoreValue(value)]),
  );
}

async function readJson(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

function firebaseErrorMessage(errorCode) {
  const messages = {
    EMAIL_NOT_FOUND: 'No account was found for that email address.',
    INVALID_PASSWORD: 'The password is incorrect.',
    INVALID_LOGIN_CREDENTIALS: 'The email address or password is incorrect.',
    USER_DISABLED: 'This account has been disabled. Contact the system administrator.',
    TOO_MANY_ATTEMPTS_TRY_LATER: 'Too many unsuccessful sign-in attempts. Try again later.',
    OPERATION_NOT_ALLOWED: 'Email/password sign-in is not enabled for this Firebase project.',
    TOO_MANY_ATTEMPTS_TRY_LATER: 'Too many verification attempts. Wait a while before trying again.',
    API_KEY_INVALID: 'The Firebase API key is invalid or is not configured for this application.',
    PROJECT_NOT_FOUND: 'The configured Firebase project could not be found.',
  };
  return messages[errorCode] || 'Unable to sign in. Check your credentials and try again.';
}

function authDataFromUser(user) {
  return user.getIdTokenResult().then(async (result) => ({
    localId: user.uid,
    email: user.email,
    displayName: user.displayName,
    idToken: result.token,
    refreshToken: user.refreshToken,
    expiresIn: Math.max(60, (new Date(result.expirationTime).getTime() - Date.now()) / 1000),
  }));
}

async function loadFirestoreDocument(collection, id, idToken, { optional = false } = {}) {
  const response = await fetch(firestoreDocumentUrl(collection, id), {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  const data = await readJson(response);
  if (response.status === 404 && optional) return null;
  if (response.status === 404) {
    throw new Error('Your sign-in account exists, but no CFCD user profile has been assigned. Contact the system administrator.');
  }
  if (!response.ok) {
    throw new Error('Your account was authenticated, but required CFCD account information could not be loaded.');
  }
  return readFirestoreFields(data.fields || {});
}

async function loadUserProfile(uid, idToken) {
  return loadFirestoreDocument('users', uid, idToken);
}

async function loadRuntimeConfig(idToken) {
  const config = await loadFirestoreDocument('systemConfig', 'main', idToken, { optional: true });
  if (!config) return DEFAULT_RUNTIME_CONFIG;
  return {
    sessionTimeout: Math.max(5, Number(config.sessionTimeout || DEFAULT_RUNTIME_CONFIG.sessionTimeout)),
    maintenanceMode: Boolean(config.maintenanceMode),
    requireTwoFactor: config.requireTwoFactor !== false,
  };
}

function normalizeSession(authData, profile, runtimeConfig, selectedPortal = profile.portal, lastActivityAt = Date.now()) {
  const expiresInSeconds = Number(authData.expiresIn || authData.expires_in || 3600);
  return {
    uid: authData.localId || authData.user_id,
    email: authData.email || profile.email || '',
    name: profile.name || authData.displayName || authData.email || 'CFCD User',
    portal: profile.portal,
    role: profile.role || '',
    description: profile.description || '',
    status: profile.status || 'Active',
    selectedPortal,
    idToken: authData.idToken || authData.access_token,
    refreshToken: authData.refreshToken || authData.refresh_token,
    expiresAt: Date.now() + Math.max(expiresInSeconds - 60, 60) * 1000,
    runtimeConfig: runtimeConfig || DEFAULT_RUNTIME_CONFIG,
    lastActivityAt,
  };
}

function validateProfile(profile, selectedPortal) {
  if (!profile?.portal) {
    throw new Error('This account does not have a portal assigned. Contact the system administrator.');
  }
  if (String(profile.status || '').toLowerCase() !== ACTIVE_STATUS) {
    throw new Error(`This account is ${String(profile.status || 'not active').toLowerCase()}. Contact the system administrator.`);
  }
  const administratorUsesCfcdSignIn = profile.portal === 'admin' && selectedPortal === 'cfcd';
  if (profile.portal !== selectedPortal && !administratorUsesCfcdSignIn) {
    const portalLabel = profile.portal === 'cfcd' ? 'CFCD' : profile.portal === 'court' ? 'Court' : 'Admin';
    throw new Error(`This account belongs to the ${portalLabel} portal. Select that portal and sign in again.`);
  }
}

function validateRuntime(profile, runtimeConfig) {
  if (runtimeConfig?.maintenanceMode && profile?.portal !== 'admin') {
    throw new Error('The CFCD Case Tracking System is currently in maintenance mode. Please try again later.');
  }
}

function persistSession(session) {
  if (typeof window !== 'undefined') window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function sessionIdleExpired(session) {
  const timeoutMinutes = Number(session?.runtimeConfig?.sessionTimeout || 0);
  if (!timeoutMinutes || !session?.lastActivityAt) return false;
  return Date.now() - Number(session.lastActivityAt) >= timeoutMinutes * 60_000;
}

export function clearSession() {
  if (typeof window !== 'undefined') window.localStorage.removeItem(SESSION_KEY);
}

export function touchSessionActivity() {
  if (typeof window === 'undefined') return null;
  const raw = window.localStorage.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    const session = JSON.parse(raw);
    const updated = { ...session, lastActivityAt: Date.now() };
    persistSession(updated);
    return updated.lastActivityAt;
  } catch {
    return null;
  }
}

export async function signInWithPortal({ email, password, portal }) {
  if (!firebaseConfigured) throw new Error(firebaseConfigMessage);
  try {
    const credential = await signInWithEmailAndPassword(firebaseAuth, email.trim(), password);
    if (!credential.user.emailVerified) {
      await sendEmailVerification(credential.user);
      await firebaseAuth.signOut();
      return { requiresEmailVerification: true, email: credential.user.email || email.trim() };
    }
    const profile = await loadUserProfile(credential.user.uid, await credential.user.getIdToken());
    validateProfile(profile, portal);
    const runtimeConfig = await loadRuntimeConfig(await credential.user.getIdToken());
    validateRuntime(profile, runtimeConfig);

    if (runtimeConfig.requireTwoFactor && multiFactor(credential.user).enrolledFactors.length === 0) {
      pendingPhoneEnrollment = { user: credential.user, profile, runtimeConfig, portal };
      const phoneNumber = profile.phoneNumber || profile.phone || credential.user.phoneNumber;
      if (!phoneNumber) {
        throw new Error('No phone number is saved on this staff profile. Ask an administrator to add the phone number before enrolling SMS verification.');
      }
      await beginPhoneEnrollment();
      return { requiresPhoneEnrollment: true, phoneHint: maskPhoneNumber(phoneNumber) };
    }

    return await finishAuthenticatedSignIn(credential.user, profile, runtimeConfig, portal);
  } catch (error) {
    if (error.code === 'auth/multi-factor-auth-required') {
      const resolver = getMultiFactorResolver(firebaseAuth, error);
      const phoneHint = resolver.hints.find((hint) => hint.factorId === PhoneMultiFactorGenerator.FACTOR_ID);
      const totpHint = resolver.hints.find((hint) => hint.factorId === TotpMultiFactorGenerator.FACTOR_ID);
      pendingMfaResolver = resolver;
      pendingMfaPortal = portal;
      pendingMfaHint = phoneHint || totpHint;
      if (phoneHint) return { requiresPhoneChallenge: true, phoneHint: phoneHint.phoneNumber || '' };
      if (totpHint) return { requiresTotpChallenge: true };
      throw new Error('This account has a second factor that this sign-in screen does not support.');
    }
    pendingPhoneEnrollment = null;
    pendingPhoneVerificationId = '';
    if (firebaseAuth.currentUser) await firebaseAuth.signOut();
    if (error.code) throw new Error(firebaseErrorMessage(String(error.code).replace('auth/', '').toUpperCase()));
    throw error;
  }
}

async function finishAuthenticatedSignIn(user, profile, runtimeConfig, portal) {
  try {
    const authData = await authDataFromUser(user);
    const session = normalizeSession(authData, profile, runtimeConfig, portal);
    persistSession(session);
    await firebaseAuth.signOut();
    return session;
  } catch (error) {
    clearSession();
    if (firebaseAuth.currentUser) await firebaseAuth.signOut();
    throw error;
  }
}

function getPhoneRecaptchaVerifier() {
  if (!firebaseAuth) throw new Error(firebaseConfigMessage);
  clearPhoneRecaptchaVerifier();
  phoneRecaptchaVerifier = new RecaptchaVerifier(firebaseAuth, 'cfcd-phone-recaptcha', { size: 'normal' });
  return phoneRecaptchaVerifier;
}

function clearPhoneRecaptchaVerifier() {
  const verifier = phoneRecaptchaVerifier;
  phoneRecaptchaVerifier = null;
  if (verifier) {
    try {
      verifier.clear();
    } catch {
      // A failed/stale verifier should not prevent a fresh sign-in attempt.
    }
  }
}

export async function beginPhoneEnrollment() {
  const pending = pendingPhoneEnrollment;
  const user = pending?.user || firebaseAuth?.currentUser;
  if (!user) throw new Error('Your sign-in has expired. Enter your password again.');
  const phoneNumber = pending?.profile?.phoneNumber || pending?.profile?.phone || user.phoneNumber;
  if (!phoneNumber) throw new Error('No phone number is saved on this staff profile. Ask an administrator to add it before enrolling SMS verification.');
  try {
    const session = await multiFactor(user).getSession();
    const provider = new PhoneAuthProvider(firebaseAuth);
    pendingPhoneVerificationId = await provider.verifyPhoneNumber({ phoneNumber: cleanPhoneNumber(phoneNumber), session }, getPhoneRecaptchaVerifier());
  } catch (error) {
    clearPhoneRecaptchaVerifier();
    throw new Error(phoneErrorMessage(error));
  }
}

function cleanPhoneNumber(phoneNumber) {
  return String(phoneNumber || '').trim().replace(/[\s().-]/g, '');
}

function maskPhoneNumber(phoneNumber) {
  const clean = cleanPhoneNumber(phoneNumber);
  return clean.length < 5 ? 'your saved phone' : `${clean.slice(0, -4).replace(/\d/g, '•')}${clean.slice(-4)}`;
}

export async function finishPhoneEnrollment(code) {
  const pending = pendingPhoneEnrollment;
  const user = pending?.user || firebaseAuth?.currentUser;
  if (!user || !pendingPhoneVerificationId) throw new Error('The SMS request expired. Sign in again to send a fresh code to the saved phone number.');
  try {
    const credential = PhoneAuthProvider.credential(pendingPhoneVerificationId, code.trim());
    const assertion = PhoneMultiFactorGenerator.assertion(credential);
    await multiFactor(user).enroll(assertion, 'Mobile phone');
    pendingPhoneEnrollment = null;
    pendingPhoneVerificationId = '';
    return await finishAuthenticatedSignIn(user, pending.profile, pending.runtimeConfig, pending.portal);
  } catch (error) {
    clearPhoneRecaptchaVerifier();
    throw new Error(phoneErrorMessage(error));
  }
}

export async function beginPhoneMfaChallenge() {
  if (!pendingMfaResolver || !pendingMfaHint || pendingMfaHint.factorId !== PhoneMultiFactorGenerator.FACTOR_ID) {
    throw new Error('Your SMS sign-in challenge expired. Enter your password again.');
  }
  try {
    const provider = new PhoneAuthProvider(firebaseAuth);
    pendingPhoneVerificationId = await provider.verifyPhoneNumber({
      multiFactorHint: pendingMfaHint,
      session: pendingMfaResolver.session,
    }, getPhoneRecaptchaVerifier());
  } catch (error) {
    clearPhoneRecaptchaVerifier();
    throw new Error(phoneErrorMessage(error));
  }
}

export async function finishPhoneMfaSignIn(code) {
  if (!pendingMfaResolver || !pendingPhoneVerificationId) throw new Error('Your SMS sign-in challenge expired. Enter your password again.');
  try {
    const credential = PhoneAuthProvider.credential(pendingPhoneVerificationId, code.trim());
    const result = await pendingMfaResolver.resolveSignIn(PhoneMultiFactorGenerator.assertion(credential));
    const authData = await authDataFromUser(result.user);
    const profile = await loadUserProfile(authData.localId, authData.idToken);
    validateProfile(profile, pendingMfaPortal);
    const runtimeConfig = await loadRuntimeConfig(authData.idToken);
    validateRuntime(profile, runtimeConfig);
    const session = normalizeSession(authData, profile, runtimeConfig, pendingMfaPortal);
    persistSession(session);
    await firebaseAuth.signOut();
    pendingMfaResolver = null;
    pendingMfaHint = null;
    pendingPhoneVerificationId = '';
    return session;
  } catch (error) {
    throw new Error(phoneErrorMessage(error));
  }
}

export async function finishTotpMfaSignIn(code) {
  if (!pendingMfaResolver || pendingMfaHint?.factorId !== TotpMultiFactorGenerator.FACTOR_ID) {
    throw new Error('Your authenticator sign-in challenge expired. Enter your password again.');
  }
  try {
    const assertion = TotpMultiFactorGenerator.assertionForSignIn(pendingMfaHint.uid, code.trim());
    const result = await pendingMfaResolver.resolveSignIn(assertion);
    const authData = await authDataFromUser(result.user);
    const profile = await loadUserProfile(authData.localId, authData.idToken);
    validateProfile(profile, pendingMfaPortal);
    const runtimeConfig = await loadRuntimeConfig(authData.idToken);
    validateRuntime(profile, runtimeConfig);
    const session = normalizeSession(authData, profile, runtimeConfig, pendingMfaPortal);
    persistSession(session);
    await firebaseAuth.signOut();
    pendingMfaResolver = null;
    pendingMfaHint = null;
    return session;
  } catch (error) {
    throw new Error(error.code === 'auth/invalid-verification-code' ? 'That authenticator code is incorrect. Try the current six-digit code.' : error.message || 'Unable to verify authenticator code.');
  }
}

export async function cancelPhoneMfaFlow() {
  pendingPhoneEnrollment = null;
  pendingPhoneVerificationId = '';
  pendingMfaResolver = null;
  pendingMfaHint = null;
  clearPhoneRecaptchaVerifier();
  if (firebaseAuth?.currentUser) await firebaseAuth.signOut();
}

function phoneErrorMessage(error) {
  const messages = {
    'auth/invalid-verification-code': 'That SMS code is incorrect or expired. Check the latest message and try again.',
    'auth/code-expired': 'That SMS code has expired. Request a new code.',
    'auth/invalid-phone-number': 'Enter a valid phone number in international format, such as +18765551234.',
    'auth/too-many-requests': 'Too many SMS attempts. Wait a while before trying again.',
    'auth/quota-exceeded': 'Firebase has reached its SMS quota for now. Use a configured test phone number or try again later.',
    'auth/operation-not-allowed': 'Firebase rejected the SMS request. This project needs a Cloud Billing account linked to send real SMS. Link billing, then retry; if the error remains, verify the Phone and SMS MFA providers are enabled.',
    'auth/billing-not-enabled': 'Firebase requires a Cloud Billing account linked to this project to send real SMS verification codes. Link billing, then retry.',
    'auth/network-request-failed': 'The browser could not reach Firebase Auth while requesting the code. Check your internet connection and reload. If you are online, temporarily disable VPN or ad/privacy extensions for this page and retry. For a Firebase test number, enter its configured code; no text is sent.',
    'auth/unauthorized-domain': 'This app domain is not authorized in Firebase Authentication settings.',
    'auth/captcha-check-failed': 'reCAPTCHA verification failed. Try the phone request again.',
    'auth/second-factor-already-in-use': 'That phone number is already enrolled on this account.',
  };
  return messages[error?.code] || (error?.code ? `SMS verification failed (${error.code}): ${error.message || 'Try again.'}` : error?.message || 'Unable to verify the phone number. Try again.');
}

async function refreshSession(saved) {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: saved.refreshToken,
  });
  const response = await fetch(tokenUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const authData = await readJson(response);
  if (!response.ok) throw new Error('Your session has expired. Please sign in again.');
  const profile = await loadUserProfile(authData.user_id, authData.access_token);
  validateProfile(profile, profile.portal);
  const runtimeConfig = await loadRuntimeConfig(authData.access_token);
  validateRuntime(profile, runtimeConfig);
  const refreshed = normalizeSession(authData, profile, runtimeConfig, profile.portal, saved.lastActivityAt || Date.now());
  persistSession(refreshed);
  return refreshed;
}

export async function restoreSession() {
  if (!firebaseConfigured || typeof window === 'undefined') return null;
  const raw = window.localStorage.getItem(SESSION_KEY);
  if (!raw) return null;

  try {
    const saved = JSON.parse(raw);
    if (!saved?.refreshToken || sessionIdleExpired(saved)) {
      clearSession();
      return null;
    }

    if (saved.idToken && saved.expiresAt > Date.now() + 30_000) {
      const profile = await loadUserProfile(saved.uid, saved.idToken);
      validateProfile(profile, profile.portal);
      const runtimeConfig = await loadRuntimeConfig(saved.idToken);
      validateRuntime(profile, runtimeConfig);
      const current = {
        ...saved,
        ...profile,
        name: profile.name || saved.name,
        portal: profile.portal,
        runtimeConfig,
        lastActivityAt: saved.lastActivityAt || Date.now(),
      };
      persistSession(current);
      return current;
    }

    return await refreshSession(saved);
  } catch {
    clearSession();
    return null;
  }
}

export async function signOutUser() {
  if (firebaseAuth) await firebaseAuth.signOut();
  clearSession();
}
