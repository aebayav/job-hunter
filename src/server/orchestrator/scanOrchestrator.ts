import fs from 'node:fs';
import { AppDatabase, normalizeEmail, normalizeJobUrl } from '../db/database.js';
import type { SseHub } from '../events/sseHub.js';
import { QuotaExhaustedError } from '../ai/rateLimitQueue.js';
import type { GeminiService } from '../ai/geminiService.js';
import type { TailoredPdfCompiler } from '../cv/tailoredPdfCompiler.js';
import type { ApplyExecutionResult } from '../browser/adapters/adapterShared.js';
import { sanitizeAndInspectPosting } from '../security/postingGuard.js';
import { ingestManualPosting } from './manualJobFetcher.js';
import { filterJobsByLocation, splitKeywordQueries } from './locationFilter.js';

/** Below this score the tailored CV is generated only on demand ("CV Yenile"). */
export const AUTO_TAILOR_MIN_SCORE = 80;

/** Matches the adapters' own default when the scan form leaves the limit empty. */
const DEFAULT_JOB_SCAN_LIMIT = 25;
import type {
  AppSettings,
  CandidateProfile,
  CvRecord,
  DiscoveredCompanyEmail,
  DiscoveredJob,
  FitBreakdown,
  Opportunity,
  OpportunityType,
  ScanRun,
  TechnoparkSeed,
  UpskillReport,
} from '../../shared/types.js';

export interface JobPlatformAdapter {
  searchJobs(params: { keywords: string; location: string; limit?: number }): Promise<DiscoveredJob[]>;
  applyToJob(params: {
    opportunity: Opportunity;
    cv: CvRecord;
    profile: CandidateProfile;
    settings: AppSettings;
  }): Promise<ApplyExecutionResult>;
  confirmPendingSubmit(opportunityId: number): Promise<void>;
}

export interface CompanyEmailScraper {
  scrapeDirectoryAndWebsites(params: {
    directoryUrls: { name: string; city: string; url: string }[];
    keywords: string[];
    maxCompanies?: number;
    onCompanyFound: (item: DiscoveredCompanyEmail) => Promise<void>;
    onProgress?: (message: string) => void;
  }): Promise<void>;
}

export interface ApprovalMailer {
  verifyConnection(settings: AppSettings): Promise<void>;
  sendOpportunityEmail(params: {
    opportunity: Opportunity;
    cv: CvRecord;
    settings: AppSettings;
  }): Promise<{ messageId: string }>;
}

export class OpportunityNotFoundError extends Error {
  constructor(id: number) {
    super(`Fırsat bulunamadı (id: ${id}).`);
    this.name = 'OpportunityNotFoundError';
  }
}

export class OpportunityStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpportunityStateError';
  }
}

export type JobPlatform = 'linkedin' | 'kariyernet' | 'youthall';

export interface ScanOrchestratorDeps {
  db: AppDatabase;
  sseHub: SseHub;
  geminiService: GeminiService;
  mailer: ApprovalMailer;
  teknokentScraper: CompanyEmailScraper;
  linkedinAdapter: JobPlatformAdapter;
  kariyernetAdapter: JobPlatformAdapter;
  youthallAdapter?: JobPlatformAdapter;
  tailoredPdfCompiler?: Pick<TailoredPdfCompiler, 'compileAndVerify'>;
  browserManager?: { openUrlInTab(url: string): Promise<void> };
  manualFetchFn?: typeof fetch;
}

const QUOTA_WARNING_MESSAGE =
  'Gemini günlük kota tükendi. Değerlendirilemeyen keşifler bekletiliyor; ayarları kontrol edip "Değerlendirilmeyenleri yeniden kuyruğa al" ile sürdürebilirsiniz.';

const TAILORING_QUOTA_WARNING =
  'Gemini kotası terzi işi CV aşamasında doldu; fırsat yüklü ham CV ile Onay Kuyruğu’na alındı. Kota yenilendiğinde "Terzi İşi CV Yenile" ile üretebilirsiniz.';

const EVALUATION_PREREQUISITES_WARNING =
  'Değerlendirme yapılamadı: Lütfen önce en az bir CV yükleyin ve Gemini API anahtarınızı Ayarlar ekranından kaydedin.';

