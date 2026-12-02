import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppDatabase } from '../../src/server/db/database.js';
import { QuotaExhaustedError } from '../../src/server/ai/rateLimitQueue.js';
import { createApp } from '../../src/server/app.js';

describe('Upfront tailoring pipeline & quota/deal-breaker guards', () => {
  let db: AppDatabase;
  let tmpDir: string;
  let rawPdfPath: string;

  beforeEach(() => {
    db = new AppDatabase(':memory:');
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-pipe-'));
    rawPdfPath = path.join(tmpDir, 'raw.pdf');
    fs.writeFileSync(rawPdfPath, '%PDF-1.4 raw');
    db.insertCv({
      label: 'Ana CV',
      originalName: 'raw.pdf',
      filePath: rawPdfPath,
      extractedText: 'Go ve TypeScript uzmanı',
      isDefault: true,
    });
    db.saveSettings({ geminiApiKey: 'test-key', minScoreThreshold: 60 });
    db.saveProfile({ fullName: 'Deniz Kaya', email: 'deniz@example.com' });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('skips Drafter/Reviewer/PDF when dealBreakerTriggered is true or languageGateStatus is fail even if score is high', async () => {
    const draftSpy = vi.fn();
    const geminiService = {
      evaluateOpportunity: vi
        .fn()
        .mockResolvedValueOnce({
          score: 88,
          reasoning: 'Teknik uyum yüksek ama tam zamanlı ofis şartı var.',
          selectedCvId: 1,
          draftSubject: 'Konu',
          draftBody: 'Gövde',
          honestGaps: [],
          fitBreakdown: {
            technicalSkills: 90,
            experienceMatch: 88,
            workModeLocation: 20,
            languageGateScore: 90,
            trMarketFit: 30,
            detectedLanguage: 'tr',
            languageGateStatus: 'pass',
            languageGateNote: '',
            dealBreakerTriggered: true,
            dealBreakerReason: '5 gün ofis zorunlu',
          },
        })
        .mockResolvedValueOnce({
          score: 84,
          reasoning: 'Akıcı Almanca şartı var.',
          selectedCvId: 1,
          draftSubject: 'Konu',
          draftBody: 'Gövde',
          honestGaps: [],
          fitBreakdown: {
            technicalSkills: 90,
            experienceMatch: 85,
            workModeLocation: 85,
            languageGateScore: 0,
            trMarketFit: 80,
            detectedLanguage: 'en',
            languageGateStatus: 'fail',
            languageGateNote: 'Almanca beyan edilmedi',
            dealBreakerTriggered: false,
            dealBreakerReason: null,
          },
        }),
      draftTailoredApplication: draftSpy,
    };
    const app = createApp({ db, storageDir: tmpDir, geminiService } as any);

    const res1 = await request(app).post('/api/opportunities/manual-apply').send({
      title: 'Backend Dev',
      company: 'Ofis A.Ş.',
      rawText: 'Go developer, 5 gün ofis zorunlu çalışma modeli.',
    });
    expect(res1.status).toBe(201);
    expect(res1.body.status).toBe('below_threshold');

    const res2 = await request(app).post('/api/opportunities/manual-apply').send({
      title: 'Backend Dev DE',
      company: 'Berlin GmbH',
      rawText: 'Go developer, fluent German C1 mandatory.',
    });
    expect(res2.status).toBe(201);
    expect(res2.body.status).toBe('below_threshold');
    expect(draftSpy).not.toHaveBeenCalled();
  });

  it('queues 60-79 scores with the raw CV and skips automatic tailoring (on-demand only)', async () => {
    const draftSpy = vi.fn();
    const geminiService = {
      evaluateOpportunity: vi.fn().mockResolvedValue({
        score: 72,
        reasoning: 'Orta uyum',
        selectedCvId: 1,
        draftSubject: 'Konu',
        draftBody: 'Gövde',
        honestGaps: [],
      }),
      draftTailoredApplication: draftSpy,
      reviewTailoredApplication: vi.fn(),
    };
    const app = createApp({
      db,
      storageDir: tmpDir,
      geminiService,
      tailoredPdfCompiler: { compileAndVerify: vi.fn() },
    } as any);

    const res = await request(app).post('/api/opportunities/manual-apply').send({
      title: 'Backend Dev',
      company: 'Orta A.Ş.',
      rawText: 'Go developer, hibrit çalışma, mikroservis ve PostgreSQL deneyimi aranıyor.',
    });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('pending_approval');
    expect(res.body.tailoringStatus).toBe('none');
    expect(draftSpy).not.toHaveBeenCalled();
  });

  it('falls back to pending_approval with quota_skipped and raw CV if Drafter hits QuotaExhaustedError, regenerates tailored PDF, serves it safely, and falls back to raw CV if tailored PDF is missing on approve', async () => {
    const tailoredPdf = path.join(tmpDir, 'tailored-cvs', 'opp-1-cv.pdf');
    fs.mkdirSync(path.dirname(tailoredPdf), { recursive: true });
    fs.writeFileSync(tailoredPdf, '%PDF-1.4 tailored');

    let failQuota = true;
    const geminiService = {
      evaluateOpportunity: vi.fn().mockResolvedValue({
        score: 85,
        reasoning: 'Uyumlu',
        selectedCvId: 1,
        draftSubject: 'İlk Konu',
        draftBody: 'İlk Gövde',
        honestGaps: ['Rust'],
        fitBreakdown: {
          technicalSkills: 85,
          experienceMatch: 85,
          workModeLocation: 85,
          languageGateScore: 85,
          trMarketFit: 85,
          detectedLanguage: 'tr',
          languageGateStatus: 'pass',
          languageGateNote: '',
          dealBreakerTriggered: false,
          dealBreakerReason: null,
        },
      }),
      draftTailoredApplication: vi.fn(async () => {
        if (failQuota) throw new QuotaExhaustedError('429 daily limit');
        return {
          tailoredCvData: { language: 'tr', fullName: 'Deniz Kaya' },
          draftSubject: 'Terzi Konu',
          draftBody: 'Terzi Gövde',
        };
      }),
      reviewTailoredApplication: vi.fn().mockResolvedValue({
        tailoredCvData: { language: 'tr', fullName: 'Deniz Kaya' },
        draftSubject: 'Revize Konu',
        draftBody: 'Revize Gövde',
        reviewerNotes: 'Onaylandı',
      }),
      bootstrapProfileFromCvs: vi.fn().mockResolvedValue({
        ...db.getProfile(),
        languages: 'Türkçe (Anadil), İngilizce (C1)',
      }),
      generateInterviewPrep: vi.fn().mockResolvedValue({
        language: 'tr',
        companyBrief: 'SimSoft özet',
        likelyQuestions: [{ question: 'Go deneyiminiz?', whyAsked: 'Backend', starAnswer: 'STAR' }],
        gapBridges: [{ gap: 'Rust', honestBridge: 'Go deneyimimle hızlı öğrenirim' }],
        questionsToAsk: ['Ekip yapısı nasıl?'],
        createdAt: '2026-12-02T00:00:00.000Z',
      }),
      generateUpskillReport: vi.fn().mockResolvedValue({
        analyzedCount: 1,
        topGaps: [{ skill: 'Rust', frequency: 1, priority: 'medium', studyPlan: 'Rustlings egzersizleri' }],
        summaryAdvice: 'Sistem programlama pratikleri ekleyin.',
      }),
    };
    const tailoredPdfCompiler = {
      compileAndVerify: vi.fn().mockResolvedValue({
        pdfPath: tailoredPdf,
        atsReport: { coveragePercent: 90, matchedKeywords: ['go'], honestGaps: ['Rust'], contactLayerOk: true, pageCount: 1 },
      }),
    };
    const openTabSpy = vi.fn().mockResolvedValue(undefined);

    const app = createApp({
      db,
      storageDir: tmpDir,
      geminiService,
      tailoredPdfCompiler,
      browserManager: { openUrlInTab: openTabSpy, ensureContext: vi.fn(), resumeUserLogin: vi.fn() },
    } as any);

    const created = await request(app).post('/api/opportunities/manual-apply').send({
      title: 'Backend',
      company: 'SimSoft',
      rawText: 'Go developer arıyoruz, mikroservis mimarisi deneyimi.',
    });
    expect(created.status).toBe(201);
    expect(created.body.status).toBe('pending_approval');
    expect(created.body.tailoringStatus).toBe('quota_skipped');
    expect(created.body.useTailoredCv).toBe(false);

    // Quota recovers -> regenerate CV
    failQuota = false;
    const regen = await request(app).post(`/api/opportunities/${created.body.id}/regenerate-cv`).send({});
    expect(regen.status).toBe(200);
    expect(regen.body.tailoringStatus).toBe('ready');
    expect(regen.body.useTailoredCv).toBe(true);
    expect(regen.body.draftSubject).toBe('Revize Konu');

    // Serve PDF safely
    const pdfRes = await request(app).get(`/api/opportunities/${created.body.id}/tailored-cv.pdf`);
    expect(pdfRes.status).toBe(200);

    // Reject path outside tailored-cvs directory
    db.saveOpportunityTailoring(created.body.id, {
      tailoringStatus: 'ready',
      tailoredCvPath: rawPdfPath, // outside tailored-cvs subdir!
    });
    const traversalRes = await request(app).get(`/api/opportunities/${created.body.id}/tailored-cv.pdf`);
    expect(traversalRes.status).toBe(403);

    // Restore valid path, then delete tailored file on disk to test fallback to raw CV during email approval
    const sendEmailSpy = vi.fn().mockResolvedValue({ messageId: '<1>' });
    const appWithMailer = createApp({
      db,
      storageDir: tmpDir,
      geminiService,
      tailoredPdfCompiler,
      mailer: { sendOpportunityEmail: sendEmailSpy, verifyConnection: vi.fn() },
    } as any);
    const emailOpp = db.upsertDiscoveredOpportunity({
      type: 'teknokent_email',
      dedupeKey: 'email:ik@simsoft.com.tr',
      title: 'SimSoft',
      company: 'SimSoft',
      city: 'Ankara',
      sourceUrl: 'https://simsoft.com.tr',
      applyMode: 'email',
      rawDescription: 'Go',
      recipientEmail: 'ik@simsoft.com.tr',
      emailType: 'hr',
    }).record;
    db.updateOpportunityEvaluation(emailOpp.id, {
      score: 90,
      reasoning: 'Uyumlu',
      selectedCvId: 1,
      draftSubject: 'Konu',
      draftBody: 'Gövde',
      status: 'pending_approval',
    });
    db.saveOpportunityTailoring(emailOpp.id, {
      tailoringStatus: 'ready',
      tailoredCvPath: path.join(tmpDir, 'tailored-cvs', 'missing.pdf'),
      useTailoredCv: true,
    });
    const approvedEmail = await request(appWithMailer).post(`/api/opportunities/${emailOpp.id}/approve`).send({});
    expect(approvedEmail.body.status).toBe('completed');
    expect(sendEmailSpy.mock.calls[0][0].cv.filePath).toBe(rawPdfPath);

    // Coach & setup routes
    const bootRes = await request(app).post('/api/profile/bootstrap-from-cvs').send({});
    expect(bootRes.status).toBe(200);
    expect(bootRes.body.languages).toContain('İngilizce');

    const prepRes = await request(app).post(`/api/opportunities/${created.body.id}/interview-prep`).send({});
    expect(prepRes.status).toBe(200);
    expect(prepRes.body.interviewPrep.companyBrief).toBe('SimSoft özet');

    const upskillRes = await request(app).post('/api/upskill/analyze').send({});
    expect(upskillRes.status).toBe(200);
    expect(upskillRes.body.topGaps[0].skill).toBe('Rust');
  });

  const passingFitBreakdown = {
    technicalSkills: 85,
    experienceMatch: 85,
    workModeLocation: 85,
    languageGateScore: 85,
    trMarketFit: 85,
    detectedLanguage: 'tr',
    languageGateStatus: 'pass',
    languageGateNote: '',
    dealBreakerTriggered: false,
    dealBreakerReason: null,
  };

  it('fact-checks the Reviewer against ALL uploaded CVs, not only the selected one', async () => {
    db.insertCv({
      label: 'Yan CV',
      originalName: 'yan.pdf',
      filePath: path.join(tmpDir, 'yan.pdf'),
      extractedText: 'React ve Next.js deneyimi, açık kaynak katkıları',
      isDefault: false,
    });
    const reviewSpy = vi.fn().mockResolvedValue({
      tailoredCvData: { language: 'tr', fullName: 'Deniz Kaya' },
      draftSubject: 'Revize Konu',
      draftBody: 'Revize Gövde',
      reviewerNotes: 'Doğrulandı',
    });
    const geminiService = {
      evaluateOpportunity: vi.fn().mockResolvedValue({
        score: 85,
        reasoning: 'Uyumlu',
        selectedCvId: 1,
        draftSubject: 'İlk Konu',
        draftBody: 'İlk Gövde',
        honestGaps: [],
        fitBreakdown: passingFitBreakdown,
      }),
      draftTailoredApplication: vi.fn().mockResolvedValue({
        tailoredCvData: { language: 'tr', fullName: 'Deniz Kaya' },
        draftSubject: 'Terzi Konu',
        draftBody: 'Terzi Gövde',
      }),
      reviewTailoredApplication: reviewSpy,
    };

    const app = createApp({
      db,
      storageDir: tmpDir,
      geminiService,
      tailoredPdfCompiler: {
        compileAndVerify: vi.fn().mockResolvedValue({
          pdfPath: path.join(tmpDir, 'tailored-cvs', 'opp-2-cv.pdf'),
          atsReport: { coveragePercent: 90, matchedKeywords: ['go'], honestGaps: [], contactLayerOk: true, pageCount: 1 },
        }),
      },
    } as any);

    const created = await request(app).post('/api/opportunities/manual-apply').send({
      title: 'Fullstack',
      company: 'Web A.Ş.',
      rawText: 'Go, React ve Next.js bilen mühendis arıyoruz.',
    });
    expect(created.status).toBe(201);
    expect(created.body.tailoringStatus).toBe('ready');

    expect(reviewSpy).toHaveBeenCalledTimes(1);
    const sourceCvText = reviewSpy.mock.calls[0][0].sourceCvText;
    expect(sourceCvText).toContain('[Ana CV]');
    expect(sourceCvText).toContain('[Yan CV]');
    expect(sourceCvText).toContain('Go ve TypeScript uzmanı');
    expect(sourceCvText).toContain('React ve Next.js deneyimi, açık kaynak katkıları');
  });

  it('rejects approval with 409 while the tailored CV is generating and proceeds once it is ready', async () => {
    const openTabSpy = vi.fn().mockResolvedValue(undefined);
    const sendEmailSpy = vi.fn().mockResolvedValue({ messageId: '<1>' });
    const app = createApp({
      db,
      storageDir: tmpDir,
      mailer: { sendOpportunityEmail: sendEmailSpy, verifyConnection: vi.fn() },
      browserManager: { openUrlInTab: openTabSpy, ensureContext: vi.fn(), resumeUserLogin: vi.fn() },
    } as any);

    // Mid-pipeline state exactly as the orchestrator leaves it: Step-1 evaluation
    // already moved the item to pending_approval, tailoring is still generating.
    const record = db.upsertDiscoveredOpportunity({
      type: 'manual_job',
      dedupeKey: 'job:https://example.com/ilango',
      title: 'Backend',
      company: 'Ex A.Ş.',
      city: 'Ankara',
      sourceUrl: 'https://example.com/ilango',
      applyMode: 'external',
      rawDescription: 'Go developer',
      recipientEmail: null,
      emailType: null,
    }).record;
    db.updateOpportunityEvaluation(record.id, {
      score: 85,
      reasoning: 'Uyumlu',
      selectedCvId: 1,
      draftSubject: 'Konu',
      draftBody: 'Gövde',
      status: 'pending_approval',
    });
    db.saveOpportunityTailoring(record.id, { tailoringStatus: 'generating' });

    const blocked = await request(app).post(`/api/opportunities/${record.id}/approve`).send({});
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toContain('hazırlanıyor');
    // Nothing was sent or submitted, and the item stays visible in the queue.
    expect(openTabSpy).not.toHaveBeenCalled();
    expect(sendEmailSpy).not.toHaveBeenCalled();
    const mid = db.getOpportunityById(record.id)!;
    expect(mid.status).toBe('pending_approval');
    expect(mid.tailoringStatus).toBe('generating');

    // Pipeline finishes -> approval proceeds normally.
    db.saveOpportunityTailoring(record.id, { tailoringStatus: 'ready' });
    const approved = await request(app).post(`/api/opportunities/${record.id}/approve`).send({});
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('completed');
    expect(openTabSpy).toHaveBeenCalledTimes(1);
    expect(sendEmailSpy).not.toHaveBeenCalled();
  });

  it('passes persisted Step-1 honestGaps to draftTailoredApplication when regenerating a quota_skipped opportunity', async () => {
    let failQuota = true;
    const draftSpy = vi.fn(async (_input: { honestGaps: string[] }) => {
      if (failQuota) throw new QuotaExhaustedError('429 daily limit');
      return {
        tailoredCvData: { language: 'tr' as const, fullName: 'Deniz Kaya' },
        draftSubject: 'Terzi Konu',
        draftBody: 'Terzi Gövde',
      };
    });
    const geminiService = {
      evaluateOpportunity: vi.fn().mockResolvedValue({
        score: 85,
        reasoning: 'Uyumlu',
        selectedCvId: 1,
        draftSubject: 'İlk Konu',
        draftBody: 'İlk Gövde',
        honestGaps: ['Kubernetes Operator', 'Rust'],
        fitBreakdown: passingFitBreakdown,
      }),
      draftTailoredApplication: draftSpy,
      reviewTailoredApplication: vi.fn().mockResolvedValue({
        tailoredCvData: { language: 'tr', fullName: 'Deniz Kaya' },
        draftSubject: 'Revize Konu',
        draftBody: 'Revize Gövde',
        reviewerNotes: 'Onaylandı',
      }),
    };

    const app = createApp({
      db,
      storageDir: tmpDir,
      geminiService,
      tailoredPdfCompiler: {
        compileAndVerify: vi.fn().mockResolvedValue({
          pdfPath: path.join(tmpDir, 'tailored-cvs', 'opp-3-cv.pdf'),
          atsReport: { coveragePercent: 90, matchedKeywords: ['go'], honestGaps: [], contactLayerOk: true, pageCount: 1 },
        }),
      },
    } as any);

    const created = await request(app).post('/api/opportunities/manual-apply').send({
      title: 'Backend',
      company: 'SimSoft',
      rawText: 'Go, Kubernetes Operator ve Rust deneyimi arıyoruz.',
    });
    expect(created.status).toBe(201);
    expect(created.body.status).toBe('pending_approval');
    expect(created.body.tailoringStatus).toBe('quota_skipped');

    failQuota = false;
    const regen = await request(app).post(`/api/opportunities/${created.body.id}/regenerate-cv`).send({});
    expect(regen.status).toBe(200);
    expect(regen.body.tailoringStatus).toBe('ready');

    // The regenerate call (draft call #2) must recover the Step-1 gaps persisted
    // in fitBreakdown — no PDF/atsReport exists on a quota_skipped record.
    expect(draftSpy).toHaveBeenCalledTimes(2);
    expect(draftSpy.mock.calls[1][0].honestGaps).toEqual(['Kubernetes Operator', 'Rust']);
  });

  it('feeds below_threshold Step-1 gaps into the upskill analysis input', async () => {
    const upskillSpy = vi.fn(
      async (_input: { opportunities: { title: string; fitBreakdown: { honestGaps?: string[] } | null }[] }) => ({
        analyzedCount: 1,
        topGaps: [
          {
            skill: 'Kubernetes Operator',
            frequency: 1,
            priority: 'high' as const,
            studyPlan: 'CKA sertifikasyonu',
          },
        ],
        summaryAdvice: 'Orkestrasyona odaklan.',
      }),
    );
    const geminiService = {
      evaluateOpportunity: vi.fn().mockResolvedValue({
        score: 30,
        reasoning: 'Eşiğin altında.',
        selectedCvId: 1,
        draftSubject: '',
        draftBody: '',
        honestGaps: ['Kubernetes Operator'],
        fitBreakdown: passingFitBreakdown,
      }),
      generateUpskillReport: upskillSpy,
    };
    const app = createApp({ db, storageDir: tmpDir, geminiService } as any);

    const created = await request(app).post('/api/opportunities/manual-apply').send({
      title: 'Platform Engineer',
      company: 'CloudTR',
      rawText: 'Kubernetes Operator deneyimi şart, Go plus.',
    });
    expect(created.status).toBe(201);
    expect(created.body.status).toBe('below_threshold');
    // No PDF was compiled for a below_threshold item; the gaps must be persisted
    // through fitBreakdown so the upskill analysis still sees them.
    expect(created.body.atsReport).toBeNull();
    expect(created.body.fitBreakdown.honestGaps).toEqual(['Kubernetes Operator']);

    const upskillRes = await request(app).post('/api/upskill/analyze').send({});
    expect(upskillRes.status).toBe(200);
    expect(upskillSpy).toHaveBeenCalledTimes(1);
    const analyzedOpp = upskillSpy.mock.calls[0][0].opportunities.find(
      (o: { title: string }) => o.title === 'Platform Engineer',
    );
    expect(analyzedOpp).toBeDefined();
    expect(analyzedOpp?.fitBreakdown?.honestGaps).toEqual(['Kubernetes Operator']);
  });
});
