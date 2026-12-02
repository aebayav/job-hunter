import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { AppDatabase } from '../../src/server/db/database.js';
import { createApp } from '../../src/server/app.js';
import { SseHub } from '../../src/server/events/sseHub.js';
import { QuotaExhaustedError } from '../../src/server/ai/rateLimitQueue.js';
import type { CvRecord, Opportunity, ScreeningQuestionItem } from '../../src/shared/types.js';

/**
 * Orchestrator runtime behaviors behind the HTTP API, using the same
 * dependency-injection style as tests/server/api.test.ts: every browser,
 * mailer, and Gemini collaborator is a fake — no real browser is launched
 * and no real Gemini call is ever made.
 */

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error('waitFor: condition not met within timeout');
}

const unusedAdapter = () => ({
  searchJobs: vi.fn(),
  applyToJob: vi.fn(),
  confirmPendingSubmit: vi.fn(),
});

const unusedMailer = () => ({
  sendOpportunityEmail: vi.fn(),
  verifyConnection: vi.fn(),
});

function insertDefaultCv(db: AppDatabase, tmpDir: string): CvRecord {
  const filePath = path.join(tmpDir, 'cv.pdf');
  fs.writeFileSync(filePath, '%PDF-1.4');
  return db.insertCv({
    label: 'Backend',
    originalName: 'cv.pdf',
    filePath,
    extractedText: 'Senior Node developer',
    isDefault: true,
  });
}

function upsertJob(db: AppDatabase, sourceUrl: string): Opportunity {
  return db.upsertDiscoveredOpportunity({
    type: 'job_linkedin',
    dedupeKey: `job:${sourceUrl}`,
    title: 'Backend Engineer',
    company: 'Acme',
    city: 'İstanbul',
    sourceUrl,
    applyMode: 'easy_apply',
    rawDescription: 'Node.js pozisyonu',
    recipientEmail: null,
    emailType: null,
  }).record;
}

function upsertCompanyEmail(db: AppDatabase, email: string): Opportunity {
  return db.upsertDiscoveredOpportunity({
    type: 'teknokent_email',
    dedupeKey: `email:${email}`,
    title: 'Acme Yazılım',
    company: 'Acme Yazılım',
    city: 'Ankara',
    sourceUrl: 'https://acme.test/',
    applyMode: 'email',
    rawDescription: 'Yazılım firması',
    recipientEmail: email,
    emailType: 'hr',
  }).record;
}

