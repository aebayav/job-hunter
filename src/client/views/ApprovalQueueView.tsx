import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { CvRecord, FitBreakdown, Opportunity, OpportunityStatus, OpportunityType } from '../../shared/types.js';
import { getTailoredCvPdfUrl } from '../api/client.js';

export interface OpportunityDraft {
  draftSubject: string;
  draftBody: string;
  selectedCvId: number | null;
  useTailoredCv?: boolean;
}

type QueueFilter = 'approval' | 'formReview' | 'lowMatch' | 'history';

const FILTERS: QueueFilter[] = ['approval', 'formReview', 'lowMatch', 'history'];

const FILTER_LABELS: Record<QueueFilter, string> = {
  approval: 'Onay Bekleyen',
  formReview: 'Form Kontrolü',
  lowMatch: 'Düşük Uyum',
  history: 'Tamamlanan / Geçmiş',
};

const FILTER_STATUSES: Record<QueueFilter, OpportunityStatus[]> = {
  approval: ['discovered', 'pending_approval', 'approved_executing', 'waiting_form_review', 'failed'],
  formReview: ['waiting_form_review'],
  lowMatch: ['below_threshold'],
  history: ['completed', 'rejected'],
};

const EMPTY_TEXT: Record<QueueFilter, { title: string; hint: string }> = {
  approval: {
    title: 'Onay bekleyen kayıt yok',
    hint: 'Tarama Başlat ekranından yeni ilanlar tarayın veya tekil ilan yapıştırın',
  },
  formReview: {
    title: 'Form kontrolü bekleyen başvuru yok',
    hint: 'Kolay başvurularda işverene özel soru çıkarsa burada duraklar',
  },
  lowMatch: {
    title: 'Düşük uyumlu kayıt yok',
    hint: 'Eşik puanın veya kırmızı çizgilerin altında kalan kayıtlar burada arşivlenir',
  },
  history: {
    title: 'Geçmiş kayıt yok',
    hint: 'Tamamlanan ve reddedilen işlemler burada listelenir',
  },
};

type PendingKind = 'approve' | 'reject' | 'confirm' | 'regen';

interface ApprovalQueueViewProps {
  opportunities: Opportunity[];
  cvs: CvRecord[];
  onSaveDraft: (id: number, draft: OpportunityDraft) => void | Promise<void>;
  onApprove: (id: number, draft: OpportunityDraft) => void | Promise<void>;
  onConfirmSubmit: (id: number) => void | Promise<void>;
  onReject: (id: number) => void | Promise<void>;
  onRegenerateCv?: (id: number) => void | Promise<unknown>;
  onOpenCoach?: (id: number) => void;
}

const isThenable = (value: unknown): value is Promise<unknown> =>
  typeof value === 'object' && value !== null && typeof (value as Promise<unknown>).then === 'function';

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function platformLabel(type: OpportunityType): string {
  if (type === 'job_linkedin') return 'LinkedIn';
  if (type === 'job_kariyernet') return 'Kariyer.net';
  if (type === 'job_youthall') return 'Youthall';
  if (type === 'manual_job') return 'Tekil İlan';
  return 'Teknokent';
}

const FIT_DIMS: { key: keyof Pick<FitBreakdown, 'technicalSkills' | 'experienceMatch' | 'workModeLocation' | 'languageGateScore' | 'trMarketFit'>; label: string }[] = [
  { key: 'technicalSkills', label: 'Teknik beceri' },
  { key: 'experienceMatch', label: 'Deneyim uyumu' },
  { key: 'workModeLocation', label: 'Çalışma & konum' },
  { key: 'languageGateScore', label: 'Dil kapısı' },
  { key: 'trMarketFit', label: 'Türkiye koşulları' },
];

