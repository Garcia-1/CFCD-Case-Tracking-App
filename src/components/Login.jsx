import React, { useState } from 'react';
import cfcdLogo from '../assets/CFCD-logo.jpg';
import courtBackground from '../assets/court-portal-background.webp';
import cfcdBackground from '../assets/CFCD-portal-background.jpg';
import { firebaseConfigured, firebaseConfigMessage } from '../firebase';
import {
  beginPhoneMfaChallenge,
  cancelPhoneMfaFlow,
  finishPhoneEnrollment,
  finishPhoneMfaSignIn,
  finishTotpMfaSignIn,
  signInWithPortal,
} from '../services/authService';
import './Login.css';

/**
 * Prototype/demo credentials. Authentication is performed by Firebase;
 * these values only populate the form for controlled demonstrations.
 * Set VITE_ENABLE_DEMO_ACCOUNTS=false before a production deployment.
 */
export const DEMO_ACCOUNTS = [
  {
    name: 'CFCD Analyst',
    description: 'Case examination and analysis',
    portal: 'cfcd',
    username: 'analyst@cfcd.demo',
    password: 'AnalystDemo123!',
  },
  {
    name: 'CFCD Supervisor',
    description: 'Workload and case oversight',
    portal: 'cfcd',
    username: 'supervisor@cfcd.demo',
    password: 'SupervisorDemo123!',
  },
  {
    name: 'Court User',
    description: 'Authorised case-status monitoring',
    portal: 'court',
    username: 'court@cfcd.demo',
    password: 'CourtDemo123!',
  },
  {
    name: 'Administrator',
    description: 'System and account management',
    portal: 'admin',
    username: 'morris.kadian@yahoo.com',
    password: 'AdminDemo123!',
  },
];

const PORTALS = [
  { id: 'cfcd', label: 'CFCD' },
  { id: 'court', label: 'Court' },
];

const SHOW_DEMO_ACCOUNTS = import.meta.env.VITE_ENABLE_DEMO_ACCOUNTS !== 'false';

