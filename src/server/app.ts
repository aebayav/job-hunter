import fs from 'node:fs';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import multer, { MulterError } from 'multer';
import { AppDatabase, type OpportunityFilter } from './db/database.js';
import { CvService, EmptyPdfTextError } from './cv/pdfExtractor.js';
import { TailoredPdfCompiler } from './cv/tailoredPdfCompiler.js';
import { SseHub } from './events/sseHub.js';
import { RateLimitQueue, QuotaExhaustedError } from './ai/rateLimitQueue.js';
import { GeminiService } from './ai/geminiService.js';
import { SmtpMailer } from './mailer/smtpMailer.js';
import { BrowserManager } from './browser/browserManager.js';
import { TeknokentScraper } from './browser/adapters/teknokentScraper.js';
import { LinkedInAdapter } from './browser/adapters/linkedinAdapter.js';
import { KariyerNetAdapter } from './browser/adapters/kariyernetAdapter.js';
import { YouthallAdapter } from './browser/adapters/youthallAdapter.js';
import { ManualPostingInputError } from './orchestrator/manualJobFetcher.js';
import {
  ScanOrchestrator,
  OpportunityNotFoundError,
  OpportunityStateError,
} from './orchestrator/scanOrchestrator.js';
import type { AppSettings, CandidateProfile, Opportunity, OpportunityStatus, OpportunityType } from '../shared/types.js';

export interface AppDeps {
  db: AppDatabase;
  storageDir?: string;
  tailoredCvsDir?: string;
  profileDir?: string;
  sseHub?: SseHub;
  pdfTextExtractor?: (buffer: Uint8Array) => Promise<string>;
  rateLimitQueue?: RateLimitQueue;
  geminiService?: GeminiService;
  tailoredPdfCompiler?: Pick<TailoredPdfCompiler, 'compileAndVerify'>;
  mailer?: SmtpMailer;
  browserManager?: BrowserManager;
  teknokentScraper?: TeknokentScraper;
  linkedinAdapter?: LinkedInAdapter;
  kariyernetAdapter?: KariyerNetAdapter;
  youthallAdapter?: YouthallAdapter;
  manualFetchFn?: typeof fetch;
}

const MAX_CV_UPLOAD_BYTES = 20 * 1024 * 1024;

const PROFILE_FIELDS: (keyof CandidateProfile)[] = [
  'fullName',
  'email',
  'phone',
  'city',
  'linkedinUrl',
  'githubUrl',
  'workPreference',
  'experienceYears',
  'salaryExpectation',
  'experienceSummary',
  'notes',
  'languages',
  'militaryStatus',
  'dealBreakers',
  'starExamples',
];

const SETTING_STRING_KEYS = [
  'geminiApiKey',
  'geminiModel',
  'jobPrompt',
  'teknokentPrompt',
  'smtpHost',
  'smtpUser',
  'smtpPass',
  'senderName',
] as const;