export function pickBestRecipient(
  emails: { email: string; emailType: 'hr' | 'general' }[],
): { email: string; emailType: 'hr' | 'general' } | undefined {
  return [...emails].sort((a, b) => (a.emailType === b.emailType ? 0 : a.emailType === 'hr' ? -1 : 1))[0];
}

function slugifyCandidateName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^A-Za-z0-9ÇĞİÖŞÜçğıöşü_-]/g, '');
  return cleaned.length > 0 ? cleaned : 'Aday';
}

export class ScanOrchestrator {
  private readonly evaluationInFlight = new Set<number>();
  private readonly approvalInFlight = new Set<number>();
  private readonly processedByRun = new Map<number, number>();

  constructor(private readonly deps: ScanOrchestratorDeps) {}

  startJobsScan(params: {
    platform: 'linkedin' | 'kariyernet' | 'youthall' | 'both' | 'all';
    keywords: string;
    location: string;
    limit?: number;
  }): ScanRun[] {
    const platforms: JobPlatform[] =
      params.platform === 'all'
        ? ['linkedin', 'kariyernet', 'youthall']
        : params.platform === 'both'
          ? ['linkedin', 'kariyernet']
          : [params.platform];

    return platforms.map((platform) => {
      const run = this.deps.db.createScanRun({
        kind: platform,
        params: { keywords: params.keywords, location: params.location, limit: params.limit },
      });
      void this.runJobScan(platform, run.id, params).catch(() => undefined);
      return run;
    });
  }

  startTeknokentScan(params: {
    city: string;
    technoparkIds?: number[];
    keywords?: string[];
    maxCompanies?: number;
  }): ScanRun {
    const run = this.deps.db.createScanRun({ kind: 'teknokent', params });
    void this.runTeknokentScan(run.id, params).catch(() => undefined);
    return run;
  }

  retryUnevaluated(): { requeued: number } {
    this.deps.sseHub.publishStatus({ quotaWarning: null });
    const items = this.deps.db.listOpportunities({ status: 'discovered' });
    let requeued = 0;
    for (const item of items) {
      if (this.evaluateLater(item)) requeued += 1;
    }
    return { requeued };
  }

  async submitManualOpportunity(input: {
    url?: string;
    rawText?: string;
    title?: string;
    company?: string;
    city?: string;
  }): Promise<Opportunity> {
    const { db } = this.deps;
    const ingested = await ingestManualPosting(input, this.deps.manualFetchFn);
    const dedupeKey = `job:${ingested.sourceUrl}`;
    if (db.isTargetBlocked(dedupeKey)) {
      throw new OpportunityStateError('Bu ilana daha önce başvuruldu veya reddedildi.');
    }

    const { record } = db.upsertDiscoveredOpportunity({
      type: 'manual_job',
      dedupeKey,
      title: ingested.title,
      company: ingested.company,
      city: ingested.city,
      sourceUrl: ingested.sourceUrl,
      applyMode: 'external',
      rawDescription: ingested.cleanedText,
      recipientEmail: null,
      emailType: null,
      guardWarnings: ingested.guardWarnings,
    });

    if (record.status === 'discovered' && !this.evaluationInFlight.has(record.id)) {
      this.evaluationInFlight.add(record.id);
      try {
        await this.evaluateAndStore(record.id);
      } finally {
        this.evaluationInFlight.delete(record.id);
      }
    }

    return db.getOpportunityById(record.id)!;
  }

