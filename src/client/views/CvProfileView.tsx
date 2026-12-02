import { useEffect, useState } from 'react';
import type { CandidateProfile, CvRecord } from '../../shared/types.js';

const EMPTY_PROFILE: CandidateProfile = {
  fullName: '',
  email: '',
  phone: '',
  city: '',
  linkedinUrl: '',
  githubUrl: '',
  workPreference: '',
  experienceYears: '',
  salaryExpectation: '',
  experienceSummary: '',
  notes: '',
  languages: '',
  militaryStatus: '',
  dealBreakers: '',
  starExamples: '',
};

const PROFILE_TEXT_FIELDS: { key: keyof CandidateProfile; label: string; placeholder?: string }[] = [
  { key: 'fullName', label: 'Ad Soyad', placeholder: 'ör. Ada Yılmaz' },
  { key: 'email', label: 'E-posta', placeholder: 'ör. ada@ornek.com' },
  { key: 'phone', label: 'Telefon', placeholder: 'ör. 0532 000 00 00' },
  { key: 'city', label: 'Şehir', placeholder: 'ör. Ankara' },
  { key: 'experienceYears', label: 'Deneyim Yılı', placeholder: 'ör. 6' },
  { key: 'salaryExpectation', label: 'Maaş Beklentisi', placeholder: 'ör. 95000 TL' },
  { key: 'workPreference', label: 'Çalışma Tercihi', placeholder: 'ör. Hibrit / Uzaktan' },
  { key: 'militaryStatus', label: 'Askerlik Durumu', placeholder: 'ör. Tamamlandı / Muaf / Tecilli' },
  { key: 'languages', label: 'Diller ve Seviyeleri', placeholder: 'ör. Türkçe (Anadil), İngilizce (C1)' },
  { key: 'dealBreakers', label: 'Kırmızı Çizgiler (Deal-breakers)', placeholder: 'ör. 5 gün ofis yok, vardiya yok' },
  { key: 'linkedinUrl', label: 'LinkedIn adresi', placeholder: 'https://linkedin.com/in/…' },
  { key: 'githubUrl', label: 'GitHub adresi', placeholder: 'https://github.com/…' },
];

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

interface Feedback {
  kind: 'ok' | 'error';
  text: string;
}

interface CvProfileViewProps {
  cvs: CvRecord[];
  profile: CandidateProfile | null;
  onUploadCv: (files: File[], label: string, isDefault: boolean) => Promise<unknown> | unknown;
  onDeleteCv: (id: number) => Promise<unknown> | unknown;
  onSaveProfile: (profile: CandidateProfile) => Promise<unknown> | unknown;
  onBootstrapProfile?: () => Promise<CandidateProfile> | CandidateProfile;
}