function parseId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createApp(deps: AppDeps): Express {
  const db = deps.db;
  const sseHub = deps.sseHub ?? new SseHub();
  const storageDir = deps.storageDir ?? path.join('data', 'cvs');
  const tailoredCvsDir =
    deps.tailoredCvsDir ??
    (deps.storageDir ? path.join(deps.storageDir, 'tailored-cvs') : path.join('data', 'tailored-cvs'));
  const profileDir = deps.profileDir ?? path.join('data', 'browser-profile');
  const settings = db.getSettings();

  const rateLimitQueue =
    deps.rateLimitQueue ??
    new RateLimitQueue({
      rpmLimit: settings.rpmLimit,
      onStatsChange: (stats) =>
        sseHub.publishStatus({
          rpmUsed: stats.usedInWindow,
          rpmLimit: stats.rpmLimit,
          geminiQueued: stats.queued,
          rateLimited: stats.rateLimited,
        }),
    });
  rateLimitQueue.setRpmLimit(settings.rpmLimit);

  const geminiService = deps.geminiService ?? new GeminiService(rateLimitQueue);
  const tailoredPdfCompiler = deps.tailoredPdfCompiler ?? new TailoredPdfCompiler({ outputDir: tailoredCvsDir });
  const mailer = deps.mailer ?? new SmtpMailer(db);
  const browserManager = deps.browserManager ?? new BrowserManager({ profileDir, sseHub });
  const teknokentScraper = deps.teknokentScraper ?? new TeknokentScraper(browserManager);
  const linkedinAdapter = deps.linkedinAdapter ?? new LinkedInAdapter(browserManager, geminiService);
  const kariyernetAdapter = deps.kariyernetAdapter ?? new KariyerNetAdapter(browserManager, geminiService);
  const youthallAdapter = deps.youthallAdapter ?? new YouthallAdapter({ browserManager });
  const cvService = new CvService(db, storageDir, deps.pdfTextExtractor);

  const orchestrator = new ScanOrchestrator({
    db,
    sseHub,
    geminiService,
    mailer,
    teknokentScraper,
    linkedinAdapter,
    kariyernetAdapter,
    youthallAdapter,
    tailoredPdfCompiler,
    browserManager,
    manualFetchFn: deps.manualFetchFn,
  });
  orchestrator.publishCounts();

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_CV_UPLOAD_BYTES } });

  // --- Live status (SSE) -------------------------------------------------

  app.get('/api/events', (_req, res) => {
    sseHub.subscribe(res);
  });

  app.get('/api/status', (_req, res) => {
    res.json(sseHub.getSnapshot());
  });

  // --- Browser control ---------------------------------------------------

  app.post('/api/browser/open', async (req, res, next) => {
    try {
      const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (rawUrl.length > 0) {
        let parsed: URL;
        try {
          parsed = new URL(rawUrl);
        } catch {
          res.status(400).json({ error: 'Geçerli bir http(s) URL girin.' });
          return;
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          res.status(400).json({ error: 'URL http veya https olmalıdır.' });
          return;
        }
        await browserManager.openUrlInTab(rawUrl);
      } else {
        await browserManager.ensureContext();
      }
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/browser/resume-login', (_req, res) => {
    browserManager.resumeUserLogin();
    res.json({ ok: true });
  });

  // --- CVs ---------------------------------------------------------------

  app.get('/api/cvs', (_req, res) => {
    res.json(db.listCvs());
  });

  app.post('/api/cvs', upload.single('file'), async (req, res, next) => {
    try {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'PDF dosyası eksik: multipart/form-data içinde "file" alanı gerekli.' });
        return;
      }
      const rawLabel = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
      const label = rawLabel.length > 0 ? rawLabel : file.originalname;
      const isDefault =
        req.body?.isDefault === true || req.body?.isDefault === 'true' || req.body?.isDefault === 'on';
      const record = await cvService.uploadCv({
        originalName: file.originalname,
        label,
        buffer: file.buffer,
        isDefault,
      });
      res.status(201).json(record);
    } catch (error) {
      next(error);
    }
  });

  app.delete('/api/cvs/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(400).json({ error: 'Geçersiz CV kimliği.' });
      return;
    }
    cvService.removeCv(id);
    res.status(204).end();
  });

  // --- Candidate profile & /setup bootstrap ------------------------------

  app.get('/api/profile', (_req, res) => {
    res.json(db.getProfile());
  });

  app.put('/api/profile', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      res.status(400).json({ error: 'Geçersiz profil verisi.' });
      return;
    }
    const patch: Partial<CandidateProfile> = {};
    for (const field of PROFILE_FIELDS) {
      const value = body[field];
      if (typeof value === 'string') patch[field] = value;
    }
    res.json(db.saveProfile(patch));
  });

  app.post('/api/profile/bootstrap-from-cvs', async (_req, res, next) => {
    try {
      res.json(await orchestrator.bootstrapCandidateProfile());
    } catch (error) {
      next(error);
    }
  });

  // --- Settings ----------------------------------------------------------

  app.get('/api/settings', (_req, res) => {
    res.json(db.getSettings());
  });

  app.put('/api/settings', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      res.status(400).json({ error: 'Geçersiz ayar verisi.' });
      return;
    }
    const patch: Partial<AppSettings> = {};
    for (const key of SETTING_STRING_KEYS) {
      const value = body[key];
      if (typeof value === 'string') patch[key] = value;
    }
    if (body.rpmLimit !== undefined) {
      const rpmLimit = Number(body.rpmLimit);
      if (!Number.isInteger(rpmLimit) || rpmLimit < 1) {
        res.status(400).json({ error: 'rpmLimit 1 veya üzeri bir tam sayı olmalıdır.' });
        return;
      }
      patch.rpmLimit = rpmLimit;
    }
    if (body.minScoreThreshold !== undefined) {
      const threshold = Number(body.minScoreThreshold);
      if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
        res.status(400).json({ error: 'minScoreThreshold 0-100 arasında bir sayı olmalıdır.' });
        return;
      }
      patch.minScoreThreshold = threshold;
    }
    if (body.smtpPort !== undefined) {
      const smtpPort = Number(body.smtpPort);
      if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
        res.status(400).json({ error: 'smtpPort 1-65535 arasında bir tam sayı olmalıdır.' });
        return;
      }
      patch.smtpPort = smtpPort;
    }
    const saved = db.saveSettings(patch);
    rateLimitQueue.setRpmLimit(saved.rpmLimit);
    res.json(saved);
  });

  app.post('/api/settings/test-smtp', async (_req, res) => {
    try {
      await mailer.verifyConnection(db.getSettings());
      res.json({ ok: true });
    } catch (error) {
      res.status(400).json({ ok: false, error: errorMessage(error) });
    }
  });

  // --- Technoparks -------------------------------------------------------

  app.get('/api/technoparks', (req, res) => {
    const rawCity = req.query.city as unknown;
    const city = typeof rawCity === 'string' ? rawCity : undefined;
    res.json(db.listTechnoparks(city));
  });

  app.post('/api/technoparks', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const city = typeof body.city === 'string' ? body.city.trim() : '';
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const rawUrl = typeof body.directoryUrl === 'string' ? body.directoryUrl.trim() : '';
    if (city.length === 0 || name.length === 0) {
      res.status(400).json({ error: 'city ve name zorunludur.' });
      return;
    }
    let directoryUrl: string | null = null;
    if (rawUrl.length > 0) {
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('protocol');
        directoryUrl = rawUrl;
      } catch {
        res.status(400).json({ error: 'directoryUrl geçerli bir http(s) adresi olmalıdır.' });
        return;
      }
    }
    res.status(201).json(db.addCustomTechnopark({ city, name, directoryUrl }));
  });

  // --- Scans (background browser work; 202 + created run records) --------

  app.post('/api/scans/jobs', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const platform = body.platform;
    if (
      platform !== 'linkedin' &&
      platform !== 'kariyernet' &&
      platform !== 'youthall' &&
      platform !== 'both' &&
      platform !== 'all'
    ) {
      res.status(400).json({
        error: "platform 'linkedin', 'kariyernet', 'youthall', 'both' veya 'all' olmalıdır.",
      });
      return;
    }
    const keywords = typeof body.keywords === 'string' ? body.keywords.trim() : '';
    const location = typeof body.location === 'string' ? body.location.trim() : '';
    if (keywords.length === 0 || location.length === 0) {
      res.status(400).json({ error: 'keywords ve location zorunludur.' });
      return;
    }
    let limit: number | undefined;
    if (body.limit !== undefined) {
      limit = Number(body.limit);
      if (!Number.isInteger(limit) || limit < 1) {
        res.status(400).json({ error: 'limit 1 veya üzeri bir tam sayı olmalıdır.' });
        return;
      }
    }
    const runs = orchestrator.startJobsScan({ platform, keywords, location, limit });
    res.status(202).json(runs);
  });

  app.post('/api/scans/teknokent', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const city = typeof body.city === 'string' ? body.city.trim() : '';
    if (city.length === 0) {
      res.status(400).json({ error: 'city zorunludur.' });
      return;
    }
    let technoparkIds: number[] | undefined;
    if (body.technoparkIds !== undefined) {
      if (!Array.isArray(body.technoparkIds) || !body.technoparkIds.every((v) => Number.isInteger(v))) {
        res.status(400).json({ error: 'technoparkIds tam sayı listesi olmalıdır.' });
        return;
      }
      technoparkIds = body.technoparkIds as number[];
    }
    let keywords: string[] | undefined;
    if (body.keywords !== undefined) {
      if (!Array.isArray(body.keywords) || !body.keywords.every((v) => typeof v === 'string')) {
        res.status(400).json({ error: 'keywords metin listesi olmalıdır.' });
        return;
      }
      keywords = body.keywords as string[];
    }
    let maxCompanies: number | undefined;
    if (body.maxCompanies !== undefined) {
      maxCompanies = Number(body.maxCompanies);
      if (!Number.isInteger(maxCompanies) || maxCompanies < 1) {
        res.status(400).json({ error: 'maxCompanies 1 veya üzeri bir tam sayı olmalıdır.' });
        return;
      }
    }
    const run = orchestrator.startTeknokentScan({ city, technoparkIds, keywords, maxCompanies });
    res.status(202).json([run]);
  });

  // --- Opportunities, Manual /apply, Tailored PDF, Interview & Upskill ---

  app.post('/api/opportunities/manual-apply', async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const created = await orchestrator.submitManualOpportunity({
        url: typeof body.url === 'string' ? body.url : undefined,
        rawText: typeof body.rawText === 'string' ? body.rawText : undefined,
        title: typeof body.title === 'string' ? body.title : undefined,
        company: typeof body.company === 'string' ? body.company : undefined,
        city: typeof body.city === 'string' ? body.city : undefined,
      });
      res.status(201).json(created);
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/opportunities/retry-unevaluated', (_req, res) => {
    res.json(orchestrator.retryUnevaluated());
  });

  app.get('/api/opportunities', (req, res) => {
    const filter: OpportunityFilter = {};
    const rawStatus = req.query.status as unknown;
    if (typeof rawStatus === 'string' && rawStatus.length > 0) filter.status = rawStatus as OpportunityStatus;
    const rawType = req.query.type as unknown;
    if (typeof rawType === 'string' && rawType.length > 0) filter.type = rawType as OpportunityType;
    res.json(db.listOpportunities(filter));
  });

  app.get('/api/opportunities/:id/tailored-cv.pdf', (req, res) => {
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(400).json({ error: 'Geçersiz fırsat kimliği.' });
      return;
    }
    const existing = db.getOpportunityById(id);
    if (!existing || !existing.tailoredCvPath) {
      res.status(404).json({ error: 'Bu fırsat için üretilmiş terzi işi PDF bulunamadı.' });
      return;
    }
    const allowedRoot = path.resolve(tailoredCvsDir);
    const resolvedFile = path.resolve(existing.tailoredCvPath);
    if (!resolvedFile.startsWith(allowedRoot + path.sep)) {
      res.status(403).json({ error: 'PDF dosya yolu güvenlik sınırları dışında.' });
      return;
    }
    if (!fs.existsSync(resolvedFile)) {
      res.status(404).json({ error: 'Terzi işi PDF dosyası diskte bulunamadı.' });
      return;
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.sendFile(resolvedFile);
  });

  app.post('/api/opportunities/:id/regenerate-cv', async (req, res, next) => {
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(400).json({ error: 'Geçersiz fırsat kimliği.' });
      return;
    }
    try {
      res.json(await orchestrator.regenerateTailoredCv(id));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/opportunities/:id/interview-prep', async (req, res, next) => {
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(400).json({ error: 'Geçersiz fırsat kimliği.' });
      return;
    }
    try {
      res.json(await orchestrator.generateOpportunityInterviewPrep(id));
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/upskill/latest', (_req, res) => {
    res.json(db.getLatestUpskillReport());
  });

  app.post('/api/upskill/analyze', async (_req, res, next) => {
    try {
      res.json(await orchestrator.generateAndSaveUpskillReport());
    } catch (error) {
      next(error);
    }
  });

  app.patch('/api/opportunities/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(400).json({ error: 'Geçersiz fırsat kimliği.' });
      return;
    }
    const existing = db.getOpportunityById(id);
    if (!existing) {
      res.status(404).json({ error: `Fırsat bulunamadı (id: ${id}).` });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const draft: Partial<Pick<Opportunity, 'draftSubject' | 'draftBody' | 'selectedCvId' | 'useTailoredCv'>> = {};
    if (typeof body.draftSubject === 'string') draft.draftSubject = body.draftSubject;
    if (typeof body.draftBody === 'string') draft.draftBody = body.draftBody;
    if (typeof body.useTailoredCv === 'boolean') draft.useTailoredCv = body.useTailoredCv;
    if (body.selectedCvId !== undefined) {
      if (body.selectedCvId === null) {
        draft.selectedCvId = null;
      } else {
        const cvId = Number(body.selectedCvId);
        if (!Number.isInteger(cvId) || !db.getCvById(cvId)) {
          res.status(400).json({ error: 'selectedCvId geçerli bir CV kimliği olmalıdır.' });
          return;
        }
        draft.selectedCvId = cvId;
      }
    }
    if (Object.keys(draft).length === 0) {
      res
        .status(400)
        .json({ error: 'Güncellenecek alan yok (draftSubject, draftBody, selectedCvId, useTailoredCv).' });
      return;
    }
    res.json(db.updateOpportunityDraft(id, draft));
  });

  // The only two endpoints that can send an email or submit an application.
  app.post('/api/opportunities/:id/approve', async (req, res, next) => {
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(400).json({ error: 'Geçersiz fırsat kimliği.' });
      return;
    }
    try {
      res.json(await orchestrator.approveOpportunity(id));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/opportunities/:id/confirm-submit', async (req, res, next) => {
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(400).json({ error: 'Geçersiz fırsat kimliği.' });
      return;
    }
    try {
      res.json(await orchestrator.confirmPendingSubmit(id));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/opportunities/:id/reject', (req, res, next) => {
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(400).json({ error: 'Geçersiz fırsat kimliği.' });
      return;
    }
    try {
      res.json(orchestrator.rejectOpportunity(id));
    } catch (error) {
      next(error);
    }
  });

  // --- Error mapping -----------------------------------------------------

  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    if (error instanceof EmptyPdfTextError) {
      res.status(422).json({ error: error.message });
      return;
    }
    if (error instanceof ManualPostingInputError) {
      res.status(400).json({ error: error.message });
      return;
    }
    if (error instanceof MulterError) {
      res.status(400).json({ error: `Dosya yüklenemedi: ${error.message}` });
      return;
    }
    if (error instanceof OpportunityNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    if (error instanceof OpportunityStateError) {
      res.status(409).json({ error: error.message });
      return;
    }
    if (error instanceof QuotaExhaustedError) {
      res.status(429).json({ error: 'Gemini API kotası şu an dolu; lütfen biraz bekleyip tekrar deneyin.' });
      return;
    }
    console.error('[api] unhandled error:', error);
    res.status(500).json({ error: errorMessage(error) });
  });

  return app;
}