  async regenerateTailoredCv(id: number): Promise<Opportunity> {
    const { db, geminiService } = this.deps;
    const opportunity = db.getOpportunityById(id);
    if (!opportunity) throw new OpportunityNotFoundError(id);
    if (opportunity.status === 'completed' || opportunity.status === 'rejected') {
      throw new OpportunityStateError('Tamamlanmış veya reddedilmiş kayıtlar için CV yenilenemez.');
    }

    const cvs = db.listCvs();
    const settings = db.getSettings();
    if (cvs.length === 0 || settings.geminiApiKey.trim().length === 0) {
      throw new OpportunityStateError(EVALUATION_PREREQUISITES_WARNING);
    }
    if (typeof (geminiService as Partial<GeminiService>).draftTailoredApplication !== 'function' || !this.deps.tailoredPdfCompiler) {
      throw new OpportunityStateError('Terzi işi CV derleyici bu yapılandırmada etkin değil.');
    }

    const profile = db.getProfile();
    const baseCv = this.resolveRawCv(opportunity);
    const breakdown: FitBreakdown = opportunity.fitBreakdown ?? {
      technicalSkills: opportunity.score ?? 75,
      experienceMatch: opportunity.score ?? 75,
      workModeLocation: opportunity.score ?? 75,
      languageGateScore: 100,
      trMarketFit: opportunity.score ?? 75,
      detectedLanguage: 'tr',
      languageGateStatus: 'pass',
      languageGateNote: '',
      dealBreakerTriggered: false,
      dealBreakerReason: null,
    };

    await this.runTailoringPipeline(opportunity.id, {
      opportunity,
      selectedCv: baseCv,
      allCvs: cvs,
      profile,
      settings,
      fitBreakdown: breakdown,
      // AtsReport (compiled PDF values) is authoritative when present; fall back
      // to the Step-1 gaps persisted in fitBreakdown for quota_skipped/failed
      // records where no PDF was ever compiled.
      honestGaps: opportunity.atsReport?.honestGaps ?? opportunity.fitBreakdown?.honestGaps ?? [],
      throwOnError: true,
    });

    return db.getOpportunityById(id)!;
  }

  async bootstrapCandidateProfile(): Promise<CandidateProfile> {
    const { db, geminiService } = this.deps;
    const cvs = db.listCvs();
    const settings = db.getSettings();
    if (cvs.length === 0 || settings.geminiApiKey.trim().length === 0) {
      throw new OpportunityStateError(EVALUATION_PREREQUISITES_WARNING);
    }
    const merged = await geminiService.bootstrapProfileFromCvs({
      cvs,
      currentProfile: db.getProfile(),
      settings,
    });
    return db.saveProfile(merged);
  }

  async generateOpportunityInterviewPrep(id: number): Promise<Opportunity> {
    const { db, geminiService } = this.deps;
    const opportunity = db.getOpportunityById(id);
    if (!opportunity) throw new OpportunityNotFoundError(id);
    const settings = db.getSettings();
    if (settings.geminiApiKey.trim().length === 0) {
      throw new OpportunityStateError('Mülakat hazırlığı için önce Gemini API anahtarınızı kaydedin.');
    }
    const profile = db.getProfile();
    const cvText = opportunity.tailoredCvData
      ? JSON.stringify(opportunity.tailoredCvData)
      : (db.listCvs()[0]?.extractedText ?? profile.experienceSummary);

    const pack = await geminiService.generateInterviewPrep({
      opportunity,
      cvText,
      profile,
      settings,
    });
    return db.saveOpportunityInterviewPrep(id, pack);
  }

  async generateAndSaveUpskillReport(): Promise<UpskillReport> {
    const { db, geminiService } = this.deps;
    const settings = db.getSettings();
    if (settings.geminiApiKey.trim().length === 0) {
      throw new OpportunityStateError('Beceri açığı analizi için önce Gemini API anahtarınızı kaydedin.');
    }
    const opportunities = db
      .listOpportunities()
      .filter((o) => o.status !== 'discovered' && o.type !== 'teknokent_email');
    const sourceList = opportunities.length > 0 ? opportunities : db.listOpportunities();
    if (sourceList.length === 0) {
      throw new OpportunityStateError('Analiz edilecek değerlendirilmiş ilan bulunamadı; önce ilan taraması yapın.');
    }
    const generated = await geminiService.generateUpskillReport({
      opportunities: sourceList,
      profile: db.getProfile(),
      cvs: db.listCvs(),
      settings,
    });
    return db.saveUpskillReport(generated);
  }

