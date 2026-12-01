import { useState } from 'react';
import type { BrowserState, LiveSystemStatus } from '../../shared/types.js';

type PillTone = 'idle' | 'busy' | 'attention' | 'off';

const PILL_BY_STATE: Record<BrowserState, { label: string; tone: PillTone; pulse: boolean; resume: boolean }> = {
  closed: { label: 'Kapalı', tone: 'off', pulse: false, resume: false },
  idle: { label: 'Hazır', tone: 'idle', pulse: false, resume: false },
  busy: { label: 'Tarama Yapıyor', tone: 'busy', pulse: false, resume: false },
  waiting_for_user_login: { label: 'Giriş / Doğrulama Bekleniyor', tone: 'attention', pulse: true, resume: true },
  waiting_form_review: { label: 'Form Kontrolü Bekleniyor', tone: 'attention', pulse: false, resume: false },
};

interface TopStatusBarProps {
  status: LiveSystemStatus | null;
  onResumeLogin: () => void | Promise<void>;
  onOpenBrowser: () => void | Promise<void>;
}

export function TopStatusBar({ status, onResumeLogin, onOpenBrowser }: TopStatusBarProps) {
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);

  const state: BrowserState = status?.browserState ?? 'closed';
  const pill = PILL_BY_STATE[state];
  const rpmUsed = status?.rpmUsed ?? 0;
  const rpmLimit = status?.rpmLimit ?? 0;
  const queued = status?.geminiQueued ?? 0;
  const rateLimited = status?.rateLimited ?? false;

  const handleOpen = (): void => {
    setOpening(true);
    setOpenError(null);
    Promise.resolve(onOpenBrowser()).then(
      () => setOpening(false),
      (error: unknown) => {
        setOpening(false);
        setOpenError(error instanceof Error ? error.message : String(error));
      },
    );
  };

  // Same busy/error treatment as handleOpen so a failed resume is visible
  // instead of vanishing into a rejected promise.
  const handleResumeLogin = (): void => {
    setResuming(true);
    setResumeError(null);
    Promise.resolve(onResumeLogin()).then(
      () => setResuming(false),
      (error: unknown) => {
        setResuming(false);
        setResumeError(error instanceof Error ? error.message : String(error));
      },
    );
  };

  return (
    <header className="topbar">
      <span className="topbar-brand">Job Hunter</span>
      <span className="browser-pill" title={status?.browserMessage || undefined}>
        <span className={`dot dot--${pill.tone}${pill.pulse ? ' dot--pulse' : ''}`} />
        {pill.label}
      </span>
      {pill.resume && (
        <button type="button" className="btn btn-primary btn-compact" onClick={handleResumeLogin} disabled={resuming}>
          {resuming ? 'Devam Ediliyor…' : 'Giriş Yaptım, Devam Et'}
        </button>
      )}
      {resumeError && <span className="topbar-error" role="alert">{resumeError}</span>}
      {status?.activeScan && <span className="topbar-scan">Aktif tarama: {status.activeScan}</span>}
      <span className={`topbar-rpm${rateLimited ? ' is-limited' : ''}`}>
        Gemini Kota: {rpmUsed} / {rpmLimit} RPM
        {queued > 0 ? ` · Kuyruk: ${queued}` : ''}
      </span>
      <button type="button" className="btn btn-quiet btn-compact" onClick={handleOpen} disabled={opening}>
        {opening ? 'Açılıyor…' : 'Playwright Penceresini Aç'}
      </button>
      {openError && <span className="topbar-error" role="alert">{openError}</span>}
      {status?.quotaWarning && <div className="quota-strip">{status.quotaWarning}</div>}
    </header>
  );
}
