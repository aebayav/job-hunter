import { useMemo, useState } from 'react';
import type { Opportunity, UpskillReport } from '../../shared/types.js';

interface CareerCoachViewProps {
  opportunities: Opportunity[];
  latestUpskill: UpskillReport | null;
  initialOpportunityId?: number | null;
  onGenerateInterviewPrep: (opportunityId: number) => Promise<Opportunity> | Opportunity;
  onGenerateUpskill: () => Promise<UpskillReport> | UpskillReport;
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const PRIORITY_LABELS: Record<'high' | 'medium' | 'low', string> = {
  high: 'Yüksek öncelik',
  medium: 'Orta öncelik',
  low: 'Düşük öncelik',
};

export function CareerCoachView({
  opportunities,
  latestUpskill,
  initialOpportunityId,
  onGenerateInterviewPrep,
  onGenerateUpskill,
}: CareerCoachViewProps) {
  const candidates = useMemo(
    () => opportunities.filter((o) => o.status !== 'rejected'),
    [opportunities],
  );

  const [selectedId, setSelectedId] = useState<number | null>(
    initialOpportunityId ?? candidates[0]?.id ?? null,
  );
  const [prepBusy, setPrepBusy] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);
  const [upskillBusy, setUpskillBusy] = useState(false);
  const [upskillError, setUpskillError] = useState<string | null>(null);

  const current = candidates.find((o) => o.id === selectedId) ?? candidates[0] ?? null;
  const prep = current?.interviewPrep ?? null;

  const triggerPrep = (): void => {
    if (!current || prepBusy) return;
    setPrepBusy(true);
    setPrepError(null);
    Promise.resolve(onGenerateInterviewPrep(current.id)).then(
      () => setPrepBusy(false),
      (err: unknown) => {
        setPrepBusy(false);
        setPrepError(errorText(err));
      },
    );
  };

  const triggerUpskill = (): void => {
    if (upskillBusy) return;
    setUpskillBusy(true);
    setUpskillError(null);
    Promise.resolve(onGenerateUpskill()).then(
      () => setUpskillBusy(false),
      (err: unknown) => {
        setUpskillBusy(false);
        setUpskillError(errorText(err));
      },
    );
  };

  return (
    <div className="view">
      <div className="view-inner view-inner-wide">
        <h1 className="view-title">Mülakat &amp; Gelişim</h1>
        <p className="view-subtitle">
          Seçili başvurular için STAR mülakat hazırlık paketi üretin ve ilanlardaki beceri açıklarından çalışma planı çıkarın
        </p>

        <section className="form-section">
          <div className="section-head-row">
            <h2 className="form-section-title">STAR mülakat hazırlığı</h2>
            {current && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={triggerPrep}
                disabled={prepBusy}
              >
                {prepBusy ? 'Hazırlanıyor…' : prep ? 'Mülakat Paketini Yenile' : 'Mülakat Paketi Üret'}
              </button>
            )}
          </div>

          {candidates.length === 0 ? (
            <p className="field-hint">
              Henüz kayıtlı ilan yok; önce Tarama Başlat ekranından ilan arayın veya tekil ilan ekleyin
            </p>
          ) : (
            <div className="field">
              <label className="field-label" htmlFor="coach-opp-select">
                Hedef pozisyon / firma
              </label>
              <select
                id="coach-opp-select"
                className="input"
                value={current?.id ?? ''}
                onChange={(e) => {
                  setSelectedId(Number(e.target.value));
                  setPrepError(null);
                }}
              >
                {candidates.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title} — {item.company} ({item.score ?? '—'} puan)
                  </option>
                ))}
              </select>
            </div>
          )}

          {prepError && (
            <p className="feedback feedback-error" role="alert">
              {prepError}
            </p>
          )}

          {prep && (
            <div className="coach-pack">
              <div className="coach-block">
                <h3 className="detail-label">Şirket ve rol özeti</h3>
                <p className="detail-reasoning">{prep.companyBrief}</p>
              </div>

              <div className="coach-block">
                <h3 className="detail-label">Muhtemel mülakat soruları ve STAR yanıt taslakları</h3>
                <ul className="coach-list">
                  {prep.likelyQuestions.map((item, idx) => (
                    <li key={idx} className="coach-card">
                      <div className="coach-q">{item.question}</div>
                      <div className="coach-why">Odak: {item.whyAsked}</div>
                      <p className="coach-star">{item.starAnswer}</p>
                    </li>
                  ))}
                </ul>
              </div>

              {prep.gapBridges.length > 0 && (
                <div className="coach-block">
                  <h3 className="detail-label">Eksik beceriler için dürüst köprü yanıtları</h3>
                  <ul className="coach-list">
                    {prep.gapBridges.map((g, idx) => (
                      <li key={idx} className="coach-card">
                        <div className="coach-q">{g.gap}</div>
                        <p className="coach-star">{g.honestBridge}</p>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {prep.questionsToAsk.length > 0 && (
                <div className="coach-block">
                  <h3 className="detail-label">Mülakatçıya sorulacak sorular</h3>
                  <ul className="coach-simple-list">
                    {prep.questionsToAsk.map((q, idx) => (
                      <li key={idx}>{q}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </section>

        <section className="form-section">
          <div className="section-head-row">
            <h2 className="form-section-title">Beceri açığı ve öğrenme planı</h2>
            <button
              type="button"
              className="btn btn-quiet"
              onClick={triggerUpskill}
              disabled={upskillBusy}
            >
              {upskillBusy ? 'Analiz Ediliyor…' : 'Beceri Açığı Analizi Başlat'}
            </button>
          </div>

          {upskillError && (
            <p className="feedback feedback-error" role="alert">
              {upskillError}
            </p>
          )}

          {!latestUpskill ? (
            <p className="field-hint">
              Taranan ve puanlanan ilanlardaki tekrarlayan eksik becerileri görmek için analizi başlatın
            </p>
          ) : (
            <div className="coach-pack">
              <p className="detail-reasoning">{latestUpskill.summaryAdvice}</p>
              <p className="field-hint">
                İncelenen kayıt sayısı: {latestUpskill.analyzedCount}
              </p>
              <ul className="coach-list">
                {latestUpskill.topGaps.map((gap, idx) => (
                  <li key={idx} className="coach-card">
                    <div className="coach-gap-head">
                      <span className="coach-q">{gap.skill}</span>
                      <span className="coach-gap-meta">
                        <span className={`badge ${gap.priority === 'high' ? 'badge-hr' : 'badge-muted'}`}>
                          {PRIORITY_LABELS[gap.priority]}
                        </span>
                        <span className="tab-count">{gap.frequency} ilan</span>
                      </span>
                    </div>
                    <p className="coach-star">{gap.studyPlan}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