  async approveOpportunity(id: number): Promise<Opportunity> {
    const { db } = this.deps;
    if (this.approvalInFlight.has(id)) {
      throw new OpportunityStateError('Bu fırsat için onay işlemi zaten sürüyor; lütfen tamamlanmasını bekleyin.');
    }
    const opportunity = db.getOpportunityById(id);
    if (!opportunity) throw new OpportunityNotFoundError(id);
    if (opportunity.status !== 'pending_approval' && opportunity.status !== 'failed') {
      throw new OpportunityStateError(
        `Fırsat '${opportunity.status}' durumunda; yalnızca onay bekleyen veya başarısız olup tekrar denenebilir fırsatlar onaylanabilir.`,
      );
    }
    // API-level gate: the item stays visible in the approval queue, but the
    // tailored CV (Drafter → Reviewer → PDF) is still being produced — approving
    // now would submit the unreviewed Step-1 draft with the raw CV mid-pipeline.
    if (opportunity.tailoringStatus === 'generating') {
      throw new OpportunityStateError('Terzi işi CV hazırlanıyor; işlem bitince onaylayabilirsiniz.');
    }

    this.approvalInFlight.add(id);
    try {
      const settings = db.getSettings();
      const profile = db.getProfile();
      const cv = this.resolveCv(opportunity, profile);

      db.setOpportunityStatus(id, 'approved_executing', { errorMessage: '' });

      try {
        if (opportunity.type === 'teknokent_email') {
          await this.deps.mailer.sendOpportunityEmail({ opportunity, cv, settings });
          db.setOpportunityStatus(id, 'completed', { errorMessage: '' });
        } else if (opportunity.type === 'manual_job') {
          if (opportunity.sourceUrl.startsWith('http') && this.deps.browserManager) {
            await this.deps.browserManager.openUrlInTab(opportunity.sourceUrl);
          }
          db.setOpportunityStatus(id, 'completed', { errorMessage: '' });
        } else {
          const result = await this.adapterFor(opportunity.type).applyToJob({ opportunity, cv, profile, settings });
          if (result.outcome === 'paused_for_review') {
            db.setOpportunityStatus(id, 'waiting_form_review', {
              screeningQuestions: result.questions ?? [],
              errorMessage: '',
            });
          } else {
            db.setOpportunityStatus(id, 'completed', { errorMessage: '' });
          }
        }
      } catch (error) {
        db.setOpportunityStatus(id, 'failed', { errorMessage: errorMessage(error) });
      } finally {
        this.publishCounts();
      }
      return db.getOpportunityById(id)!;
    } finally {
      this.approvalInFlight.delete(id);
    }
  }

  async confirmPendingSubmit(id: number): Promise<Opportunity> {
    const { db } = this.deps;
    const opportunity = db.getOpportunityById(id);
    if (!opportunity) throw new OpportunityNotFoundError(id);
    if (opportunity.status !== 'waiting_form_review') {
      throw new OpportunityStateError(
        `Fırsat '${opportunity.status}' durumunda; yalnızca form incelemesi bekleyen başvurular tamamlanabilir.`,
      );
    }

    await this.adapterFor(opportunity.type).confirmPendingSubmit(id);
    db.setOpportunityStatus(id, 'completed', { errorMessage: '' });
    this.publishCounts();
    return db.getOpportunityById(id)!;
  }

  rejectOpportunity(id: number): Opportunity {
    const { db } = this.deps;
    const opportunity = db.getOpportunityById(id);
    if (!opportunity) throw new OpportunityNotFoundError(id);
    if (opportunity.status === 'completed' || opportunity.status === 'rejected') {
      throw new OpportunityStateError(
        `Fırsat '${opportunity.status}' durumunda; tamamlanmış veya reddedilmiş fırsatlar değiştirilemez.`,
      );
    }
    db.setOpportunityStatus(id, 'rejected');
    this.publishCounts();
    return db.getOpportunityById(id)!;
  }

  publishCounts(): void {
    const { db, sseHub } = this.deps;
    sseHub.publishStatus({
      pendingApprovalCount: db.listOpportunities({ status: 'pending_approval' }).length,
      waitingFormReviewCount: db.listOpportunities({ status: 'waiting_form_review' }).length,
    });
  }