function badgesFor(item: Opportunity): ReactNode[] {
  const badges: ReactNode[] = [];
  if (item.type === 'teknokent_email') {
    badges.push(
      <span key="mail" className={`badge ${item.emailType === 'hr' ? 'badge-hr' : 'badge-general'}`}>
        {item.emailType === 'hr' ? 'İK Maili' : 'Genel Mail'}
      </span>,
    );
  } else {
    badges.push(
      <span key="platform" className="badge badge-platform">
        {platformLabel(item.type)}
      </span>,
    );
    if (item.status === 'waiting_form_review') {
      badges.push(
        <span key="form" className="badge badge-form">
          Form Kontrolü Bekliyor
        </span>,
      );
    } else if (item.applyMode === 'easy_apply') {
      badges.push(
        <span key="apply" className="badge badge-easy">
          Kolay Başvuru
        </span>,
      );
    } else {
      badges.push(
        <span key="apply" className="badge badge-external">
          Harici Başvuru
        </span>,
      );
    }
  }
  if (item.tailoringStatus === 'ready') {
    badges.push(
      <span key="tailored" className="badge badge-easy">
        Terzi CV
      </span>,
    );
  }
  if (item.fitBreakdown?.languageGateStatus === 'flag') {
    badges.push(
      <span key="langflag" className="badge badge-form">
        Dil uyarısı
      </span>,
    );
  }
  if (item.status === 'approved_executing') {
    badges.push(
      <span key="executing" className="badge badge-muted">
        İşlem Sürüyor
      </span>,
    );
  }
  if (item.status === 'failed') {
    badges.push(
      <span key="failed" className="badge badge-danger">
        Başarısız
      </span>,
    );
  }
  if (item.status === 'discovered') {
    badges.push(
      <span key="discovered" className="badge badge-muted">
        Değerlendiriliyor
      </span>,
    );
  }
  return badges;
}

