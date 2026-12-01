import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppDatabase } from '../../src/server/db/database.js';
import { createApp } from '../../src/server/app.js';

describe('Express API & approval gate', () => {
  let db: AppDatabase;
  let tmpDir: string;
  let sendEmailSpy: ReturnType<typeof vi.fn>;
  let applyJobSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    db = new AppDatabase(':memory:');
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-api-'));
    sendEmailSpy = vi.fn().mockResolvedValue({ messageId: '<1>' });
    applyJobSpy = vi.fn().mockResolvedValue({
      outcome: 'paused_for_review',
      questions: [{ question: 'Maaş beklentiniz?', answer: '90000' }],
      message: 'Ek sorular dolduruldu, son onay bekleniyor.',
    });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('returns 422 on empty-text PDF upload', async () => {
    const app = createApp({ db, storageDir: tmpDir, pdfTextExtractor: async () => '' } as any);
    const res = await request(app)
      .post('/api/cvs')
      .field('label', 'Scan CV')
      .attach('file', Buffer.from('%PDF-1.4'), 'scan.pdf');
    expect(res.status).toBe(422);
  });

  it('never sends email or submits job until /approve and /confirm-submit are explicitly called', async () => {
    const pdfPath = path.join(tmpDir, 'cv.pdf');
    fs.writeFileSync(pdfPath, '%PDF-1.4');
    const cv = db.insertCv({ label: 'Backend', originalName: 'cv.pdf', filePath: pdfPath, extractedText: 'Senior Node developer', isDefault: true });

    const job = db.upsertDiscoveredOpportunity({
      type: 'job_linkedin',
      dedupeKey: 'job:https://www.linkedin.com/jobs/view/99',
      title: 'Backend Engineer',
      company: 'Acme',
      city: 'İstanbul',
      sourceUrl: 'https://www.linkedin.com/jobs/view/99',
      applyMode: 'easy_apply',
      rawDescription: 'Node.js',
      recipientEmail: null,
      emailType: null,
    }).record;
    db.updateOpportunityEvaluation(job.id, {
      score: 91,
      reasoning: 'Harika uyum',
      selectedCvId: cv.id,
      draftSubject: '',
      draftBody: 'Ön yazı',
      status: 'pending_approval',
    });

    const confirmSpy = vi.fn().mockResolvedValue(undefined);
    const app = createApp({
      db,
      storageDir: tmpDir,
      mailer: { sendOpportunityEmail: sendEmailSpy, verifyConnection: vi.fn() },
      linkedinAdapter: { applyToJob: applyJobSpy, confirmPendingSubmit: confirmSpy, searchJobs: vi.fn() },
    } as any);

    expect(sendEmailSpy).not.toHaveBeenCalled();
    expect(applyJobSpy).not.toHaveBeenCalled();

    const approveRes = await request(app).post(`/api/opportunities/${job.id}/approve`).send({});
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.status).toBe('waiting_form_review');
    expect(confirmSpy).not.toHaveBeenCalled();

    const confirmRes = await request(app).post(`/api/opportunities/${job.id}/confirm-submit`).send({});
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.status).toBe('completed');
    expect(confirmSpy).toHaveBeenCalledWith(job.id);
  });
});