  private async runJobScan(
    platform: JobPlatform,
    scanRunId: number,
    params: { keywords: string; location: string; limit?: number },
  ): Promise<void> {
    const { db, sseHub } = this.deps;
    const adapter =
      platform === 'linkedin'
        ? this.deps.linkedinAdapter
        : platform === 'kariyernet'
          ? this.deps.kariyernetAdapter
          : this.deps.youthallAdapter;

    if (!adapter) {
      db.updateScanRun(scanRunId, { status: 'failed', errorMessage: `${platform} adaptörü yapılandırılmadı.` });
      return;
    }

    const oppType: OpportunityType =
      platform === 'linkedin'
        ? 'job_linkedin'
        : platform === 'kariyernet'
          ? 'job_kariyernet'
          : 'job_youthall';

    let discoveredCount = 0;
    try {
      sseHub.publishStatus({ activeScan: `${platform} iş ilanı taraması` });
      // Virgülle ayrılmış her pozisyon ayrı bir arama: tek uzun sorgu
      // platformlarda alakasız/konumdan bağımsız sonuç döndürüyordu.
      const queries = splitKeywordQueries(params.keywords);
      const totalLimit = params.limit ?? DEFAULT_JOB_SCAN_LIMIT;
      const perQueryLimit =
        queries.length <= 1 ? totalLimit : Math.min(totalLimit, Math.max(5, Math.ceil((2 * totalLimit) / queries.length)));
      const jobs: DiscoveredJob[] = [];
      const seenUrls = new Set<string>();
      let droppedByLocation = 0;
      const queryFailures: string[] = [];
      for (const query of queries.length > 0 ? queries : [params.keywords]) {
        if (jobs.length >= totalLimit) break;
        let found: DiscoveredJob[];
        try {
          found = await adapter.searchJobs({ keywords: query, location: params.location, limit: perQueryLimit });
        } catch (error) {
          if (queries.length <= 1) throw error;
          queryFailures.push(`${query}: ${errorMessage(error)}`);
          continue;
        }
        const { kept, droppedCount } = filterJobsByLocation(found, params.location);
        droppedByLocation += droppedCount;
        for (const job of kept) {
          const url = normalizeJobUrl(job.sourceUrl);
          if (seenUrls.has(url) || jobs.length >= totalLimit) continue;
          seenUrls.add(url);
          jobs.push(job);
        }
      }
      if (queryFailures.length === queries.length && queries.length > 0) {
        throw new Error(queryFailures.join(' | '));
      }
      if (droppedByLocation > 0) {
        sseHub.publishStatus({
          browserMessage: `${platform}: ${params.location} dışındaki ${droppedByLocation} ilan elendi`,
        });
      }
      for (const job of jobs) {
        const sourceUrl = normalizeJobUrl(job.sourceUrl);
        const dedupeKey = `job:${sourceUrl}`;
        if (db.isTargetBlocked(dedupeKey)) continue;
        const guard = sanitizeAndInspectPosting(job.rawDescription);
        const { inserted, record } = db.upsertDiscoveredOpportunity({
          type: oppType,
          dedupeKey,
          title: job.title,
          company: job.company,
          city: job.city,
          sourceUrl,
          applyMode: job.applyMode,
          rawDescription: guard.cleanedText || job.rawDescription,
          recipientEmail: null,
          emailType: null,
          // Merge adapter-side warnings (Youthall pre-sanitizes detail HTML, so
          // the re-run above can no longer see those hidden blocks) with the
          // orchestrator's own guard re-run warnings.
          guardWarnings: [...(job.guardWarnings ?? []), ...guard.warnings],
        });
        if (!inserted) continue;
        discoveredCount += 1;
        db.updateScanRun(scanRunId, { discoveredCount });
        this.evaluateLater(record, scanRunId);
      }
      db.updateScanRun(scanRunId, { status: 'completed', discoveredCount });
    } catch (error) {
      db.updateScanRun(scanRunId, {
        status: 'failed',
        discoveredCount,
        errorMessage: errorMessage(error),
      });
    } finally {
      sseHub.publishStatus({ activeScan: null });
    }
  }