export default function Login({ onLogin, initialError = '' }) {
  const [role, setRole] = useState('court');
  const [id, setId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [showActivation, setShowActivation] = useState(false);
  const [phoneStep, setPhoneStep] = useState('');
  const [smsCode, setSmsCode] = useState('');
  const [phoneHint, setPhoneHint] = useState('');
  const [totpRequired, setTotpRequired] = useState(false);
  const [totpCode, setTotpCode] = useState('');

  React.useEffect(() => {
    if (initialError) setFeedback({ type: 'error', message: initialError });
  }, [initialError]);

  const getIdPlaceholder = () => {
    if (role === 'cfcd') return 'CFCD email address';
    return 'Court email address';
  };

  const choosePortal = (portal) => {
    setRole(portal);
    setFeedback(null);
  };

  const useDemoAccount = (account) => {
    setRole(account.portal === 'admin' ? 'cfcd' : account.portal);
    setId(account.username);
    setPassword(account.password);
    setShowPassword(false);
    setFeedback(null);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setFeedback(null);
    setSubmitting(true);

    try {
      if (phoneStep === 'enroll-code') {
        const session = await finishPhoneEnrollment(smsCode);
        onLogin(session);
        return;
      }
      if (phoneStep === 'challenge-code') {
        const session = await finishPhoneMfaSignIn(smsCode);
        onLogin(session);
        return;
      }
      if (totpRequired) {
        const session = await finishTotpMfaSignIn(totpCode);
        onLogin(session);
        return;
      }

      const result = await signInWithPortal({ email: id.trim(), password, portal: role });
      if (result?.requiresEmailVerification) {
        setFeedback({ type: 'success', message: `Email verification is required before SMS setup. Firebase accepted a verification email request for ${result.email}. Open that email, then return here and sign in again. The CAPTCHA is expected when Firebase sends the SMS code.` });
        return;
      }
      if (result?.requiresPhoneEnrollment) {
        setPhoneHint(result.phoneHint);
        setPhoneStep('enroll-code');
        setFeedback({ type: 'success', message: `Enter the code for ${result.phoneHint || 'the phone saved on your staff profile'}. For a Firebase test number, use the code configured in Firebase; no text is sent.` });
        return;
      }
      if (result?.requiresPhoneChallenge) {
        setPhoneHint(result.phoneHint);
        await beginPhoneMfaChallenge();
        setPhoneStep('challenge-code');
        setFeedback({ type: 'success', message: `Enter the verification code for ${result.phoneHint || 'your enrolled phone'}. For a Firebase test number, use its configured code; no text is sent.` });
        return;
      }
      if (result?.requiresTotpChallenge) {
        setTotpRequired(true);
        setFeedback({ type: 'success', message: 'Enter the current six-digit code from your authenticator app.' });
        return;
      }
      onLogin(result);
    } catch (error) {
      setFeedback({
        type: 'error',
        message: error instanceof Error ? error.message : 'Unable to sign in. Try again.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <main className="cfcd-login-page">
        <aside className="cfcd-login-side">
          <header className="cfcd-login-brand">
            <img className="cfcd-login-logo" src={cfcdLogo} alt="CFCD emblem" />
            <div>
              <h2>CFCD Case Tracking System</h2>
              <p>Communication Forensics &amp; Cybercrime Division</p>
            </div>
          </header>

          <section className="cfcd-login-message" aria-label="System introduction">
            <p className="cfcd-login-kicker">Secure case visibility</p>
            <h1>Track every CFCD case from referral to completion.</h1>
            <p>
              One shared record for CFCD personnel, the courts, and administrators,
              with live completion status and turnaround time on every referred case.
            </p>
          </section>

          <footer className="cfcd-login-side-footer">
            <span className="cfcd-login-lock" aria-hidden="true">✓</span>
            <span>Authorized personnel only. All activities are logged.</span>
          </footer>
        </aside>

        <section className="cfcd-login-main" style={{ '--portal-background': `url(${role === 'court' ? courtBackground : cfcdBackground})` }}>
          <div className="cfcd-login-content">
            <header className="cfcd-login-heading">
              <div className="cfcd-login-secure"><span className="cfcd-login-secure-dot" /> CFCD secure access</div>
              <h1>Sign in</h1>
              <p>{phoneStep || totpRequired ? 'Complete the second-factor check to continue.' : 'Choose your portal and enter your Firebase account credentials.'}</p>
            </header>

            {!firebaseConfigured && (
              <div className="cfcd-login-feedback error" role="status">
                {firebaseConfigMessage}
              </div>
            )}

            <form className="cfcd-login-form" onSubmit={handleSubmit}>
              <label className="cfcd-login-field-label" id="portal-label">Choose your portal</label>
              <div className="cfcd-portal-tabs" role="group" aria-labelledby="portal-label">
                {PORTALS.map((portal) => (
                  <button
                    className={`cfcd-portal-tab${role === portal.id ? ' is-selected' : ''}`}
                    type="button"
                    key={portal.id}
                    aria-pressed={role === portal.id}
                    onClick={() => choosePortal(portal.id)}
                    disabled={submitting}
                  >
                    {portal.label}
                  </button>
                ))}
              </div>

              <div id="cfcd-phone-recaptcha" className="cfcd-phone-recaptcha" />

              {!phoneStep && !totpRequired && <>
              <div className="cfcd-login-field">
                <label className="cfcd-login-field-label" htmlFor="cfcd-login-id">Email address</label>
                <input
                  className="cfcd-login-input"
                  id="cfcd-login-id"
                  name="username"
                  type="email"
                  autoComplete="username"
                  placeholder={getIdPlaceholder()}
                  value={id}
                  onChange={(event) => { setId(event.target.value); setFeedback(null); }}
                  disabled={submitting}
                  required
                />
              </div>

              <div className="cfcd-login-field">
                <label className="cfcd-login-field-label" htmlFor="cfcd-login-password">Password</label>
                <div className="cfcd-login-input-wrap">
                  <input
                    className="cfcd-login-input has-toggle"
                    id="cfcd-login-password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="Enter your password"
                    value={password}
                    onChange={(event) => { setPassword(event.target.value); setFeedback(null); }}
                    disabled={submitting}
                    required
                  />
                  <button
                    className="cfcd-show-password"
                    type="button"
                    onClick={() => setShowPassword((visible) => !visible)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    disabled={submitting}
                  >
                    {showPassword ? 'Hide' : 'Show'}
                  </button>
                </div>
              </div>
              </>}
              {(phoneStep === 'enroll-code' || phoneStep === 'challenge-code') && <div className="cfcd-login-field">
                <label className="cfcd-login-field-label" htmlFor="cfcd-sms-code">Verification code</label>
                {phoneHint && <p className="cfcd-login-mfa-hint">Phone: {phoneHint}. Test numbers use the fixed code configured in Firebase; they do not receive a text.</p>}
                <input className="cfcd-login-input" id="cfcd-sms-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={smsCode} onChange={event => { setSmsCode(event.target.value.replace(/\D/g, '').slice(0, 6)); setFeedback(null); }} required />
              </div>}
              {totpRequired && <div className="cfcd-login-field"><label className="cfcd-login-field-label" htmlFor="cfcd-totp-code">Authenticator code</label><p className="cfcd-login-mfa-hint">Enter the current six-digit code from your authenticator app.</p><input className="cfcd-login-input" id="cfcd-totp-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={totpCode} onChange={event => setTotpCode(event.target.value.replace(/\D/g, '').slice(0, 6))} required /></div>}

              <button className="cfcd-signin-button" type="submit" disabled={submitting || !firebaseConfigured || ((phoneStep === 'enroll-code' || phoneStep === 'challenge-code') && smsCode.length !== 6) || (totpRequired && totpCode.length !== 6)}>
                {submitting ? (phoneStep ? 'Verifying…' : 'Signing in…') : phoneStep === 'enroll-code' || phoneStep === 'challenge-code' || totpRequired ? 'Verify and continue' : 'Sign in'} {!submitting && <span aria-hidden="true">→</span>}
              </button>
              {(phoneStep || totpRequired) && <button className="cfcd-activate-link" type="button" onClick={async () => { await cancelPhoneMfaFlow(); setPhoneStep(''); setSmsCode(''); setTotpRequired(false); setTotpCode(''); setFeedback(null); }} disabled={submitting}>Start over</button>}

              {feedback && (
                <div className={`cfcd-login-feedback ${feedback.type}`} role="status" aria-live="polite">
                  {feedback.message}
                </div>
              )}
            </form>

            {SHOW_DEMO_ACCOUNTS && (
              <section className="cfcd-demo-section" aria-labelledby="demo-heading">
                <div className="cfcd-demo-heading">
                  <h2 id="demo-heading">Demo accounts</h2>
                  <span>Firebase-backed prototype testing</span>
                </div>
                <div className="cfcd-demo-grid">
                  {DEMO_ACCOUNTS.map((account) => (
                    <article className="cfcd-demo-card" key={account.username}>
                      <div className="cfcd-demo-card-top">
                        <strong>{account.name}</strong>
                        <span className="cfcd-demo-badge">{account.portal === 'cfcd' ? 'CFCD' : account.portal === 'court' ? 'Court' : 'Admin'}</span>
                      </div>
                      <p className="cfcd-demo-description">{account.description}</p>
                      <p className="cfcd-demo-credential"><b>User:</b> {account.username}</p>
                      <p className="cfcd-demo-credential"><b>Password:</b> {account.password}</p>
                      <button className="cfcd-demo-use" type="button" onClick={() => useDemoAccount(account)} disabled={submitting}>
                        Use this account →
                      </button>
                    </article>
                  ))}
                </div>
                <p className="cfcd-demo-note">
                  These are test-only Firebase accounts created by the included seed script. Disable demo accounts before production deployment and never place real passwords in source code.
                </p>
              </section>
            )}

            <section className="cfcd-login-access-note"><strong>Need access to the system?</strong><p>Account activation requires an administrator invitation and approval.</p><button type="button" className="cfcd-activate-link" onClick={()=>setShowActivation(true)}>Activate account</button></section>

            <p className="cfcd-login-bottom-note">CFCD Case Tracking System · Access is limited to authorised users.</p>
          </div>
        </section>
      </main>
      {showActivation&&<div className="cfcd-activation-overlay" onMouseDown={event=>{if(event.target===event.currentTarget)setShowActivation(false)}}><section className="cfcd-activation-dialog" role="dialog" aria-modal="true" aria-labelledby="activation-title"><button className="cfcd-activation-close" type="button" aria-label="Close" onClick={()=>setShowActivation(false)}>×</button><h2 id="activation-title">Account activation</h2><p>Activation is handled by the system administrator. Contact your supervisor or administrator for an invitation and account approval.</p><p className="cfcd-activation-notice">When two-factor authentication is required, sign in with your password and follow the prompts to enroll a mobile phone. Keep access to that number so you can receive sign-in codes.</p><button className="cfcd-signin-button" type="button" onClick={()=>setShowActivation(false)}>Return to sign in</button></section></div>}
    </>
  );
}