describe('ScanOrchestrator runtime behaviors behind the HTTP API', () => {
  let db: AppDatabase;
  let tmpDir: string;

  beforeEach(() => {
    db = new AppDatabase(':memory:');
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-orch-'));
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('completes a teknokent_email approval through the mailer exactly once', async () => {
    const cv = insertDefaultCv(db, tmpDir);
    const company = upsertCompanyEmail(db, 'ik@acme.test');
    db.updateOpportunityEvaluation(company.id, {
      score: 90,
      reasoning: 'Uyumlu',
      selectedCvId: cv.id,
      draftSubject: 'Başvuru',
      draftBody: 'Ön yazı',
      status: 'pending_approval',
    });

    const sendEmailSpy = vi.fn().mockResolvedValue({ messageId: '<1>' });
    const applyJobSpy = vi.fn();
    const app = createApp({
      db,
      storageDir: tmpDir,
      mailer: { sendOpportunityEmail: sendEmailSpy, verifyConnection: vi.fn() },
      linkedinAdapter: { searchJobs: vi.fn(), applyToJob: applyJobSpy, confirmPendingSubmit: vi.fn() },
      kariyernetAdapter: unusedAdapter(),
    } as any);

    const res = await request(app).post(`/api/opportunities/${company.id}/approve`).send({});
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('completed');
    expect(sendEmailSpy).toHaveBeenCalledTimes(1);
    const sent = sendEmailSpy.mock.calls[0][0];
    expect(sent.opportunity.id).toBe(company.id);
    expect(sent.opportunity.recipientEmail).toBe('ik@acme.test');
    expect(sent.cv.id).toBe(cv.id);
    expect(applyJobSpy).not.toHaveBeenCalled(); // teknokent approvals never route to job adapters
    expect(db.getOpportunityById(company.id)!.status).toBe('completed');
  });

  it('persists screening questions on paused_for_review and completes via confirm-submit', async () => {
    const cv = insertDefaultCv(db, tmpDir);
    const job = upsertJob(db, 'https://www.linkedin.com/jobs/view/91');
    db.updateOpportunityEvaluation(job.id, {
      score: 91,
      reasoning: 'Harika uyum',
      selectedCvId: cv.id,
      draftSubject: '',
      draftBody: 'Ön yazı',
      status: 'pending_approval',
    });

    const questions: ScreeningQuestionItem[] = [
      { question: 'Maaş beklentiniz?', answer: '90000' },
      { question: 'Hibrit çalışmaya uygun musunuz?', answer: 'Evet' },
    ];
    const sendEmailSpy = vi.fn();
    const applyJobSpy = vi.fn().mockResolvedValue({
      outcome: 'paused_for_review',
      questions,
      message: 'Ek sorular dolduruldu; son onay bekleniyor.',
    });
    const confirmSpy = vi.fn().mockResolvedValue(undefined);
    const app = createApp({
      db,
      storageDir: tmpDir,
      mailer: { sendOpportunityEmail: sendEmailSpy, verifyConnection: vi.fn() },
      linkedinAdapter: { searchJobs: vi.fn(), applyToJob: applyJobSpy, confirmPendingSubmit: confirmSpy },
      kariyernetAdapter: unusedAdapter(),
    } as any);

    const approveRes = await request(app).post(`/api/opportunities/${job.id}/approve`).send({});
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.status).toBe('waiting_form_review');
    expect(approveRes.body.screeningQuestions).toEqual(questions);
    expect(db.getOpportunityById(job.id)!.screeningQuestions).toEqual(questions);
    expect(sendEmailSpy).not.toHaveBeenCalled();

    const confirmRes = await request(app).post(`/api/opportunities/${job.id}/confirm-submit`).send({});
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.status).toBe('completed');
    expect(confirmSpy).toHaveBeenCalledWith(job.id);
    expect(db.getOpportunityById(job.id)!.status).toBe('completed');
  });

  it('keeps the opportunity discovered and warns over SSE on QuotaExhaustedError', async () => {
    insertDefaultCv(db, tmpDir); // a CV is required for evaluation to reach Gemini
    db.saveSettings({ geminiApiKey: 'test-key' }); // ...and so is a saved key (empty key now short-circuits)
    const job = upsertJob(db, 'https://www.linkedin.com/jobs/view/55');
    const hub = new SseHub();
    const evaluateSpy = vi.fn().mockRejectedValue(new QuotaExhaustedError(new Error('429 RESOURCE_EXHAUSTED')));
    const app = createApp({
      db,
      storageDir: tmpDir,
      sseHub: hub,
      geminiService: { evaluateOpportunity: evaluateSpy, answerScreeningQuestions: vi.fn() },
      mailer: unusedMailer(),
      linkedinAdapter: unusedAdapter(),
      kariyernetAdapter: unusedAdapter(),
    } as any);

    const res = await request(app).post('/api/opportunities/retry-unevaluated').send({});
    expect(res.status).toBe(200);
    expect(res.body.requeued).toBe(1);

    await waitFor(() => hub.getSnapshot().quotaWarning !== null);
    expect(hub.getSnapshot().quotaWarning).toContain('kota');
    expect(evaluateSpy).toHaveBeenCalledTimes(1);
    const record = db.getOpportunityById(job.id)!;
    expect(record.status).toBe('discovered');
    expect(record.score).toBeNull();
  });

  it('isolates per-directory failures: remaining directories continue; run fails only if all fail', async () => {
    db.addCustomTechnopark({ city: 'Ankara', name: 'A Park', directoryUrl: 'https://a.example/rehber' });
    db.addCustomTechnopark({ city: 'Ankara', name: 'B Park', directoryUrl: 'https://b.example/rehber' });
    const hub = new SseHub();

    const scrapeCalls: string[] = [];
    let failAll = false;
    const scraper = {
      scrapeDirectoryAndWebsites: vi.fn(async (params: any) => {
        scrapeCalls.push(params.directoryUrls.map((directory: any) => directory.url).join('|'));
        if (failAll || params.directoryUrls[0].url.includes('a.example')) {
          throw new Error('directory crash');
        }
        await params.onCompanyFound({
          companyName: 'B Teknoloji',
          city: 'Ankara',
          websiteUrl: 'https://b.example/',
          sourceDirectoryUrl: params.directoryUrls[0].url,
          rawDescription: 'Yazılım firması',
          emails: [
            { email: 'info@b.example', emailType: 'general' },
            { email: 'ik@b.example', emailType: 'hr' },
          ],
        });
      }),
    };
    const evaluateSpy = vi.fn();
    // No public scan-run read API exists, so the final status write is
    // observed through the AppDatabase method the orchestrator calls.
    const updateScanRunSpy = vi.spyOn(db, 'updateScanRun');
    const finalPatchOf = (runId: number) =>
      updateScanRunSpy.mock.calls.find(
        ([id, patch]) => id === runId && patch.status !== undefined && patch.status !== 'running',
      )?.[1];

    const app = createApp({
      db,
      storageDir: tmpDir,
      sseHub: hub,
      geminiService: { evaluateOpportunity: evaluateSpy, answerScreeningQuestions: vi.fn() },
      teknokentScraper: scraper,
      mailer: unusedMailer(),
      linkedinAdapter: unusedAdapter(),
      kariyernetAdapter: unusedAdapter(),
    } as any);

    // Phase 1: A Park crashes first; B Park must still be scraped afterwards.
    const first = await request(app).post('/api/scans/teknokent').send({ city: 'Ankara' });
    expect(first.status).toBe(202);
    const firstRunId = first.body[0].id;
    await waitFor(() => finalPatchOf(firstRunId) !== undefined);

    // One scraper call per directory — a single crash never aborts the run.
    expect(scrapeCalls).toEqual(['https://a.example/rehber', 'https://b.example/rehber']);
    const firstPatch = finalPatchOf(firstRunId)!;
    expect(firstPatch.status).toBe('completed');
    expect(firstPatch.errorMessage).toContain('A Park');
    expect(firstPatch.discoveredCount).toBe(1);

    const saved = db.listOpportunities({ type: 'teknokent_email' });
    expect(saved).toHaveLength(1);
    expect(saved[0].recipientEmail).toBe('ik@b.example'); // hr recipient preferred over general
    expect(saved[0].dedupeKey).toBe('email:ik@b.example');
    expect(saved[0].status).toBe('discovered'); // no CV uploaded yet → not evaluated
    expect(evaluateSpy).not.toHaveBeenCalled();
    expect(hub.getSnapshot().activeScan).toBeNull();

    // Phase 2: every directory fails → the run fails.
    failAll = true;
    const second = await request(app).post('/api/scans/teknokent').send({ city: 'Ankara' });
    expect(second.status).toBe(202);
    const secondRunId = second.body[0].id;
    await waitFor(() => finalPatchOf(secondRunId) !== undefined);

    const secondPatch = finalPatchOf(secondRunId)!;
    expect(secondPatch.status).toBe('failed');
    expect(secondPatch.errorMessage).toContain('A Park');
    expect(secondPatch.errorMessage).toContain('B Park');
    expect(scrapeCalls).toHaveLength(4);
    expect(db.listOpportunities({ type: 'teknokent_email' })).toHaveLength(1);
  });

  it('skips blocked targets (completed or rejected) on re-scan and never re-sends them', async () => {
    const cv = insertDefaultCv(db, tmpDir);
    db.saveSettings({ geminiApiKey: 'test-key' }); // evaluation requires a saved key
    const hub = new SseHub();

    const blockedJob = upsertJob(db, 'https://www.linkedin.com/jobs/view/77');
    db.setOpportunityStatus(blockedJob.id, 'completed');
    const blockedCompany = upsertCompanyEmail(db, 'ik@done.test');
    db.setOpportunityStatus(blockedCompany.id, 'completed');
    const rejectedJob = upsertJob(db, 'https://www.linkedin.com/jobs/view/66');
    db.setOpportunityStatus(rejectedJob.id, 'rejected');
    const rejectedBefore = db.getOpportunityById(rejectedJob.id)!;

    const evaluateSpy = vi.fn().mockResolvedValue({
      score: 80,
      reasoning: 'Uyumlu',
      selectedCvId: cv.id,
      draftSubject: 'Konu',
      draftBody: 'Ön yazı',
    });
    const applyJobSpy = vi.fn();
    const sendEmailSpy = vi.fn();
    const searchJobsSpy = vi.fn().mockResolvedValue([
      // Both blocked targets (completed + rejected), each disguised with
      // tracking params that normalizeJobUrl must strip back to the blocked
      // dedupe key.
      {
        title: 'Blocked',
        company: 'Acme',
        city: 'İstanbul',
        sourceUrl: 'https://www.linkedin.com/jobs/view/77?utm_source=rec',
        applyMode: 'easy_apply',
        rawDescription: 'x',
      },
      {
        title: 'Rejected',
        company: 'Acme',
        city: 'İstanbul',
        sourceUrl: 'https://www.linkedin.com/jobs/view/66?trk=promo',
        applyMode: 'easy_apply',
        rawDescription: 'x',
      },
      {
        title: 'New Job',
        company: 'New Co',
        city: 'İstanbul',
        sourceUrl: 'https://www.linkedin.com/jobs/view/88',
        applyMode: 'easy_apply',
        rawDescription: 'y',
      },
    ]);
    const app = createApp({
      db,
      storageDir: tmpDir,
      sseHub: hub,
      geminiService: { evaluateOpportunity: evaluateSpy, answerScreeningQuestions: vi.fn() },
      mailer: { sendOpportunityEmail: sendEmailSpy, verifyConnection: vi.fn() },
      linkedinAdapter: { searchJobs: searchJobsSpy, applyToJob: applyJobSpy, confirmPendingSubmit: vi.fn() },
      kariyernetAdapter: unusedAdapter(),
    } as any);

    const res = await request(app).post('/api/scans/jobs').send({
      platform: 'linkedin',
      keywords: 'node',
      location: 'İstanbul',
    });
    expect(res.status).toBe(202);

    await waitFor(
      () =>
        db.listOpportunities({ status: 'pending_approval' }).some((o) => o.sourceUrl.endsWith('/view/88')) &&
        hub.getSnapshot().activeScan === null,
    );

    // Only the new listing was evaluated; both blocked targets stayed untouched.
    expect(evaluateSpy).toHaveBeenCalledTimes(1);
    const blocked = db.getOpportunityById(blockedJob.id)!;
    expect(blocked.status).toBe('completed');
    expect(blocked.score).toBeNull();
    expect(db.getOpportunityById(rejectedJob.id)!.status).toBe('rejected');
    expect(db.getOpportunityById(rejectedJob.id)!.score).toBeNull();
    expect(db.getOpportunityById(rejectedJob.id)).toEqual(rejectedBefore); // no re-scan write at all

    // Completed and rejected records can never be re-approved into a duplicate send.
    const jobApprove = await request(app).post(`/api/opportunities/${blockedJob.id}/approve`).send({});
    expect(jobApprove.status).toBe(409);
    const emailApprove = await request(app).post(`/api/opportunities/${blockedCompany.id}/approve`).send({});
    expect(emailApprove.status).toBe(409);
    const rejectedApprove = await request(app).post(`/api/opportunities/${rejectedJob.id}/approve`).send({});
    expect(rejectedApprove.status).toBe(409);
    expect(applyJobSpy).not.toHaveBeenCalled();
    expect(sendEmailSpy).not.toHaveBeenCalled();
  });

  it('runs one search per comma-separated keyword and drops jobs outside the requested city', async () => {
    const hub = new SseHub();
    const searchJobsSpy = vi.fn(async (params: { keywords: string }) => [
      {
        title: params.keywords,
        company: params.keywords,
        city: params.keywords, // adaptörün bozuk şehir alanı (gerçek tarama #39)
        sourceUrl: `https://www.linkedin.com/jobs/view/${params.keywords.length}1`,
        applyMode: 'easy_apply' as const,
        rawDescription: `Firma${params.keywords}Istanbul, Istanbul, Türkiye · 18 hours ago`,
      },
      {
        title: params.keywords,
        company: params.keywords,
        city: '',
        sourceUrl: `https://www.linkedin.com/jobs/view/${params.keywords.length}2`,
        applyMode: 'easy_apply' as const,
        rawDescription: `Firma${params.keywords}Çankaya, Ankara, Türkiye · 2 hours ago`,
      },
    ]);
    const app = createApp({
      db,
      storageDir: tmpDir,
      sseHub: hub,
      linkedinAdapter: { searchJobs: searchJobsSpy, applyToJob: vi.fn(), confirmPendingSubmit: vi.fn() },
      kariyernetAdapter: unusedAdapter(),
    } as any);

    const res = await request(app).post('/api/scans/jobs').send({
      platform: 'linkedin',
      keywords: 'DevOps, Backend Developer',
      location: 'Ankara',
    });
    expect(res.status).toBe(202);
    await waitFor(() => searchJobsSpy.mock.calls.length === 2 && hub.getSnapshot().activeScan === null);

    expect(searchJobsSpy.mock.calls.map(([params]) => params.keywords)).toEqual(['DevOps', 'Backend Developer']);
    const saved = db.listOpportunities({});
    expect(saved).toHaveLength(2);
    expect(saved.every((o) => o.city === 'Ankara')).toBe(true);
  });

  it('rejects PATCH with an unknown selectedCvId and accepts a valid one', async () => {
    const cv = insertDefaultCv(db, tmpDir);
    const job = upsertJob(db, 'https://www.linkedin.com/jobs/view/66');
    const app = createApp({ db, storageDir: tmpDir } as any);

    const bad = await request(app).patch(`/api/opportunities/${job.id}`).send({ selectedCvId: 424242 });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain('selectedCvId');
    expect(db.getOpportunityById(job.id)!.selectedCvId).toBeNull();

    const good = await request(app).patch(`/api/opportunities/${job.id}`).send({
      selectedCvId: cv.id,
      draftSubject: 'Güncellenmiş konu',
    });
    expect(good.status).toBe(200);
    expect(good.body.selectedCvId).toBe(cv.id);
    expect(good.body.draftSubject).toBe('Güncellenmiş konu');
  });

  it('keeps items discovered with a clear warning when no CV is uploaded or the Gemini key is missing', async () => {
    const job = upsertJob(db, 'https://www.linkedin.com/jobs/view/11');
    const hub = new SseHub();
    const evaluateSpy = vi.fn();
    const app = createApp({
      db,
      storageDir: tmpDir,
      sseHub: hub,
      geminiService: { evaluateOpportunity: evaluateSpy, answerScreeningQuestions: vi.fn() },
      mailer: unusedMailer(),
      linkedinAdapter: unusedAdapter(),
      kariyernetAdapter: unusedAdapter(),
    } as any);

    // Phase 1: no CV and no key → nothing reaches Gemini, warning published.
    const first = await request(app).post('/api/opportunities/retry-unevaluated').send({});
    expect(first.status).toBe(200);
    await waitFor(() => hub.getSnapshot().quotaWarning !== null);
    expect(hub.getSnapshot().quotaWarning).toContain('CV');
    expect(hub.getSnapshot().quotaWarning).toContain('Gemini API anahtarınızı');
    expect(evaluateSpy).not.toHaveBeenCalled();
    expect(db.getOpportunityById(job.id)!.status).toBe('discovered');

    // Phase 2: CV added but the key is still empty → still blocked.
    const cv = insertDefaultCv(db, tmpDir);
    await request(app).post('/api/opportunities/retry-unevaluated').send({});
    await waitFor(() => hub.getSnapshot().quotaWarning !== null);
    expect(hub.getSnapshot().quotaWarning).toContain('Gemini API anahtarınızı');
    expect(evaluateSpy).not.toHaveBeenCalled();
    expect(db.getOpportunityById(job.id)!.status).toBe('discovered');

    // Phase 3: key saved → the retry clears the warning and the evaluation now completes.
    db.saveSettings({ geminiApiKey: 'test-key' });
    evaluateSpy.mockResolvedValue({
      score: 75,
      reasoning: 'Uyumlu',
      selectedCvId: cv.id,
      draftSubject: 'Konu',
      draftBody: 'Ön yazı',
    });
    await request(app).post('/api/opportunities/retry-unevaluated').send({});
    await waitFor(() => db.getOpportunityById(job.id)!.status === 'pending_approval');
    expect(evaluateSpy).toHaveBeenCalledTimes(1);
    expect(hub.getSnapshot().quotaWarning).toBeNull();
  });

  it('keeps the item discovered with errorMessage and a warning on generic evaluation failures', async () => {
    insertDefaultCv(db, tmpDir);
    db.saveSettings({ geminiApiKey: 'expired-key' });
    const job = upsertJob(db, 'https://www.linkedin.com/jobs/view/33');
    const hub = new SseHub();
    const evaluateSpy = vi.fn().mockRejectedValue(new Error('API anahtarı geçersiz (400)'));
    const app = createApp({
      db,
      storageDir: tmpDir,
      sseHub: hub,
      geminiService: { evaluateOpportunity: evaluateSpy, answerScreeningQuestions: vi.fn() },
      mailer: unusedMailer(),
      linkedinAdapter: unusedAdapter(),
      kariyernetAdapter: unusedAdapter(),
    } as any);

    await request(app).post('/api/opportunities/retry-unevaluated').send({});
    await waitFor(() => hub.getSnapshot().quotaWarning !== null);
    expect(hub.getSnapshot().quotaWarning).toContain('Gemini değerlendirme hatası');
    expect(hub.getSnapshot().quotaWarning).toContain('API anahtarı geçersiz');
    const record = db.getOpportunityById(job.id)!;
    expect(record.status).toBe('discovered'); // retryable, never lost
    expect(record.errorMessage).toContain('Gemini değerlendirme hatası');
    expect(record.errorMessage).toContain('API anahtarı geçersiz');
    expect(record.score).toBeNull();
  });

  it('marks a failed easy_apply approval as retryable failed, while genuinely external listings still complete', async () => {
    const cv = insertDefaultCv(db, tmpDir);
    const easyApplyJob = upsertJob(db, 'https://www.linkedin.com/jobs/view/21');
    const externalJob = db.upsertDiscoveredOpportunity({
      type: 'job_linkedin',
      dedupeKey: 'job:https://www.linkedin.com/jobs/view/22',
      title: 'External Listing',
      company: 'Acme',
      city: 'İstanbul',
      sourceUrl: 'https://www.linkedin.com/jobs/view/22',
      applyMode: 'external',
      rawDescription: 'Node.js',
      recipientEmail: null,
      emailType: null,
    }).record;
    for (const job of [easyApplyJob, externalJob]) {
      db.updateOpportunityEvaluation(job.id, {
        score: 80,
        reasoning: 'Uyumlu',
        selectedCvId: cv.id,
        draftSubject: '',
        draftBody: 'Ön yazı',
        status: 'pending_approval',
      });
    }

    const applyJobSpy = vi.fn(async (params: any) => {
      if (params.opportunity.applyMode === 'external') {
        return { outcome: 'opened_external', message: 'Başvuru, harici site için sekmede açıldı.' };
      }
      throw new Error('Kolay Başvuru penceresi açılamadı; ilan sekmede açık, manuel tamamlayabilirsiniz.');
    });
    const app = createApp({
      db,
      storageDir: tmpDir,
      mailer: unusedMailer(),
      linkedinAdapter: { searchJobs: vi.fn(), applyToJob: applyJobSpy, confirmPendingSubmit: vi.fn() },
      kariyernetAdapter: unusedAdapter(),
    } as any);

    const easyRes = await request(app).post(`/api/opportunities/${easyApplyJob.id}/approve`).send({});
    expect(easyRes.status).toBe(200);
    expect(easyRes.body.status).toBe('failed'); // never 'completed' for an unsubmitted application
    expect(easyRes.body.errorMessage).toContain('Kolay Başvuru penceresi açılamadı');
    expect(db.getOpportunityById(easyApplyJob.id)!.status).toBe('failed');

    const extRes = await request(app).post(`/api/opportunities/${externalJob.id}/approve`).send({});
    expect(extRes.status).toBe(200);
    expect(extRes.body.status).toBe('completed'); // external listings opened in a tab stay completed
    expect(db.getOpportunityById(externalJob.id)!.status).toBe('completed');

    // The failed easy_apply approval stays retryable instead of being blocked.
    const retryRes = await request(app).post(`/api/opportunities/${easyApplyJob.id}/approve`).send({});
    expect(retryRes.status).toBe(200);
    expect(retryRes.body.status).toBe('failed');
    const easyApplyCalls = applyJobSpy.mock.calls.filter(
      ([params]: [{ opportunity: Opportunity }]) => params.opportunity.id === easyApplyJob.id,
    );
    expect(easyApplyCalls).toHaveLength(2); // initial approve + retry
    expect(applyJobSpy.mock.calls.filter(([params]: [{ opportunity: Opportunity }]) => params.opportunity.id === externalJob.id)).toHaveLength(1);
  });

  it('rejects a concurrent duplicate approve with 409 and sends the email exactly once', async () => {
    const cv = insertDefaultCv(db, tmpDir);
    const company = upsertCompanyEmail(db, 'ik@race.test');
    db.updateOpportunityEvaluation(company.id, {
      score: 90,
      reasoning: 'Uyumlu',
      selectedCvId: cv.id,
      draftSubject: 'Başvuru',
      draftBody: 'Ön yazı',
      status: 'pending_approval',
    });

    let releaseEmail: (() => void) | undefined;
    const sendEmailSpy = vi.fn().mockImplementation(
      () =>
        new Promise<{ messageId: string }>((resolve) => {
          releaseEmail = () => resolve({ messageId: '<slow>' });
        }),
    );
    const app = createApp({
      db,
      storageDir: tmpDir,
      mailer: { sendOpportunityEmail: sendEmailSpy, verifyConnection: vi.fn() },
      linkedinAdapter: unusedAdapter(),
      kariyernetAdapter: unusedAdapter(),
    } as any);

    // supertest only dispatches once the returned thenable is consumed, so
    // both requests are fired via .then immediately and truly overlap.
    const responses: { status: number; body: Record<string, unknown> }[] = [];
    const firstPromise = request(app)
      .post(`/api/opportunities/${company.id}/approve`)
      .send({})
      .then((res) => {
        responses.push(res);
      });
    const secondPromise = request(app)
      .post(`/api/opportunities/${company.id}/approve`)
      .send({})
      .then((res) => {
        responses.push(res);
      });

    // Exactly one request wins the in-flight slot and parks inside the
    // (unreleased) mailer; the loser settles immediately with a conflict.
    await waitFor(() => responses.length === 1);
    expect(responses[0].status).toBe(409);
    expect(responses[0].body.error).toContain('sürüyor');
    expect(db.getOpportunityById(company.id)!.status).toBe('approved_executing');
    expect(sendEmailSpy).toHaveBeenCalledTimes(1);

    releaseEmail!();
    await Promise.all([firstPromise, secondPromise]);
    expect(responses.map((res) => res.status).sort()).toEqual([200, 409]);
    const completed = responses.find((res) => res.status === 200)!;
    expect(completed.body.status).toBe('completed');
    // The duplicate was refused before reaching the mailer.
    expect(sendEmailSpy).toHaveBeenCalledTimes(1);
    expect(db.getOpportunityById(company.id)!.status).toBe('completed');
  });

  it('transitions a single approval through approved_executing to completed', async () => {
    const cv = insertDefaultCv(db, tmpDir);
    const company = upsertCompanyEmail(db, 'ik@flow.test');
    db.updateOpportunityEvaluation(company.id, {
      score: 90,
      reasoning: 'Uyumlu',
      selectedCvId: cv.id,
      draftSubject: 'Başvuru',
      draftBody: 'Ön yazı',
      status: 'pending_approval',
    });

    const sendEmailSpy = vi.fn().mockResolvedValue({ messageId: '<1>' });
    const statusSpy = vi.spyOn(db, 'setOpportunityStatus');
    const app = createApp({
      db,
      storageDir: tmpDir,
      mailer: { sendOpportunityEmail: sendEmailSpy, verifyConnection: vi.fn() },
      linkedinAdapter: unusedAdapter(),
      kariyernetAdapter: unusedAdapter(),
    } as any);

    const res = await request(app).post(`/api/opportunities/${company.id}/approve`).send({});
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('completed');
    const transitions = statusSpy
      .mock.calls.filter(([id]) => id === company.id)
      .map(([, status]) => status);
    expect(transitions).toContain('approved_executing');
    expect(transitions[transitions.length - 1]).toBe('completed');
    expect(sendEmailSpy).toHaveBeenCalledTimes(1);
    statusSpy.mockRestore();
  });
});