  private async runTeknokentScan(
    scanRunId: number,
    params: { city: string; technoparkIds?: number[]; keywords?: string[]; maxCompanies?: number },
  ): Promise<void> {
    const { db, sseHub, teknokentScraper } = this.deps;
    let discoveredCount = 0;
    try {
      sseHub.publishStatus({ activeScan: 'teknokent firma taraması' });

      const technoparks: TechnoparkSeed[] = db.listTechnoparks(params.city);
      const selected = params.technoparkIds
        ? technoparks.filter((technopark) => params.technoparkIds!.includes(technopark.id))
        : technoparks;
      const directories = selected
        .filter((technopark) => Boolean(technopark.directoryUrl))
        .map((technopark) => ({
          name: technopark.name,
          city: technopark.city,
          url: technopark.directoryUrl as string,
        }));

      if (directories.length === 0) {
        db.updateScanRun(scanRunId, {
          status: 'failed',
          errorMessage: 'Seçilen teknokentler için firma rehberi URLsi bulunamadı.',
        });
        return;
      }

      const keywords = params.keywords ?? [];
      const failures: string[] = [];
      for (const directory of directories) {
        if (params.maxCompanies !== undefined && discoveredCount >= params.maxCompanies) break;
        try {
          await teknokentScraper.scrapeDirectoryAndWebsites({
            directoryUrls: [directory],
            keywords,
            maxCompanies:
              params.maxCompanies === undefined ? undefined : params.maxCompanies - discoveredCount,
            onCompanyFound: async (item) => {
              if (await this.saveCompanyEmail(item, scanRunId)) {
                discoveredCount += 1;
                db.updateScanRun(scanRunId, { discoveredCount });
              }
            },
            onProgress: (message) => sseHub.publishStatus({ browserMessage: message }),
          });
        } catch (error) {
          const message = `${directory.name}: ${errorMessage(error)}`;
          failures.push(message);
          sseHub.publishStatus({ browserMessage: `Teknokent rehberi hatası — ${message}` });
        }
      }

      db.updateScanRun(scanRunId, {
        status: failures.length === directories.length ? 'failed' : 'completed',
        discoveredCount,
        errorMessage:
          failures.length > 0 ? `Bazı firmaların rehberi başarısız oldu: ${failures.join(' | ')}` : undefined,
      });
    } catch (error) {
      db.updateScanRun(scanRunId, {
        status: 'failed',
        discoveredCount,
        errorMessage: errorMessage(error),
      });
    } finally {
      sseHub.publishStatus({ activeScan: null });
    }
  }

  private async saveCompanyEmail(item: DiscoveredCompanyEmail, scanRunId: number): Promise<boolean> {
    const { db } = this.deps;
    const best = pickBestRecipient(item.emails);
    if (!best) return false;
    const recipientEmail = normalizeEmail(best.email);
    const dedupeKey = `email:${recipientEmail}`;
    if (db.isTargetBlocked(dedupeKey)) return false;

    const guard = sanitizeAndInspectPosting(item.rawDescription);
    const { inserted, record } = db.upsertDiscoveredOpportunity({
      type: 'teknokent_email',
      dedupeKey,
      title: item.companyName,
      company: item.companyName,
      city: item.city,
      sourceUrl: item.websiteUrl,
      applyMode: 'email',
      rawDescription: guard.cleanedText || item.rawDescription,
      recipientEmail,
      emailType: best.emailType,
      guardWarnings: guard.warnings,
    });
    if (!inserted) return false;
    this.evaluateLater(record, scanRunId);
    return true;
  }

  private evaluateLater(opportunity: Opportunity, scanRunId?: number): boolean {
    if (this.evaluationInFlight.has(opportunity.id)) return false;
    // Yalnızca kota bitti / CV-anahtar eksik uyarıları yeni değerlendirmeleri
    // durdurur. Tek bir geçici hata (ör. 503 "high demand") eskiden bu uyarıyı
    // doldurup sonraki tüm firmaları "Puanlanmadı"da bırakıyordu.
    const warning = this.deps.sseHub.getSnapshot().quotaWarning;
    if (warning === QUOTA_WARNING_MESSAGE || warning === EVALUATION_PREREQUISITES_WARNING) return false;

    this.evaluationInFlight.add(opportunity.id);
    void this.evaluateAndStore(opportunity.id, scanRunId)
      .catch((error: unknown) => {
        console.error('[orchestrator] evaluation failed:', error);
      })
      .finally(() => {
        this.evaluationInFlight.delete(opportunity.id);
      });
    return true;
  }

