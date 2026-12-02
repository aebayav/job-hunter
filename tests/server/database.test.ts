import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { AppDatabase, normalizeJobUrl, normalizeEmail } from '../../src/server/db/database.js';

describe('AppDatabase & deduplication', () => {
  let db: AppDatabase;
  beforeEach(() => { db = new AppDatabase(':memory:'); });
  afterEach(() => { db.close(); });

  it('strips tracking params from LinkedIn and Kariyer.net URLs into stable dedupeKey', () => {
    const a = normalizeJobUrl('https://www.linkedin.com/jobs/view/123456/?trk=public_jobs&refId=abc');
    const b = normalizeJobUrl('https://www.linkedin.com/jobs/view/123456?utm_source=share');
    expect(a).toBe(b);
  });

  it('normalizes mailto links and blocks duplicate insert once completed or rejected', () => {
    expect(normalizeEmail('mailto:IK@SimSoft.com.tr?subject=Basvuru')).toBe('ik@simsoft.com.tr');
    const first = db.upsertDiscoveredOpportunity({
      type: 'teknokent_email',
      dedupeKey: 'email:ik@simsoft.com.tr',
      title: 'SimSoft Yazılım',
      company: 'SimSoft',
      city: 'Ankara',
      sourceUrl: 'https://simsoft.com.tr/kariyer',
      applyMode: 'email',
      rawDescription: 'Savunma ve simülasyon yazılımları',
      recipientEmail: 'ik@simsoft.com.tr',
      emailType: 'hr',
    });
    expect(first.inserted).toBe(true);
    db.setOpportunityStatus(first.record.id, 'completed');
    expect(db.isTargetBlocked('email:ik@simsoft.com.tr')).toBe(true);

    const duplicate = db.upsertDiscoveredOpportunity({
      type: 'teknokent_email',
      dedupeKey: 'email:ik@simsoft.com.tr',
      title: 'SimSoft Yazılım',
      company: 'SimSoft',
      city: 'Ankara',
      sourceUrl: 'https://simsoft.com.tr/iletisim',
      applyMode: 'email',
      rawDescription: 'Tekrar bulundu',
      recipientEmail: 'ik@simsoft.com.tr',
      emailType: 'hr',
    });
    expect(duplicate.inserted).toBe(false);
    expect(duplicate.record.status).toBe('completed');
  });

  it('seeds default settings (gemini-3.5-flash-lite, 10 RPM, 50 threshold) and Turkish prompts', () => {
    const settings = db.getSettings();
    expect(settings.geminiModel).toBe('gemini-3.5-flash-lite');
    expect(settings.rpmLimit).toBe(10);
    expect(settings.minScoreThreshold).toBe(50);
    expect(settings.jobPrompt.length).toBeGreaterThan(20);
    expect(settings.teknokentPrompt.length).toBeGreaterThan(20);
  });
});

describe('AppDatabase terminal status guard', () => {
  let db: AppDatabase;
  const newOpportunity = (dedupeKey: string) => ({
    type: 'teknokent_email' as const,
    dedupeKey,
    title: 'Firma',
    company: 'Firma',
    city: 'Ankara',
    sourceUrl: 'https://firma.com.tr',
    applyMode: 'email' as const,
    rawDescription: 'Yazılım',
    recipientEmail: 'ik@firma.com.tr',
    emailType: 'hr' as const,
  });
  const evaluation = (status: 'pending_approval' | 'discovered') => ({
    score: 90,
    reasoning: 'Uyum yüksek',
    selectedCvId: null,
    draftSubject: 'Başvuru',
    draftBody: 'Merhaba',
    status,
  });
  beforeEach(() => { db = new AppDatabase(':memory:'); });
  afterEach(() => { db.close(); });

  it.each(['completed', 'rejected'] as const)('updateOpportunityEvaluation cannot reopen a %s target', (terminal) => {
    const { record } = db.upsertDiscoveredOpportunity(newOpportunity(`email:${terminal}@firma.com.tr`));
    db.setOpportunityStatus(record.id, terminal);

    const after = db.updateOpportunityEvaluation(record.id, evaluation('pending_approval'));
    expect(after.status).toBe(terminal);
    expect(after.score).toBeNull();
    expect(db.isTargetBlocked(record.dedupeKey)).toBe(true);
  });

  it.each(['completed', 'rejected'] as const)('setOpportunityStatus cannot reopen a %s target', (terminal) => {
    const { record } = db.upsertDiscoveredOpportunity(newOpportunity(`email:${terminal}2@firma.com.tr`));
    db.setOpportunityStatus(record.id, terminal);

    const after = db.setOpportunityStatus(record.id, 'discovered', { errorMessage: 'yeniden' });
    expect(after.status).toBe(terminal);
    expect(after.errorMessage).toBeNull();
    expect(db.isTargetBlocked(record.dedupeKey)).toBe(true);
  });

  it('still allows non-terminal transitions through both methods', () => {
    const { record } = db.upsertDiscoveredOpportunity(newOpportunity('email:flow@firma.com.tr'));

    expect(db.updateOpportunityEvaluation(record.id, evaluation('pending_approval')).status).toBe('pending_approval');
    expect(db.setOpportunityStatus(record.id, 'approved_executing').status).toBe('approved_executing');
    expect(db.setOpportunityStatus(record.id, 'failed', { errorMessage: 'SMTP hatası' }).status).toBe('failed');
    expect(db.setOpportunityStatus(record.id, 'pending_approval').status).toBe('pending_approval');
    expect(db.isTargetBlocked(record.dedupeKey)).toBe(false);
  });
});