export function ApprovalQueueView({
  opportunities,
  cvs,
  onSaveDraft,
  onApprove,
  onConfirmSubmit,
  onReject,
  onRegenerateCv,
  onOpenCoach,
}: ApprovalQueueViewProps) {
  const [filter, setFilter] = useState<QueueFilter>('approval');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [edits, setEdits] = useState<Record<number, Partial<OpportunityDraft>>>({});
  const [pending, setPending] = useState<{ id: number; kind: PendingKind } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const counts = useMemo(() => {
    const result = { approval: 0, formReview: 0, lowMatch: 0, history: 0 } as Record<QueueFilter, number>;
    for (const item of opportunities) {
      for (const key of FILTERS) {
        if (FILTER_STATUSES[key].includes(item.status)) result[key] += 1;
      }
    }
    return result;
  }, [opportunities]);

  const visible = useMemo(
    () => opportunities.filter((item) => FILTER_STATUSES[filter].includes(item.status)),
    [opportunities, filter],
  );

  const current = visible.find((item) => item.id === selectedId) ?? visible[0] ?? null;

  const draft: OpportunityDraft | null = current
    ? {
        draftSubject: edits[current.id]?.draftSubject ?? current.draftSubject,
        draftBody: edits[current.id]?.draftBody ?? current.draftBody,
        selectedCvId: edits[current.id]?.selectedCvId ?? current.selectedCvId,
        useTailoredCv: edits[current.id]?.useTailoredCv ?? Boolean(current.useTailoredCv),
      }
    : null;

  const busy = current !== null && pending !== null && pending.id === current.id;
  const pendingKind = busy ? pending?.kind : undefined;
  const executing = current?.status === 'approved_executing';
  // Tailored CV (Drafter → Reviewer → PDF) is still being produced; approving
  // now would submit the unreviewed Step-1 draft with the raw CV mid-pipeline.
  const tailoringBusy = current?.tailoringStatus === 'generating';

  const editDraft = (id: number, patch: Partial<OpportunityDraft>): void => {
    setEdits((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  };

  const persistDraft = (payload: OpportunityDraft): void => {
    if (!current) return;
    Promise.resolve(onSaveDraft(current.id, payload)).catch((error: unknown) => {
      setActionError(errorText(error));
    });
  };

  const saveDraft = (): void => {
    if (!current || !draft) return;
    persistDraft(draft);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target && /^(input|textarea|select)$/i.test(target.tagName)) return;
      const key = event.key;
      const lower = key.toLowerCase();
      const delta = lower === 'j' || key === 'ArrowDown' ? 1 : lower === 'k' || key === 'ArrowUp' ? -1 : 0;
      if (delta === 0 || visible.length === 0) return;
      event.preventDefault();
      const index = current ? visible.findIndex((item) => item.id === current.id) : -1;
      const next = visible[Math.min(Math.max(index + delta, 0), visible.length - 1)];
      if (next) {
        setSelectedId(next.id);
        setActionError(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, current]);

  const runAction = (kind: PendingKind, fn: () => unknown): void => {
    if (!current) return;
    setActionError(null);
    setPending({ id: current.id, kind });
    let result: unknown;
    try {
      result = fn();
    } catch (error) {
      setPending(null);
      setActionError(errorText(error));
      return;
    }
    if (isThenable(result)) {
      void result.then(
        () => setPending(null),
        (error: unknown) => {
          setPending(null);
          setActionError(errorText(error));
        },
      );
    } else {
      setPending(null);
    }
  };

  const handleApprove = (): void => {
    if (!current || !draft) return;
    runAction('approve', () => onApprove(current.id, draft));
  };

  const handleConfirm = (): void => {
    if (!current) return;
    runAction('confirm', () => onConfirmSubmit(current.id));
  };

  const handleReject = (): void => {
    if (!current) return;
    runAction('reject', () => onReject(current.id));
  };

  const handleRegenerate = (): void => {
    if (!current || !onRegenerateCv) return;
    const id = current.id;
    runAction('regen', async () => {
      await onRegenerateCv(id);
      // The server regenerated the subject/body/CV fields; local draft edits now
      // shadow the fresh values (they would win in `draft` and even be written
      // back on approve), so drop them once regeneration has completed.
      setEdits((prev) => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
    });
  };

  const primaryLabel = (): string => {
    if (pendingKind === 'approve') return current?.type === 'teknokent_email' ? 'Gönderiliyor…' : 'Başvuruluyor…';
    if (pendingKind === 'confirm') return 'Tamamlanıyor…';
    if (current?.type === 'teknokent_email') return 'Onayla & Gönder';
    return 'Onayla & Başvur';
  };

  const guardWarnings = current?.guardWarnings ?? [];
  const fit = current?.fitBreakdown ?? null;
  const ats = current?.atsReport ?? null;
  const hasTailoredPdf = current?.tailoringStatus === 'ready' && Boolean(current?.tailoredCvPath);

  return (
    <div className="queue">
      <div className="queue-head">
        <h1 className="view-title">Onay Kuyruğu</h1>
      </div>
      <div className="queue-tabs" role="tablist" aria-label="Kuyruk filtreleri">
        {FILTERS.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={filter === key}
            className={`tab${filter === key ? ' is-active' : ''}`}
            onClick={() => {
              setFilter(key);
              setSelectedId(null);
              setActionError(null);
            }}
          >
            <span className="tab-label">{FILTER_LABELS[key]}</span>
            <span className="tab-count">{counts[key]}</span>
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <div className="queue-empty">
          <p className="queue-empty-title">{EMPTY_TEXT[filter].title}</p>
          <p className="queue-empty-hint">{EMPTY_TEXT[filter].hint}</p>
        </div>
      ) : (
        <div className="queue-split">
          <div className="queue-list" role="listbox" aria-label="Kayıt listesi">
            {visible.map((item) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={current?.id === item.id}
                className={`queue-row${current?.id === item.id ? ' is-selected' : ''}`}
                onClick={() => {
                  setSelectedId(item.id);
                  setActionError(null);
                }}
              >
                <span className="queue-row-main">
                  <span className="queue-row-title">{item.title}</span>
                  <span className="queue-row-meta">
                    {item.company}
                    {item.city ? ` · ${item.city}` : ''}
                  </span>
                </span>
                <span className="queue-row-side">
                  <span className="queue-row-score">{item.score ?? '—'}</span>
                  <span className="queue-row-badges">{badgesFor(item)}</span>
                </span>
              </button>
            ))}
          </div>

          {current && (
            <div className="queue-detail">
              <header className="detail-head">
                <div className="detail-head-main">
                  <h2 className="detail-title">{current.title}</h2>
                  <p className="detail-meta">
                    {current.company}
                    {current.city ? ` · ${current.city}` : ''}
                    {fit && ` · Dil: ${fit.detectedLanguage === 'en' ? 'İngilizce' : 'Türkçe'}`}
                  </p>
                  {current.recipientEmail && <p className="detail-recipient">Kime: {current.recipientEmail}</p>}
                  <div className="detail-links">
                    {current.sourceUrl.startsWith('http') && (
                      <a className="detail-link" href={current.sourceUrl} target="_blank" rel="noreferrer">
                        {current.type === 'teknokent_email' ? 'Firma sitesini aç' : 'İlanı aç'}
                      </a>
                    )}
                    {onOpenCoach && (
                      <button
                        type="button"
                        className="detail-link detail-link-btn"
                        onClick={() => onOpenCoach(current.id)}
                      >
                        Mülakata hazırlan
                      </button>
                    )}
                  </div>
                </div>
                <div className="detail-score">
                  <span className="detail-score-num">{current.score ?? '—'}</span>
                  <span className="detail-score-label">uyum puanı</span>
                </div>
              </header>

              {guardWarnings.length > 0 && (
                <div className="guard-banner" role="note">
                  <span className="guard-banner-title">Güvenlik kapısı:</span>{' '}
                  {guardWarnings.join(' · ')}
                </div>
              )}

              {fit && (
                <section className="detail-section">
                  <h3 className="detail-label">5 boyutlu uyum analizi</h3>
                  <div className="fit-grid">
                    {FIT_DIMS.map((dim) => {
                      const val = Math.max(0, Math.min(100, Math.round(fit[dim.key])));
                      return (
                        <div key={dim.key} className="fit-row">
                          <span className="fit-row-label">{dim.label}</span>
                          <span className="fit-bar-track">
                            <span className="fit-bar-fill" style={{ width: `${val}%` }} />
                          </span>
                          <span className="fit-row-num">{val}</span>
                        </div>
                      );
                    })}
                  </div>
                  {fit.languageGateStatus !== 'pass' && fit.languageGateNote && (
                    <p className="detail-subnote detail-subnote-warn">
                      Dil kapısı ({fit.languageGateStatus === 'flag' ? 'uyarı' : 'engel'}): {fit.languageGateNote}
                    </p>
                  )}
                  {fit.dealBreakerTriggered && fit.dealBreakerReason && (
                    <p className="detail-subnote detail-subnote-danger">
                      Kırmızı çizgi: {fit.dealBreakerReason}
                    </p>
                  )}
                </section>
              )}

              {current.reasoning && (
                <section className="detail-section">
                  <h3 className="detail-label">Gemini değerlendirmesi</h3>
                  <p className="detail-reasoning">{current.reasoning}</p>
                </section>
              )}

              {(hasTailoredPdf || current.tailoringStatus === 'quota_skipped' || current.tailoringStatus === 'failed' || onRegenerateCv) && (
                <section className="detail-section">
                  <h3 className="detail-label">Terzi işi CV &amp; ATS kontrolü</h3>
                  <div className="tailored-card">
                    <div className="tailored-card-head">
                      <div className="tailored-badges">
                        {ats && (
                          <>
                            <span className="badge badge-hr">%{ats.coveragePercent} ATS</span>
                            <span className="badge badge-muted">{ats.pageCount} sayfa</span>
                            {!ats.contactLayerOk && (
                              <span className="badge badge-danger">İletişim metin katmanı eksik</span>
                            )}
                          </>
                        )}
                        {current.tailoringStatus === 'quota_skipped' && (
                          <span className="badge badge-form">Kota nedeniyle atlandı (ham CV seçili)</span>
                        )}
                        {current.tailoringStatus === 'none' && (
                          <span className="badge badge-muted">
                            Puan 80 altı: ham CV seçili, terzi işi CV için &quot;CV Yenile&quot;
                          </span>
                        )}
                        {current.tailoringStatus === 'generating' && (
                          <span className="badge badge-muted">Terzi işi CV üretiliyor…</span>
                        )}
                      </div>
                      <div className="tailored-actions">
                        {hasTailoredPdf && (
                          <a
                            className="btn btn-quiet btn-compact"
                            href={getTailoredCvPdfUrl(current.id)}
                            target="_blank"
                            rel="noreferrer"
                          >
                            PDF&apos;i Gör
                          </a>
                        )}
                        {onRegenerateCv && (
                          <button
                            type="button"
                            className="btn btn-quiet btn-compact"
                            onClick={handleRegenerate}
                            disabled={busy || executing}
                          >
                            {pendingKind === 'regen' ? 'Üretiliyor…' : 'CV Yenile'}
                          </button>
                        )}
                      </div>
                    </div>

                    {current.reviewerNotes && (
                      <p className="tailored-reviewer">Eleştirmen notu: {current.reviewerNotes}</p>
                    )}

                    {ats && ats.honestGaps.length > 0 && (
                      <div className="gap-row">
                        <span className="gap-row-label">Dürüst boşluklar (uydurulmadı):</span>
                        <div className="gap-chips">
                          {ats.honestGaps.map((gap) => (
                            <span key={gap} className="badge badge-muted">
                              {gap}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </section>
              )}

              {current.rawDescription && (
                <section className="detail-section">
                  <h3 className="detail-label">
                    {current.type === 'teknokent_email' ? 'Firma bilgisi' : 'İlan açıklaması'}
                  </h3>
                  <p className="detail-description">{current.rawDescription}</p>
                </section>
              )}

              {current.status === 'discovered' && (
                <section className="detail-section">
                  <p className="detail-note">
                    {current.errorMessage
                      ? 'Bu kaydın değerlendirmesi bir hatayla durakladı; ayrıntı aşağıda'
                      : 'Bu kayıt değerlendirme kuyruğunda; puan ve taslak hazırlanınca onaya düşecek'}
                  </p>
                </section>
              )}

              {(current.status === 'failed' || current.status === 'discovered') && current.errorMessage && (
                <section className="detail-section">
                  <h3 className="detail-label">Son hata</h3>
                  <p className="detail-error-text">{current.errorMessage}</p>
                </section>
              )}

              {current.status === 'waiting_form_review' && (
                <section className="detail-section">
                  <h3 className="detail-label">Form yanıtları</h3>
                  <p className="detail-note">
                    Yanıtlar Playwright penceresindeki forma yazıldı; gerekirse pencereden düzeltip onaylayın
                  </p>
                  <ul className="question-list">
                    {current.screeningQuestions.map((question, index) => (
                      <li key={index} className="question-item">
                        <span className="question-text">{question.question}</span>
                        <span className="question-answer">{question.answer || '—'}</span>
                      </li>
                    ))}
                  </ul>
                  {current.draftBody && (
                    <p className="detail-description detail-description-quiet">{current.draftBody}</p>
                  )}
                </section>
              )}

              {(current.status === 'pending_approval' || current.status === 'failed') && draft && (
                <section className="detail-section">
                  <h3 className="detail-label">
                    {current.type === 'teknokent_email' ? 'E-posta taslağı' : 'Başvuru taslağı'}
                  </h3>
                  <div className="field">
                    <label className="field-label" htmlFor="draft-subject">
                      Konu
                    </label>
                    <input
                      id="draft-subject"
                      className="input"
                      value={draft.draftSubject}
                      onChange={(event) => editDraft(current.id, { draftSubject: event.target.value })}
                      onBlur={saveDraft}
                    />
                  </div>

                  {hasTailoredPdf && (
                    <div className="field">
                      <span className="field-label">Gönderilecek CV modu</span>
                      <div className="checkbox-row">
                        <label className="checkbox-item">
                          <input
                            type="radio"
                            name={`cv-mode-${current.id}`}
                            checked={draft.useTailoredCv === true}
                            onChange={() => {
                              const next = { ...draft, useTailoredCv: true };
                              editDraft(current.id, { useTailoredCv: true });
                              persistDraft(next);
                            }}
                          />
                          Bu ilana özel üretilen Terzi İşi PDF CV
                        </label>
                        <label className="checkbox-item">
                          <input
                            type="radio"
                            name={`cv-mode-${current.id}`}
                            checked={draft.useTailoredCv === false}
                            onChange={() => {
                              const next = { ...draft, useTailoredCv: false };
                              editDraft(current.id, { useTailoredCv: false });
                              persistDraft(next);
                            }}
                          />
                          Yüklü ham PDF CV
                        </label>
                      </div>
                    </div>
                  )}

                  {(!hasTailoredPdf || draft.useTailoredCv === false) && (
                    <div className="field">
                      <label className="field-label" htmlFor="draft-cv">
                        CV
                      </label>
                      <select
                        id="draft-cv"
                        className="input"
                        value={draft.selectedCvId ?? ''}
                        onChange={(event) => {
                          const value = event.target.value;
                          const selectedCvId = value === '' ? null : Number(value);
                          editDraft(current.id, { selectedCvId });
                          persistDraft({ ...draft, selectedCvId });
                        }}
                      >
                        <option value="">CV seçin</option>
                        {cvs.map((cv) => (
                          <option key={cv.id} value={cv.id}>
                            {cv.label}
                          </option>
                        ))}
                      </select>
                      {cvs.length === 0 && (
                        <p className="field-hint">Başvuru için önce CV&apos;ler &amp; Profil ekranından bir CV yükleyin</p>
                      )}
                    </div>
                  )}

                  <div className="field">
                    <label className="field-label" htmlFor="draft-body">
                      Ön yazı
                    </label>
                    <textarea
                      id="draft-body"
                      className="input textarea"
                      rows={8}
                      value={draft.draftBody}
                      onChange={(event) => editDraft(current.id, { draftBody: event.target.value })}
                      onBlur={saveDraft}
                    />
                  </div>
                </section>
              )}

              {current.status === 'below_threshold' && (
                <section className="detail-section">
                  <p className="detail-note">
                    Bu kayıt eşik puanın veya kırmızı çizgi filtresinin altında kaldı
                  </p>
                </section>
              )}

              {current.status === 'approved_executing' && (
                <section className="detail-section">
                  <p className="detail-note">
                    Onay işlemi şu anda yürütülüyor; e-posta gönderiliyor veya başvuru formu dolduruluyor
                  </p>
                </section>
              )}

              {current.status !== 'discovered' && current.status !== 'completed' && current.status !== 'rejected' && (
                <>
                  {tailoringBusy && (
                    <p className="detail-note">Terzi işi CV hazırlanıyor; işlem bitince onaylayabilirsiniz.</p>
                  )}
                  <footer className="detail-actions">
                    <button
                      type="button"
                      className="btn btn-quiet-danger"
                      onClick={handleReject}
                      disabled={busy || executing}
                    >
                      {pendingKind === 'reject' ? 'Reddediliyor…' : 'Reddet'}
                    </button>
                    {actionError && (
                      <p className="action-error" role="alert">
                        {actionError}
                      </p>
                    )}
                    {current.status === 'waiting_form_review' ? (
                      <button type="button" className="btn btn-primary" onClick={handleConfirm} disabled={busy}>
                        {pendingKind === 'confirm' ? 'Tamamlanıyor…' : 'Son Gönderimi Tamamla'}
                      </button>
                    ) : (
                      current.status !== 'below_threshold' &&
                      draft && (
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={handleApprove}
                          disabled={busy || executing || tailoringBusy}
                        >
                          {executing
                            ? 'Onay İşlemi Sürüyor…'
                            : tailoringBusy
                              ? 'CV Hazırlanıyor…'
                              : primaryLabel()}
                        </button>
                      )
                    )}
                  </footer>
                </>
              )}

              {(current.status === 'completed' || current.status === 'rejected') && (
                <section className="detail-section">
                  <p className="detail-note">
                    {current.status === 'completed' ? 'Bu işlem tamamlandı' : 'Bu kayıt reddedildi'}
                  </p>
                </section>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