  private async evaluateAndStore(opportunityId: number, scanRunId?: number): Promise<void> {
    const { db, sseHub, geminiService } = this.deps;
    const current = db.getOpportunityById(opportunityId);
    if (!current || current.status !== 'discovered') return;

    const cvs = db.listCvs();
    const settings = db.getSettings();
    if (cvs.length === 0 || settings.geminiApiKey.trim().length === 0) {
      sseHub.publishStatus({ quotaWarning: EVALUATION_PREREQUISITES_WARNING });
      return;
    }

    try {
      const profile = db.getProfile();
      const guard = sanitizeAndInspectPosting(current.rawDescription);
      const mergedWarnings = [...new Set([...current.guardWarnings, ...guard.warnings])];
      const sanitizedOpp: Opportunity = {
        ...current,
        rawDescription: guard.cleanedText || current.rawDescription,
        guardWarnings: mergedWarnings,
      };

      const result = await geminiService.evaluateOpportunity({
        opportunity: sanitizedOpp,
        cvs,
        profile,
        settings,
      });

      const fb = result.fitBreakdown ?? null;
      // Persist Step-1 honestGaps inside the fit_breakdown JSON column so they
      // survive below_threshold / quota_skipped / failed paths (zero schema change);
      // atsReport.honestGaps stays authoritative whenever a PDF was compiled.
      const fbWithGaps = fb ? { ...fb, honestGaps: result.honestGaps ?? [] } : fb;
      const blockedByGate = fb?.dealBreakerTriggered === true || fb?.languageGateStatus === 'fail';
      const passesThreshold = !blockedByGate && result.score >= settings.minScoreThreshold;

      const evaluated = db.updateOpportunityEvaluation(current.id, {
        score: result.score,
        reasoning: result.reasoning,
        selectedCvId: result.selectedCvId,
        draftSubject: result.draftSubject,
        draftBody: result.draftBody,
        fitBreakdown: fbWithGaps,
        guardWarnings: mergedWarnings,
        status: passesThreshold ? 'pending_approval' : 'below_threshold',
      });

      // Terzi işi CV (2 ek Gemini isteği) yalnızca güçlü eşleşmelerde otomatik
      // üretilir; diğerleri ham CV ile kuyruğa girer, "CV Yenile" ile istenirse üretilir.
      if (
        passesThreshold &&
        result.score >= AUTO_TAILOR_MIN_SCORE &&
        typeof (geminiService as Partial<GeminiService>).draftTailoredApplication === 'function' &&
        typeof (geminiService as Partial<GeminiService>).reviewTailoredApplication === 'function' &&
        this.deps.tailoredPdfCompiler
      ) {
        const selectedCv = db.getCvById(result.selectedCvId) ?? cvs.find((c) => c.isDefault) ?? cvs[0];
        await this.runTailoringPipeline(current.id, {
          opportunity: evaluated,
          selectedCv,
          allCvs: cvs,
          profile,
          settings,
          fitBreakdown: fb ?? {
            technicalSkills: result.score,
            experienceMatch: result.score,
            workModeLocation: result.score,
            languageGateScore: 100,
            trMarketFit: result.score,
            detectedLanguage: 'tr',
            languageGateStatus: 'pass',
            languageGateNote: '',
            dealBreakerTriggered: false,
            dealBreakerReason: null,
          },
          honestGaps: result.honestGaps ?? [],
          throwOnError: false,
        });
      } else if (sseHub.getSnapshot().quotaWarning) {
        sseHub.publishStatus({ quotaWarning: null });
      }

      if (scanRunId !== undefined) this.bumpProcessed(scanRunId);
    } catch (error) {
      if (error instanceof QuotaExhaustedError) {
        sseHub.publishStatus({ quotaWarning: QUOTA_WARNING_MESSAGE });
        return;
      }
      const message = errorMessage(error);
      const summary = `Gemini değerlendirme hatası: ${message}`;
      sseHub.publishStatus({ quotaWarning: summary });
      db.setOpportunityStatus(opportunityId, 'discovered', { errorMessage: summary });
    } finally {
      this.publishCounts();
    }
  }

