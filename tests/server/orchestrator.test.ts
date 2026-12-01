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
});
