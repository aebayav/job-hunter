import { AppDatabase, normalizeEmail, normalizeJobUrl } from '../db/database.js';
import type { SseHub } from '../events/sseHub.js';
import { QuotaExhaustedError } from '../ai/rateLimitQueue.js';
import type { GeminiService } from '../ai/geminiService.js';
import type { ApplyExecutionResult } from '../browser/adapters/adapterShared.js';
import type {
  AppSettings,
  CandidateProfile,
  CvRecord,
  DiscoveredCompanyEmail,
  DiscoveredJob,
  Opportunity,
  OpportunityType,
  ScanRun,
  TechnoparkSeed,
} from '../../shared/types.js';

/**
 * Read-only job platform contract shared by the LinkedIn and Kariyer.net
 * adapters. The HTTP approval gate is the only caller of the two mutating
 * methods (`applyToJob`, `confirmPendingSubmit`).
 */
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

/** Teknokent scraper contract used by the orchestrator. */
export interface CompanyEmailScraper {
  scrapeDirectoryAndWebsites(params: {
    directoryUrls: { name: string; city: string; url: string }[];
    keywords: string[];
    maxCompanies?: number;
    onCompanyFound: (item: DiscoveredCompanyEmail) => Promise<void>;
  }): Promise<void>;
}

/** SMTP mailer contract; sending is reachable only via approveOpportunity. */
export interface ApprovalMailer {
  verifyConnection(settings: AppSettings): Promise<void>;
  sendOpportunityEmail(params: {
    opportunity: Opportunity;
    cv: CvRecord;
    settings: AppSettings;
  }): Promise<{ messageId: string }>;
}

/** The opportunity id does not exist (HTTP 404). */
export class OpportunityNotFoundError extends Error {
  constructor(id: number) {
    super(`Fırsat bulunamadı (id: ${id}).`);
    this.name = 'OpportunityNotFoundError';
  }
}

/** The opportunity exists but its status does not allow the operation (HTTP 409). */
export class OpportunityStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpportunityStateError';
  }
}

export type JobPlatform = 'linkedin' | 'kariyernet';

export interface ScanOrchestratorDeps {
  db: AppDatabase;
  sseHub: SseHub;
  geminiService: GeminiService;
  mailer: ApprovalMailer;
  teknokentScraper: CompanyEmailScraper;
  linkedinAdapter: JobPlatformAdapter;
  kariyernetAdapter: JobPlatformAdapter;
}

const QUOTA_WARNING_MESSAGE =
  'Gemini günlük kota tükendi. Değerlendirilemeyen keşifler bekletiliyor; ayarları kontrol edip "Değerlendirilmeyenleri yeniden kuyruğa al" ile sürdürebilirsiniz.';

const EVALUATION_PREREQUISITES_WARNING =
  'Değerlendirme yapılamadı: Lütfen önce en az bir CV yükleyin ve Gemini API anahtarınızı Ayarlar ekranından kaydedin.';

/** HR addresses first, generic addresses as fallback. */
export function pickBestRecipient(
  emails: { email: string; emailType: 'hr' | 'general' }[],
): { email: string; emailType: 'hr' | 'general' } | undefined {
  return [...emails].sort((a, b) => (a.emailType === b.emailType ? 0 : a.emailType === 'hr' ? -1 : 1))[0];
}

/**
 * Owns the scan → evaluate → approve → execute state machine.
 *
 * Every scraped item is persisted immediately as `'discovered'` and then
 * queued for Gemini evaluation through the single centralized rate-limit
 * queue. Nothing in this class sends an email or submits a job application
 * outside `approveOpportunity` / `confirmPendingSubmit`.
 */
export class ScanOrchestrator {
  private readonly evaluationInFlight = new Set<number>();
  private readonly approvalInFlight = new Set<number>();
  private readonly processedByRun = new Map<number, number>();

  constructor(private readonly deps: ScanOrchestratorDeps) {}