  private async runTailoringPipeline(
    opportunityId: number,
    params: {
      opportunity: Opportunity;
      selectedCv: CvRecord;
      allCvs: CvRecord[];
      profile: CandidateProfile;
      settings: AppSettings;
      fitBreakdown: FitBreakdown;
      honestGaps: string[];
      throwOnError: boolean;
    },
  ): Promise<void> {
    const { db, sseHub, geminiService, tailoredPdfCompiler } = this.deps;
    db.saveOpportunityTailoring(opportunityId, { tailoringStatus: 'generating' });

    try {
      const drafted = await geminiService.draftTailoredApplication({
        opportunity: params.opportunity,
        selectedCv: params.selectedCv,
        allCvs: params.allCvs,
        profile: params.profile,
        fitBreakdown: params.fitBreakdown,
        honestGaps: params.honestGaps,
        settings: params.settings,
      });

      const reviewed = await geminiService.reviewTailoredApplication({
        opportunity: params.opportunity,
        // The Drafter may pull authentic facts from ANY uploaded CV, so the
        // Reviewer must fact-check against all of them — not just the selected
        // one — or it would strip legitimate, verifiable claims.
        sourceCvText: params.allCvs.map((c) => `[${c.label}]\n${c.extractedText}`).join('\n\n'),
        profile: params.profile,
        draftedCv: drafted.tailoredCvData,
        draftSubject: drafted.draftSubject,
        draftBody: drafted.draftBody,
        settings: params.settings,
      });

      const compiled = await tailoredPdfCompiler!.compileAndVerify({
        opportunityId,
        cvData: reviewed.tailoredCvData,
        profile: params.profile,
        postingText: params.opportunity.rawDescription,
        honestGaps: params.honestGaps,
      });

      db.saveOpportunityTailoring(opportunityId, {
        tailoringStatus: 'ready',
        tailoredCvData: reviewed.tailoredCvData,
        tailoredCvPath: compiled.pdfPath,
        useTailoredCv: true,
        reviewerNotes: reviewed.reviewerNotes,
        atsReport: compiled.atsReport,
        draftSubject: reviewed.draftSubject,
        draftBody: reviewed.draftBody,
      });
      if (sseHub.getSnapshot().quotaWarning) sseHub.publishStatus({ quotaWarning: null });
    } catch (error) {
      if (error instanceof QuotaExhaustedError) {
        db.saveOpportunityTailoring(opportunityId, {
          tailoringStatus: 'quota_skipped',
          useTailoredCv: false,
        });
        sseHub.publishStatus({ quotaWarning: TAILORING_QUOTA_WARNING });
        if (params.throwOnError) throw error;
        return;
      }
      db.saveOpportunityTailoring(opportunityId, {
        tailoringStatus: 'failed',
        useTailoredCv: false,
        reviewerNotes: `Terzi işi CV üretilemedi: ${errorMessage(error)}`,
      });
      if (params.throwOnError) throw error;
    }
  }

  private bumpProcessed(scanRunId: number): void {
    const next = (this.processedByRun.get(scanRunId) ?? 0) + 1;
    this.processedByRun.set(scanRunId, next);
    this.deps.db.updateScanRun(scanRunId, { processedCount: next });
  }

  private resolveRawCv(opportunity: Opportunity): CvRecord {
    const { db } = this.deps;
    if (opportunity.selectedCvId !== null) {
      const selected = db.getCvById(opportunity.selectedCvId);
      if (selected) return selected;
    }
    const all = db.listCvs();
    const fallback = all.find((cv) => cv.isDefault) ?? all[0];
    if (!fallback) throw new OpportunityStateError('Başvuru için CV gerekli; önce bir CV yükleyin.');
    return fallback;
  }

  private resolveCv(opportunity: Opportunity, profile: CandidateProfile): CvRecord {
    const baseCv = this.resolveRawCv(opportunity);
    if (opportunity.useTailoredCv && opportunity.tailoredCvPath && fs.existsSync(opportunity.tailoredCvPath)) {
      return {
        ...baseCv,
        filePath: opportunity.tailoredCvPath,
        originalName: `${slugifyCandidateName(profile.fullName)}_CV.pdf`,
        extractedText: opportunity.tailoredCvData
          ? JSON.stringify(opportunity.tailoredCvData)
          : baseCv.extractedText,
      };
    }
    return baseCv;
  }

  private adapterFor(type: OpportunityType): JobPlatformAdapter {
    if (type === 'job_linkedin') return this.deps.linkedinAdapter;
    if (type === 'job_kariyernet') return this.deps.kariyernetAdapter;
    if (type === 'job_youthall' && this.deps.youthallAdapter) return this.deps.youthallAdapter;
    throw new OpportunityStateError(`'${type}' tipi fırsat için platform başvurusu yapılamaz.`);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
