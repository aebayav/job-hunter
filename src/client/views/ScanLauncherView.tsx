import { useMemo, useState } from 'react';
import type { Opportunity, ScanRun, TechnoparkSeed } from '../../shared/types.js';
import type {
  JobsScanParams,
  ManualApplyInput,
  TeknokentScanParams,
  TechnoparkInput,
} from '../api/client.js';

const PINNED_CITIES = ['Ankara', 'İstanbul', 'İzmir', 'Kocaeli', 'Bursa', 'Eskişehir'];

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

interface Feedback {
  kind: 'ok' | 'error';
  text: string;
}

interface ScanLauncherViewProps {
  technoparks: TechnoparkSeed[];
  onStartJobsScan: (params: JobsScanParams) => Promise<ScanRun[]> | ScanRun[];
  onStartTeknokentScan: (params: TeknokentScanParams) => Promise<ScanRun[]> | ScanRun[];
  onAddTechnopark: (input: TechnoparkInput) => Promise<TechnoparkSeed> | TechnoparkSeed;
  onManualApply?: (input: ManualApplyInput) => Promise<Opportunity> | Opportunity;
}

export function ScanLauncherView({
  technoparks,
  onStartJobsScan,
  onStartTeknokentScan,
  onAddTechnopark,
  onManualApply,
}: ScanLauncherViewProps) {
  const [keywords, setKeywords] = useState('');
  const [location, setLocation] = useState('');
  const [limitText, setLimitText] = useState('20');
  const [useLinkedin, setUseLinkedin] = useState(true);
  const [useKariyernet, setUseKariyernet] = useState(true);
  const [useYouthall, setUseYouthall] = useState(false);
  const [jobsBusy, setJobsBusy] = useState(false);
  const [jobsFeedback, setJobsFeedback] = useState<Feedback | null>(null);

  // Manual /apply state
  const [manualUrl, setManualUrl] = useState('');
  const [manualTitle, setManualTitle] = useState('');
  const [manualCompany, setManualCompany] = useState('');
  const [manualCity, setManualCity] = useState('');
  const [manualText, setManualText] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualFeedback, setManualFeedback] = useState<Feedback | null>(null);

  const cities = useMemo(() => {
    const seen = new Set<string>(PINNED_CITIES);
    for (const technopark of technoparks) seen.add(technopark.city);
    return [...seen];
  }, [technoparks]);

  const [city, setCity] = useState(cities[0] ?? 'Ankara');
  const [excludedTechIds, setExcludedTechIds] = useState<Set<number>>(new Set());
  const [techKeywords, setTechKeywords] = useState('');
  const [maxCompaniesText, setMaxCompaniesText] = useState('');
  const [techBusy, setTechBusy] = useState(false);
  const [techFeedback, setTechFeedback] = useState<Feedback | null>(null);

  const [newCity, setNewCity] = useState('');
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [addBusy, setAddBusy] = useState(false);
  const [addFeedback, setAddFeedback] = useState<Feedback | null>(null);

  const cityTechnoparks = useMemo(
    () => technoparks.filter((technopark) => technopark.city === city),
    [technoparks, city],
  );
  const selectedTechIds = cityTechnoparks
    .filter((technopark) => !excludedTechIds.has(technopark.id))
    .map((technopark) => technopark.id);

  const startJobs = (): void => {
    if (jobsBusy) return;
    const trimmedKeywords = keywords.trim();
    const trimmedLocation = location.trim();
    if (!trimmedKeywords || !trimmedLocation) {
      setJobsFeedback({ kind: 'error', text: 'Anahtar kelime ve konum zorunludur' });
      return;
    }
    const chosen: ('linkedin' | 'kariyernet' | 'youthall')[] = [];
    if (useLinkedin) chosen.push('linkedin');
    if (useKariyernet) chosen.push('kariyernet');
    if (useYouthall) chosen.push('youthall');
    if (chosen.length === 0) {
      setJobsFeedback({ kind: 'error', text: 'En az bir platform seçin' });
      return;
    }
    const parsedLimit = Number(limitText);
    if (limitText.trim() !== '' && (!Number.isInteger(parsedLimit) || parsedLimit < 1)) {
      setJobsFeedback({ kind: 'error', text: 'İlan sınırı 1 veya üzeri bir tam sayı olmalıdır' });
      return;
    }
    const limit = limitText.trim() === '' ? undefined : parsedLimit;

    setJobsBusy(true);
    setJobsFeedback(null);

    const calls: Promise<ScanRun[]>[] =
      chosen.length === 3
        ? [Promise.resolve(onStartJobsScan({ platform: 'all', keywords: trimmedKeywords, location: trimmedLocation, limit }))]
        : useLinkedin && useKariyernet && !useYouthall
          ? [Promise.resolve(onStartJobsScan({ platform: 'both', keywords: trimmedKeywords, location: trimmedLocation, limit }))]
          : chosen.map((p) =>
              Promise.resolve(onStartJobsScan({ platform: p, keywords: trimmedKeywords, location: trimmedLocation, limit })),
            );

    Promise.all(calls).then(
      (groups) => {
        const total = groups.reduce((acc, g) => acc + g.length, 0);
        setJobsBusy(false);
        setJobsFeedback({
          kind: 'ok',
          text: `${total} tarama çalışması başlatıldı; eşiği geçenler terzi işi CV üretilerek kuyruğa düşer`,
        });
      },
      (error: unknown) => {
        setJobsBusy(false);
        setJobsFeedback({ kind: 'error', text: errorText(error) });
      },
    );
  };

  const runManualApply = (): void => {
    if (!onManualApply || manualBusy) return;
    if (!manualUrl.trim() && !manualText.trim()) {
      setManualFeedback({ kind: 'error', text: 'İlan bağlantısı veya ilan metninden en az birini girin' });
      return;
    }
    setManualBusy(true);
    setManualFeedback(null);
    Promise.resolve(
      onManualApply({
        url: manualUrl.trim() || undefined,
        rawText: manualText.trim() || undefined,
        title: manualTitle.trim() || undefined,
        company: manualCompany.trim() || undefined,
        city: manualCity.trim() || undefined,
      }),
    ).then(
      (opp) => {
        setManualBusy(false);
        const stateNote =
          opp.status === 'below_threshold'
            ? `Düşük Uyum arşivine ayrıldı (${opp.score ?? '—'} puan)`
            : `Onay Kuyruğu'na eklendi (${opp.score ?? '—'} puan${opp.tailoringStatus === 'ready' ? ', terzi işi PDF CV hazır' : ''})`;
        setManualFeedback({ kind: 'ok', text: `${opp.title} — ${stateNote}` });
        setManualUrl('');
        setManualTitle('');
        setManualCompany('');
        setManualText('');
      },
      (error: unknown) => {
        setManualBusy(false);
        setManualFeedback({ kind: 'error', text: errorText(error) });
      },
    );
  };

  const startTeknokent = (): void => {
    if (techBusy) return;
    if (cityTechnoparks.length === 0) {
      setTechFeedback({ kind: 'error', text: 'Bu şehir için kayıtlı teknokent yok; aşağıya rehber ekleyin' });
      return;
    }
    if (selectedTechIds.length === 0) {
      setTechFeedback({ kind: 'error', text: 'En az bir teknokent seçin' });
      return;
    }
    const parsedMax = Number(maxCompaniesText);
    if (maxCompaniesText.trim() !== '' && (!Number.isInteger(parsedMax) || parsedMax < 1)) {
      setTechFeedback({ kind: 'error', text: 'Firma sınırı 1 veya üzeri bir tam sayı olmalıdır' });
      return;
    }
    setTechBusy(true);
    setTechFeedback(null);
    Promise.resolve(
      onStartTeknokentScan({
        city,
        technoparkIds: selectedTechIds,
        keywords: techKeywords
          .split(',')
          .map((keyword) => keyword.trim())
          .filter((keyword) => keyword.length > 0),
        maxCompanies: maxCompaniesText.trim() === '' ? undefined : parsedMax,
      }),
    ).then(
      () => {
        setTechBusy(false);
        setTechFeedback({
          kind: 'ok',
          text: 'Teknokent taraması başlatıldı; eşiği geçen firmalar terzi işi CV ile kuyruğa düşer',
        });
      },
      (error: unknown) => {
        setTechBusy(false);
        setTechFeedback({ kind: 'error', text: errorText(error) });
      },
    );
  };

  const addTechnopark = (): void => {
    if (addBusy) return;
    const trimmedCity = newCity.trim();
    const trimmedName = newName.trim();
    const trimmedUrl = newUrl.trim();
    if (!trimmedCity || !trimmedName) {
      setAddFeedback({ kind: 'error', text: 'Şehir ve teknokent adı zorunludur' });
      return;
    }
    if (!trimmedUrl) {
      setAddFeedback({ kind: 'error', text: 'Firma rehberi adresi zorunludur; tarama bu adresten firmaları çeker' });
      return;
    }
    setAddBusy(true);
    setAddFeedback(null);
    Promise.resolve(onAddTechnopark({ city: trimmedCity, name: trimmedName, directoryUrl: trimmedUrl })).then(
      (added) => {
        setAddBusy(false);
        setAddFeedback({ kind: 'ok', text: `${added.name} eklendi` });
        setNewName('');
        setNewUrl('');
      },
      (error: unknown) => {
        setAddBusy(false);
        setAddFeedback({ kind: 'error', text: errorText(error) });
      },
    );
  };

  return (
    <div className="view">
      <div className="view-inner">
        <h1 className="view-title">Tarama Başlat</h1>
        <p className="view-subtitle">
          Taramalar 5 boyutlu uyum ve dil kapısını geçen kayıtlar için peşinen terzi işi PDF CV derleyip onay kuyruğuna aktarır
        </p>

        <section className="form-section">
          <h2 className="form-section-title">İş ilanı taraması</h2>
          <div className="field">
            <label className="field-label" htmlFor="scan-keywords">
              Anahtar kelimeler
            </label>
            <input
              id="scan-keywords"
              className="input"
              value={keywords}
              placeholder="ör. senior backend, golang"
              onChange={(event) => setKeywords(event.target.value)}
            />
          </div>
          <div className="field-row">
            <div className="field">
              <label className="field-label" htmlFor="scan-location">
                Konum
              </label>
              <input
                id="scan-location"
                className="input"
                value={location}
                placeholder="ör. İstanbul"
                onChange={(event) => setLocation(event.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="scan-limit">
                En fazla ilan
              </label>
              <input
                id="scan-limit"
                className="input"
                type="number"
                min={1}
                value={limitText}
                onChange={(event) => setLimitText(event.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <span className="field-label">Platformlar</span>
            <div className="checkbox-row">
              <label className="checkbox-item">
                <input
                  type="checkbox"
                  checked={useLinkedin}
                  onChange={(event) => setUseLinkedin(event.target.checked)}
                />
                LinkedIn
              </label>
              <label className="checkbox-item">
                <input
                  type="checkbox"
                  checked={useKariyernet}
                  onChange={(event) => setUseKariyernet(event.target.checked)}
                />
                Kariyer.net
              </label>
              <label className="checkbox-item">
                <input
                  type="checkbox"
                  checked={useYouthall}
                  onChange={(event) => setUseYouthall(event.target.checked)}
                />
                Youthall
              </label>
            </div>
          </div>
          <div className="form-actions">
            <button type="button" className="btn btn-primary" onClick={startJobs} disabled={jobsBusy}>
              {jobsBusy ? 'Başlatılıyor…' : 'İlan Taramasını Başlat'}
            </button>
          </div>
          {jobsFeedback && (
            <p className={`feedback feedback-${jobsFeedback.kind}`} role="status">
              {jobsFeedback.text}
            </p>
          )}
        </section>

        {onManualApply && (
          <section className="form-section">
            <h2 className="form-section-title">Tekil ilan değerlendir ve CV üret</h2>
            <p className="field-hint" style={{ marginBottom: '16px' }}>
              Herhangi bir sitede gördüğünüz ilanın bağlantısını veya metnini yapıştırın; sistem puanlar ve eşiği geçerse terzi işi PDF CV + ön yazı hazırlar
            </p>
            <div className="field">
              <label className="field-label" htmlFor="manual-url">
                İlan bağlantısı (isteğe bağlı)
              </label>
              <input
                id="manual-url"
                className="input"
                value={manualUrl}
                placeholder="https://…"
                onChange={(e) => setManualUrl(e.target.value)}
              />
            </div>
            <div className="field-row">
              <div className="field">
                <label className="field-label" htmlFor="manual-title">
                  Pozisyon başlığı (isteğe bağlı)
                </label>
                <input
                  id="manual-title"
                  className="input"
                  value={manualTitle}
                  placeholder="ör. Senior Backend Engineer"
                  onChange={(e) => setManualTitle(e.target.value)}
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="manual-company">
                  Şirket / Şehir (isteğe bağlı)
                </label>
                <input
                  id="manual-company"
                  className="input"
                  value={manualCompany}
                  placeholder="ör. Acme Teknoloji"
                  onChange={(e) => setManualCompany(e.target.value)}
                />
              </div>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="manual-city">
                Şehir (isteğe bağlı)
              </label>
              <input
                id="manual-city"
                className="input"
                value={manualCity}
                placeholder="ör. İstanbul / Uzaktan"
                onChange={(e) => setManualCity(e.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="manual-text">
                İlan metni (sayfa korumalıysa doğrudan yapıştırın)
              </label>
              <textarea
                id="manual-text"
                className="input textarea textarea-compact"
                rows={5}
                value={manualText}
                placeholder="İlan açıklamasını buraya yapıştırın…"
                onChange={(e) => setManualText(e.target.value)}
              />
            </div>
            <div className="form-actions">
              <button type="button" className="btn btn-primary" onClick={runManualApply} disabled={manualBusy}>
                {manualBusy ? 'Değerlendiriliyor ve CV Derleniyor…' : 'İlanı Değerlendir & CV Hazırla'}
              </button>
            </div>
            {manualFeedback && (
              <p className={`feedback feedback-${manualFeedback.kind}`} role="status">
                {manualFeedback.text}
              </p>
            )}
          </section>
        )}

        <section className="form-section">
          <h2 className="form-section-title">Teknokent taraması</h2>
          <div className="field">
            <label className="field-label" htmlFor="scan-city">
              Şehir
            </label>
            <select
              id="scan-city"
              className="input"
              value={city}
              onChange={(event) => {
                setCity(event.target.value);
                setExcludedTechIds(new Set());
              }}
            >
              {cities.map((cityName) => (
                <option key={cityName} value={cityName}>
                  {cityName}
                </option>
              ))}
            </select>
          </div>
          {cityTechnoparks.length > 0 ? (
            <div className="field">
              <span className="field-label">Teknokentler</span>
              <div className="tech-list">
                {cityTechnoparks.map((technopark) => (
                  <label key={technopark.id} className="tech-item">
                    <input
                      type="checkbox"
                      checked={!excludedTechIds.has(technopark.id)}
                      onChange={(event) => {
                        setExcludedTechIds((prev) => {
                          const next = new Set(prev);
                          if (event.target.checked) next.delete(technopark.id);
                          else next.add(technopark.id);
                          return next;
                        });
                      }}
                    />
                    <span className="tech-name">{technopark.name}</span>
                    {technopark.isCustom && <span className="tech-custom">özel</span>}
                  </label>
                ))}
              </div>
            </div>
          ) : (
            <p className="field-hint">Bu şehir için kayıtlı teknokent yok; aşağıya rehber ekleyebilirsiniz</p>
          )}
          <div className="field-row">
            <div className="field">
              <label className="field-label" htmlFor="tech-keywords">
                Anahtar kelime filtresi
              </label>
              <input
                id="tech-keywords"
                className="input"
                value={techKeywords}
                placeholder="ör. savunma, yapay zeka"
                onChange={(event) => setTechKeywords(event.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="tech-max">
                En fazla firma
              </label>
              <input
                id="tech-max"
                className="input"
                type="number"
                min={1}
                value={maxCompaniesText}
                onChange={(event) => setMaxCompaniesText(event.target.value)}
              />
            </div>
          </div>
          <div className="form-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={startTeknokent}
              disabled={techBusy || selectedTechIds.length === 0}
            >
              {techBusy ? 'Başlatılıyor…' : 'Teknokent Taramasını Başlat'}
            </button>
          </div>
          {techFeedback && (
            <p className={`feedback feedback-${techFeedback.kind}`} role="status">
              {techFeedback.text}
            </p>
          )}
        </section>

        <section className="form-section">
          <h2 className="form-section-title">Yeni teknokent rehberi</h2>
          <div className="field-row">
            <div className="field">
              <label className="field-label" htmlFor="tech-new-city">
                Şehir
              </label>
              <input
                id="tech-new-city"
                className="input"
                list="jh-cities"
                value={newCity}
                placeholder="ör. Ankara"
                onChange={(event) => setNewCity(event.target.value)}
              />
              <datalist id="jh-cities">
                {cities.map((cityName) => (
                  <option key={cityName} value={cityName} />
                ))}
              </datalist>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="tech-new-name">
                Teknokent adı
              </label>
              <input
                id="tech-new-name"
                className="input"
                value={newName}
                placeholder="ör. Hacettepe Teknokent"
                onChange={(event) => setNewName(event.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="tech-new-url">
              Firma rehberi adresi
            </label>
            <input
              id="tech-new-url"
              className="input"
              value={newUrl}
              placeholder="https://…"
              onChange={(event) => setNewUrl(event.target.value)}
            />
          </div>
          <div className="form-actions">
            <button type="button" className="btn btn-quiet" onClick={addTechnopark} disabled={addBusy}>
              {addBusy ? 'Ekleniyor…' : 'Rehberi Ekle'}
            </button>
          </div>
          {addFeedback && (
            <p className={`feedback feedback-${addFeedback.kind}`} role="status">
              {addFeedback.text}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
