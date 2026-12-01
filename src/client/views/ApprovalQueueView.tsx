import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { CvRecord, Opportunity, OpportunityStatus } from '../../shared/types.js';

/** Draft fields editable in the detail pane before approving. */
export interface OpportunityDraft {
  draftSubject: string;
  draftBody: string;
  selectedCvId: number | null;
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
    hint: 'Tarama Başlat ekranından yeni ilanlar ve teknokent firmaları tarayın',
  },
  formReview: {
    title: 'Form kontrolü bekleyen başvuru yok',
    hint: 'Kolay başvurularda işverene özel soru çıkarsa burada duraklar',
  },
  lowMatch: {
    title: 'Düşük uyumlu kayıt yok',
    hint: 'Eşik puanın altında kalan ilanlar burada arşivlenir',
  },
  history: {
    title: 'Geçmiş kayıt yok',
    hint: 'Tamamlanan ve reddedilen işlemler burada listelenir',
  },
};

type PendingKind = 'approve' | 'reject' | 'confirm';

interface ApprovalQueueViewProps {
  opportunities: Opportunity[];
  cvs: CvRecord[];
  onSaveDraft: (id: number, draft: OpportunityDraft) => void | Promise<void>;
  onApprove: (id: number, draft: OpportunityDraft) => void | Promise<void>;
  onConfirmSubmit: (id: number) => void | Promise<void>;
  onReject: (id: number) => void | Promise<void>;
}

const isThenable = (value: unknown): value is Promise<unknown> =>
  typeof value === 'object' && value !== null && typeof (value as Promise<unknown>).then === 'function';

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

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
        {item.type === 'job_linkedin' ? 'LinkedIn' : 'Kariyer.net'}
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
      }
    : null;

  const busy = current !== null && pending !== null && pending.id === current.id;
  const pendingKind = busy ? pending?.kind : undefined;
  const executing = current?.status === 'approved_executing';

  const editDraft = (id: number, patch: Partial<OpportunityDraft>): void => {
    setEdits((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  };

  // Draft saves are best-effort autosaves; a rejection surfaces in the
  // detail pane instead of disappearing (finding: silent failure).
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

  // j / k and arrow keys move through the list; never while typing in a field.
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

  // Runs an action while keeping the button busy for async callbacks; a
  // synchronous callback resolves inside the same event so no stray state is left.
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

  const primaryLabel = (): string => {
    if (pendingKind === 'approve') return current?.type === 'teknokent_email' ? 'Gönderiliyor…' : 'Başvuruluyor…';
    if (pendingKind === 'confirm') return 'Tamamlanıyor…';
    if (current?.type === 'teknokent_email') return 'Onayla & Gönder';
    return 'Onayla & Başvur';
  };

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
                  </p>
                  {current.recipientEmail && <p className="detail-recipient">Kime: {current.recipientEmail}</p>}
                  <a className="detail-link" href={current.sourceUrl} target="_blank" rel="noreferrer">
                    {current.type === 'teknokent_email' ? 'Firma sitesini aç' : 'İlanı aç'}
                  </a>
                </div>
                <div className="detail-score">
                  <span className="detail-score-num">{current.score ?? '—'}</span>
                  <span className="detail-score-label">uyum puanı</span>
                </div>
              </header>

              {current.reasoning && (
                <section className="detail-section">
                  <h3 className="detail-label">Gemini değerlendirmesi</h3>
                  <p className="detail-reasoning">{current.reasoning}</p>
                </section>
              )}

              {current.rawDescription && (
                <section className="detail-section">
                  <h3 className="detail-label">{current.type === 'teknokent_email' ? 'Firma bilgisi' : 'İlan açıklaması'}</h3>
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
                  <p className="detail-note">Bu kayıt eşik puanın altında kaldı; ayarlardaki eşiği düşürerek yeniden değerlendirebilirsiniz</p>
                </section>
              )}

              {current.status === 'approved_executing' && (
                <section className="detail-section">
                  <p className="detail-note">Onay işlemi şu anda yürütülüyor; e-posta gönderiliyor veya başvuru formu dolduruluyor</p>
                </section>
              )}

              {current.status !== 'discovered' && current.status !== 'completed' && current.status !== 'rejected' && (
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
                      <button type="button" className="btn btn-primary" onClick={handleApprove} disabled={busy || executing}>
                        {executing ? 'Onay İşlemi Sürüyor…' : primaryLabel()}
                      </button>
                    )
                  )}
                </footer>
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