export function CvProfileView({
  cvs,
  profile,
  onUploadCv,
  onDeleteCv,
  onSaveProfile,
  onBootstrapProfile,
}: CvProfileViewProps) {
  const [label, setLabel] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadFeedback, setUploadFeedback] = useState<Feedback | null>(null);
  const [listFeedback, setListFeedback] = useState<Feedback | null>(null);
  const [preview, setPreview] = useState<CvRecord | null>(null);

  const [form, setForm] = useState<CandidateProfile>(profile ?? EMPTY_PROFILE);
  const [profileBusy, setProfileBusy] = useState(false);
  const [bootstrapBusy, setBootstrapBusy] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<Feedback | null>(null);

  useEffect(() => {
    if (profile) setForm({ ...EMPTY_PROFILE, ...profile });
  }, [profile]);

  useEffect(() => {
    if (!preview) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPreview(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [preview]);

  const upload = (): void => {
    if (uploadBusy || files.length === 0) return;
    setUploadBusy(true);
    setUploadFeedback(null);
    Promise.resolve(onUploadCv(files, label.trim(), isDefault)).then(
      () => {
        setUploadBusy(false);
        setUploadFeedback({ kind: 'ok', text: `${files.length} CV yüklendi` });
        setFiles([]);
        setLabel('');
        setIsDefault(false);
      },
      (error: unknown) => {
        setUploadBusy(false);
        setUploadFeedback({ kind: 'error', text: errorText(error) });
      },
    );
  };

  const removeCv = (cv: CvRecord): void => {
    if (!window.confirm(`"${cv.label}" silinsin mi? Bu işlem geri alınamaz.`)) return;
    Promise.resolve(onDeleteCv(cv.id)).then(
      () => {
        if (preview?.id === cv.id) setPreview(null);
      },
      (error: unknown) => setListFeedback({ kind: 'error', text: errorText(error) }),
    );
  };

  const bootstrapProfile = (): void => {
    if (!onBootstrapProfile || bootstrapBusy) return;
    setBootstrapBusy(true);
    setProfileFeedback(null);
    Promise.resolve(onBootstrapProfile()).then(
      (updated) => {
        setBootstrapBusy(false);
        setForm({ ...EMPTY_PROFILE, ...updated });
        setProfileFeedback({ kind: 'ok', text: "Yüklü CV'lerden profil ve STAR örnekleri dolduruldu" });
      },
      (error: unknown) => {
        setBootstrapBusy(false);
        setProfileFeedback({ kind: 'error', text: errorText(error) });
      },
    );
  };

  const saveProfile = (): void => {
    if (profileBusy) return;
    setProfileBusy(true);
    setProfileFeedback(null);
    Promise.resolve(onSaveProfile(form)).then(
      () => {
        setProfileBusy(false);
        setProfileFeedback({ kind: 'ok', text: 'Profil kaydedildi' });
      },
      (error: unknown) => {
        setProfileBusy(false);
        setProfileFeedback({ kind: 'error', text: errorText(error) });
      },
    );
  };

  return (
    <div className="view">
      <div className="view-inner">
        <h1 className="view-title">CV&apos;ler &amp; Profil</h1>
        <p className="view-subtitle">
          5 boyutlu puanlama, dil kapısı, terzi işi CV derleyici ve mülakat hazırlığı bu bilgileri gerçeklik kaynağı olarak kullanır
        </p>

        <section className="form-section">
          <h2 className="form-section-title">CV yükle</h2>
          <div className="field-row">
            <div className="field">
              <label className="field-label" htmlFor="cv-label">
                Etiket
              </label>
              <input
                id="cv-label"
                className="input"
                value={label}
                placeholder="ör. Backend CV"
                onChange={(event) => setLabel(event.target.value)}
              />
              <p className="field-hint">Etiket boşsa dosya adı kullanılır</p>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="cv-files">
                PDF dosyaları
              </label>
              <input
                id="cv-files"
                className="input input-file"
                type="file"
                accept="application/pdf"
                multiple
                onChange={(event) => setFiles(Array.from(event.target.files ?? []))}
              />
            </div>
          </div>
          <div className="field">
            <label className="checkbox-item">
              <input type="checkbox" checked={isDefault} onChange={(event) => setIsDefault(event.target.checked)} />
              Varsayılan CV yap
            </label>
          </div>
          <div className="form-actions">
            <button type="button" className="btn btn-primary" onClick={upload} disabled={uploadBusy || files.length === 0}>
              {uploadBusy ? 'Yükleniyor…' : 'Yükle'}
            </button>
          </div>
          {uploadFeedback && (
            <p className={`feedback feedback-${uploadFeedback.kind}`} role="status">
              {uploadFeedback.text}
            </p>
          )}
        </section>

        <section className="form-section">
          <h2 className="form-section-title">Yüklü CV&apos;ler</h2>
          {cvs.length === 0 ? (
            <p className="field-hint">Henüz CV yok; ilk CV&apos;yi yükleyin</p>
          ) : (
            <ul className="cv-list">
              {cvs.map((cv) => (
                <li key={cv.id} className="cv-row">
                  <span className="cv-row-main">
                    <span className="cv-row-label">
                      {cv.label}
                      {cv.isDefault && <span className="badge badge-easy cv-default">Varsayılan</span>}
                    </span>
                    <span className="cv-row-file">{cv.originalName}</span>
                  </span>
                  <span className="cv-row-date">{cv.createdAt.slice(0, 10)}</span>
                  <span className="cv-row-actions">
                    <button type="button" className="btn btn-quiet btn-compact" onClick={() => setPreview(cv)}>
                      Metni gör
                    </button>
                    <button type="button" className="btn btn-quiet-danger btn-compact" onClick={() => removeCv(cv)}>
                      Sil
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {listFeedback && (
            <p className={`feedback feedback-${listFeedback.kind}`} role="status">
              {listFeedback.text}
            </p>
          )}
        </section>

        <section className="form-section">
          <div className="section-head-row">
            <h2 className="form-section-title">Aday bilgi kartı</h2>
            {onBootstrapProfile && (
              <button
                type="button"
                className="btn btn-quiet btn-compact"
                onClick={bootstrapProfile}
                disabled={bootstrapBusy || cvs.length === 0}
              >
                {bootstrapBusy ? 'Çıkarılıyor…' : "CV'lerden Otomatik Doldur"}
              </button>
            )}
          </div>
          <div className="field-row">
            {PROFILE_TEXT_FIELDS.map((field) => (
              <div key={field.key} className="field">
                <label className="field-label" htmlFor={`profile-${field.key}`}>
                  {field.label}
                </label>
                <input
                  id={`profile-${field.key}`}
                  className="input"
                  value={form[field.key]}
                  placeholder={field.placeholder ?? ''}
                  onChange={(event) => setForm((prev) => ({ ...prev, [field.key]: event.target.value }))}
                />
              </div>
            ))}
          </div>
          <div className="field">
            <label className="field-label" htmlFor="profile-experienceSummary">
              Deneyim özeti
            </label>
            <textarea
              id="profile-experienceSummary"
              className="input textarea textarea-compact"
              rows={3}
              value={form.experienceSummary}
              onChange={(event) => setForm((prev) => ({ ...prev, experienceSummary: event.target.value }))}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="profile-starExamples">
              STAR başarı hikayeleri (mülakat hazırlığı için)
            </label>
            <textarea
              id="profile-starExamples"
              className="input textarea textarea-compact"
              rows={4}
              value={form.starExamples}
              placeholder="ör. S: Ödeme servisinde gecikme T: Kuyruk geçişi A: Go + Kafka R: %60 iyileşme"
              onChange={(event) => setForm((prev) => ({ ...prev, starExamples: event.target.value }))}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="profile-notes">
              Ek notlar
            </label>
            <textarea
              id="profile-notes"
              className="input textarea textarea-compact"
              rows={3}
              value={form.notes}
              onChange={(event) => setForm((prev) => ({ ...prev, notes: event.target.value }))}
            />
          </div>
          <div className="form-actions">
            <button type="button" className="btn btn-primary" onClick={saveProfile} disabled={profileBusy}>
              {profileBusy ? 'Kaydediliyor…' : 'Profili Kaydet'}
            </button>
          </div>
          {profileFeedback && (
            <p className={`feedback feedback-${profileFeedback.kind}`} role="status">
              {profileFeedback.text}
            </p>
          )}
        </section>
      </div>

      {preview && (
        <>
          <div className="drawer-backdrop" onClick={() => setPreview(null)} />
          <aside className="drawer" aria-label="CV metni">
            <div className="drawer-head">
              <span className="drawer-title">
                {preview.label}
                <span className="drawer-file">{preview.originalName}</span>
              </span>
              <button type="button" className="btn btn-quiet btn-compact" onClick={() => setPreview(null)}>
                Kapat
              </button>
            </div>
            <pre className="drawer-text">{preview.extractedText}</pre>
          </aside>
        </>
      )}
    </div>
  );
}