  /**
   * Creates a scan run record per platform and starts the browser scan in
   * the background. Returns the created records immediately.
   */
  startJobsScan(params: {
    platform: 'linkedin' | 'kariyernet' | 'both';
    keywords: string;
    location: string;
    limit?: number;
  }): ScanRun[] {
    const platforms: JobPlatform[] =
      params.platform === 'both' ? ['linkedin', 'kariyernet'] : [params.platform];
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

  /** Re-queues every `'discovered'` opportunity (e.g. after quota exhaustion). */
  retryUnevaluated(): { requeued: number } {
    this.deps.sseHub.publishStatus({ quotaWarning: null });
    const items = this.deps.db.listOpportunities({ status: 'discovered' });
    let requeued = 0;
    for (const item of items) {
      if (this.evaluateLater(item)) requeued += 1;
    }
    return { requeued };
  }

  /**
   * The only path that sends an email (teknokent) or drives a job
   * application (LinkedIn / Kariyer.net). The row is claimed as
   * `'approved_executing'` before any await and guarded by an in-flight set,
   * so two concurrent approvals can never double-send or double-apply.
   * Execution failures transition the opportunity to `'failed'` with
   * `errorMessage` and are reported through the returned record, not thrown.
   */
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

    this.approvalInFlight.add(id);
    try {
      const settings = db.getSettings();
      const profile = db.getProfile();
      const cv = this.resolveCv(opportunity);

      // Claim the row before the first await: requests arriving while the
      // mailer/adapter runs now fail the status check above with a 409
      // instead of slipping through as a second, duplicate execution.
      db.setOpportunityStatus(id, 'approved_executing', { errorMessage: '' });

      try {
        if (opportunity.type === 'teknokent_email') {
          await this.deps.mailer.sendOpportunityEmail({ opportunity, cv, settings });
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

  /** Final submit for an application paused on employer screening questions. */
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

  /** Blocks the target from any future discovery; terminal once set. */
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

  /** Refreshes the approval/form-review counters in the SSE snapshot. */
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
    const adapter = platform === 'linkedin' ? this.deps.linkedinAdapter : this.deps.kariyernetAdapter;
    let discoveredCount = 0;
    try {
      sseHub.publishStatus({ activeScan: `${platform} iş ilanı taraması` });
      const jobs = await adapter.searchJobs({
        keywords: params.keywords,
        location: params.location,
        limit: params.limit,
      });
      for (const job of jobs) {
        const sourceUrl = normalizeJobUrl(job.sourceUrl);
        const dedupeKey = `job:${sourceUrl}`;
        if (db.isTargetBlocked(dedupeKey)) continue;
        const { inserted, record } = db.upsertDiscoveredOpportunity({
          type: platform === 'linkedin' ? 'job_linkedin' : 'job_kariyernet',
          dedupeKey,
          title: job.title,
          company: job.company,
          city: job.city,
          sourceUrl,
          applyMode: job.applyMode,
          rawDescription: job.rawDescription,
          recipientEmail: null,
          emailType: null,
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

  /**
   * Scrapes one technopark directory per `scrapeDirectoryAndWebsites` call so a
   * single failing directory never aborts the whole run: each call gets its
   * own try/catch, the failure is collected and reported over SSE, and the
   * remaining directories continue.
   */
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

  /** Persists a scraped company as `'discovered'` with its best recipient. */
  private async saveCompanyEmail(item: DiscoveredCompanyEmail, scanRunId: number): Promise<boolean> {
    const { db } = this.deps;
    const best = pickBestRecipient(item.emails);
    if (!best) return false;
    const recipientEmail = normalizeEmail(best.email);
    const dedupeKey = `email:${recipientEmail}`;
    if (db.isTargetBlocked(dedupeKey)) return false;

    const { inserted, record } = db.upsertDiscoveredOpportunity({
      type: 'teknokent_email',
      dedupeKey,
      title: item.companyName,
      company: item.companyName,
      city: item.city,
      sourceUrl: item.websiteUrl,
      applyMode: 'email',
      rawDescription: item.rawDescription,
      recipientEmail,
      emailType: best.emailType,
    });
    if (!inserted) return false;
    this.evaluateLater(record, scanRunId);
    return true;
  }

  /**
   * Queues an evaluation without waiting for it. Returns false (and does not
   * queue) while the quota is known-exhausted or the item is already being
   * evaluated; the item stays `'discovered'` either way.
   */
  private evaluateLater(opportunity: Opportunity, scanRunId?: number): boolean {
    if (this.evaluationInFlight.has(opportunity.id)) return false;
    if (this.deps.sseHub.getSnapshot().quotaWarning) return false;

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
      // Without a CV and a saved key nothing can be evaluated; the item stays
      // 'discovered' (retryable) and the user is told exactly what is missing
      // instead of the queue silently freezing on "Değerlendiriliyor".
      sseHub.publishStatus({ quotaWarning: EVALUATION_PREREQUISITES_WARNING });
      return;
    }

    try {
      const profile = db.getProfile();
      const result = await geminiService.evaluateOpportunity({ opportunity: current, cvs, profile, settings });
      db.updateOpportunityEvaluation(current.id, {
        score: result.score,
        reasoning: result.reasoning,
        selectedCvId: result.selectedCvId,
        draftSubject: result.draftSubject,
        draftBody: result.draftBody,
        status: result.score >= settings.minScoreThreshold ? 'pending_approval' : 'below_threshold',
      });
      if (scanRunId !== undefined) this.bumpProcessed(scanRunId);
      if (sseHub.getSnapshot().quotaWarning) sseHub.publishStatus({ quotaWarning: null });
    } catch (error) {
      if (error instanceof QuotaExhaustedError) {
        // Ruling: leave the item as 'discovered' and drive the warning from
        // the caught error (queue stats can read stale after exhaustion).
        sseHub.publishStatus({ quotaWarning: QUOTA_WARNING_MESSAGE });
        return;
      }
      const message = errorMessage(error);
      const summary = `Gemini değerlendirme hatası: ${message}`;
      sseHub.publishStatus({ quotaWarning: summary });
      // Keep the item 'discovered' (retryable) but persist why it stalled so
      // the approval UI can show the reason instead of a silent freeze.
      db.setOpportunityStatus(opportunityId, 'discovered', { errorMessage: summary });
    } finally {
      this.publishCounts();
    }
  }

  private bumpProcessed(scanRunId: number): void {
    const next = (this.processedByRun.get(scanRunId) ?? 0) + 1;
    this.processedByRun.set(scanRunId, next);
    this.deps.db.updateScanRun(scanRunId, { processedCount: next });
  }

  /** The Gemini-selected CV, else the default, else the first uploaded CV. */
  private resolveCv(opportunity: Opportunity): CvRecord {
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

  private adapterFor(type: OpportunityType): JobPlatformAdapter {
    if (type === 'job_linkedin') return this.deps.linkedinAdapter;
    if (type === 'job_kariyernet') return this.deps.kariyernetAdapter;
    throw new OpportunityStateError(`'${type}' tipi fırsat için platform başvurusu yapılamaz.`);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
