import { useEffect, useState } from 'react';
import type { AppSettings } from '../../shared/types.js';
import type { SmtpTestResult } from '../api/client.js';

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

interface Feedback {
  kind: 'ok' | 'error';
  text: string;
}

interface SettingsPromptsViewProps {
  settings: AppSettings | null;
  onSaveSettings: (patch: Partial<AppSettings>) => Promise<AppSettings> | AppSettings;
  onTestSmtp: () => Promise<SmtpTestResult> | SmtpTestResult;
  onRetryUnevaluated: () => Promise<{ requeued: number }> | { requeued: number };
}

export function SettingsPromptsView({ settings, onSaveSettings, onTestSmtp, onRetryUnevaluated }: SettingsPromptsViewProps) {
  const [form, setForm] = useState<AppSettings | null>(settings);
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<Feedback | null>(null);
  const [smtpBusy, setSmtpBusy] = useState(false);
  const [smtpFeedback, setSmtpFeedback] = useState<Feedback | null>(null);
  const [retryBusy, setRetryBusy] = useState(false);
  const [retryFeedback, setRetryFeedback] = useState<Feedback | null>(null);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  if (!form) {
    return (
      <div className="view">
        <div className="view-inner">
          <h1 className="view-title">Promptlar &amp; Ayarlar</h1>
          <p className="field-hint">Ayarlar yükleniyor</p>
        </div>
      </div>
    );
  }

  const save = (): void => {
    if (saveBusy) return;
    const geminiModel = form.geminiModel.trim();
    if (geminiModel.length === 0) {
      setSaveFeedback({ kind: 'error', text: 'Model adı zorunludur' });
      return;
    }
    const rpmLimit = form.rpmLimit;
    if (!Number.isInteger(rpmLimit) || rpmLimit < 1) {
      setSaveFeedback({ kind: 'error', text: 'Dakika başına istek sınırı 1 veya üzeri bir tam sayı olmalıdır' });
      return;
    }
    const minScoreThreshold = form.minScoreThreshold;
    if (!Number.isFinite(minScoreThreshold) || minScoreThreshold < 0 || minScoreThreshold > 100) {
      setSaveFeedback({ kind: 'error', text: 'Minimum uyum puanı 0-100 arasında olmalıdır' });
      return;
    }
    const smtpPort = form.smtpPort;
    if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
      setSaveFeedback({ kind: 'error', text: 'SMTP portu 1-65535 arasında olmalıdır' });
      return;
    }
    const patch: Partial<AppSettings> = {
      geminiApiKey: form.geminiApiKey.trim(),
      geminiModel,
      rpmLimit,
      minScoreThreshold,
      jobPrompt: form.jobPrompt,
      teknokentPrompt: form.teknokentPrompt,
      smtpHost: form.smtpHost.trim(),
      smtpPort,
      smtpUser: form.smtpUser.trim(),
      smtpPass: form.smtpPass,
      senderName: form.senderName.trim(),
    };
    setSaveBusy(true);
    setSaveFeedback(null);
    Promise.resolve(onSaveSettings(patch)).then(
      () => {
        setSaveBusy(false);
        setSaveFeedback({ kind: 'ok', text: 'Ayarlar kaydedildi' });
      },
      (error: unknown) => {
        setSaveBusy(false);
        setSaveFeedback({ kind: 'error', text: errorText(error) });
      },
    );
  };

  const testSmtp = (): void => {
    if (smtpBusy) return;
    setSmtpBusy(true);
    setSmtpFeedback(null);
    Promise.resolve(onTestSmtp()).then(
      (result) => {
        setSmtpBusy(false);
        setSmtpFeedback(
          result.ok
            ? { kind: 'ok', text: 'SMTP bağlantısı doğrulandı' }
            : { kind: 'error', text: result.message ?? 'Bağlantı testi başarısız' },
        );
      },
      (error: unknown) => {
        setSmtpBusy(false);
        setSmtpFeedback({ kind: 'error', text: errorText(error) });
      },
    );
  };

  const retry = (): void => {
    if (retryBusy) return;
    setRetryBusy(true);
    setRetryFeedback(null);
    Promise.resolve(onRetryUnevaluated()).then(
      (result) => {
        setRetryBusy(false);
        setRetryFeedback(
          result.requeued > 0
            ? { kind: 'ok', text: `${result.requeued} keşif yeniden değerlendirme kuyruğuna alındı` }
            : { kind: 'ok', text: 'Bekleyen keşif yok' },
        );
      },
      (error: unknown) => {
        setRetryBusy(false);
        setRetryFeedback({ kind: 'error', text: errorText(error) });
      },
    );
  };

  const setField = (key: keyof AppSettings, value: string): void => {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const setNumberField = (key: 'rpmLimit' | 'minScoreThreshold' | 'smtpPort', value: string): void => {
    const parsed = Number(value);
    setForm((prev) => (prev ? { ...prev, [key]: Number.isFinite(parsed) ? parsed : 0 } : prev));
  };

  return (
    <div className="view">
      <div className="view-inner">
        <h1 className="view-title">Promptlar &amp; Ayarlar</h1>

        <section className="form-section">
          <h2 className="form-section-title">Gemini</h2>
          <div className="field">
            <label className="field-label" htmlFor="settings-api-key">
              API anahtarı
            </label>
            <input
              id="settings-api-key"
              className="input"
              type="password"
              autoComplete="off"
              value={form.geminiApiKey}
              placeholder="ör. AIza…"
              onChange={(event) => setField('geminiApiKey', event.target.value)}
            />
          </div>
          <div className="field-row">
            <div className="field">
              <label className="field-label" htmlFor="settings-model">
                Model adı
              </label>
              <input
                id="settings-model"
                className="input"
                value={form.geminiModel}
                placeholder="gemini-3.5-flash-lite"
                onChange={(event) => setField('geminiModel', event.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="settings-rpm">
                Dakika başına istek sınırı (RPM)
              </label>
              <input
                id="settings-rpm"
                className="input"
                type="number"
                min={1}
                value={form.rpmLimit}
                onChange={(event) => setNumberField('rpmLimit', event.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="settings-threshold">
              Minimum uyum puanı (0-100)
            </label>
            <input
              id="settings-threshold"
              className="input"
              type="number"
              min={0}
              max={100}
              value={form.minScoreThreshold}
              onChange={(event) => setNumberField('minScoreThreshold', event.target.value)}
            />
          </div>
        </section>

        <section className="form-section">
          <h2 className="form-section-title">Promptlar</h2>
          <div className="field">
            <label className="field-label" htmlFor="settings-job-prompt">
              İlan değerlendirme promptu
            </label>
            <textarea
              id="settings-job-prompt"
              className="input textarea"
              rows={4}
              value={form.jobPrompt}
              onChange={(event) => setField('jobPrompt', event.target.value)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="settings-teknokent-prompt">
              Teknokent İK e-posta promptu
            </label>
            <textarea
              id="settings-teknokent-prompt"
              className="input textarea"
              rows={4}
              value={form.teknokentPrompt}
              onChange={(event) => setField('teknokentPrompt', event.target.value)}
            />
          </div>
        </section>

        <section className="form-section">
          <h2 className="form-section-title">SMTP</h2>
          <div className="field-row">
            <div className="field">
              <label className="field-label" htmlFor="settings-smtp-host">
                Sunucu
              </label>
              <input
                id="settings-smtp-host"
                className="input"
                value={form.smtpHost}
                placeholder="smtp.gmail.com"
                onChange={(event) => setField('smtpHost', event.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="settings-smtp-port">
                Port
              </label>
              <input
                id="settings-smtp-port"
                className="input"
                type="number"
                min={1}
                max={65535}
                value={form.smtpPort}
                onChange={(event) => setNumberField('smtpPort', event.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="settings-smtp-user">
              Kullanıcı adı
            </label>
            <input
              id="settings-smtp-user"
              className="input"
              value={form.smtpUser}
              placeholder="ör. adiniz@gmail.com"
              onChange={(event) => setField('smtpUser', event.target.value)}
            />
          </div>
          <div className="field-row">
            <div className="field">
              <label className="field-label" htmlFor="settings-smtp-pass">
                Uygulama şifresi
              </label>
              <input
                id="settings-smtp-pass"
                className="input"
                type="password"
                autoComplete="off"
                value={form.smtpPass}
                onChange={(event) => setField('smtpPass', event.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="settings-sender-name">
                Gönderici adı
              </label>
              <input
                id="settings-sender-name"
                className="input"
                value={form.senderName}
                placeholder="ör. Ada Yılmaz"
                onChange={(event) => setField('senderName', event.target.value)}
              />
            </div>
          </div>
          <div className="form-actions">
            <button type="button" className="btn btn-quiet" onClick={testSmtp} disabled={smtpBusy}>
              {smtpBusy ? 'Test ediliyor…' : 'SMTP Bağlantısını Test Et'}
            </button>
          </div>
          <p className="field-hint">Test kayıtlı ayarlarla yapılır; önce kaydedin</p>
          {smtpFeedback && (
            <p className={`feedback feedback-${smtpFeedback.kind}`} role="status">
              {smtpFeedback.text}
            </p>
          )}
        </section>

        <section className="form-section">
          <h2 className="form-section-title">Kota</h2>
          <p className="field-hint">
            Gemini günlük kotası tükendiyse değerlendirilemeyen keşifler bekler; anahtar değiştirip yeniden kuyruğa alabilirsiniz
          </p>
          <div className="form-actions">
            <button type="button" className="btn btn-quiet" onClick={retry} disabled={retryBusy}>
              {retryBusy ? 'Kuyruğa alınıyor…' : 'Bekleyen Keşifleri Yeniden Değerlendir'}
            </button>
          </div>
          {retryFeedback && (
            <p className={`feedback feedback-${retryFeedback.kind}`} role="status">
              {retryFeedback.text}
            </p>
          )}
        </section>

        <div className="form-actions form-actions-page">
          <button type="button" className="btn btn-primary" onClick={save} disabled={saveBusy}>
            {saveBusy ? 'Kaydediliyor…' : 'Ayarları Kaydet'}
          </button>
        </div>
        {saveFeedback && (
          <p className={`feedback feedback-${saveFeedback.kind}`} role="status">
            {saveFeedback.text}
          </p>
        )}
      </div>
    </div>
  );
}
