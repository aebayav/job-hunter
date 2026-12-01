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

  it('seeds default settings (gemini-2.5-flash, 10 RPM, 50 threshold) and Turkish prompts', () => {
    const settings = db.getSettings();
    expect(settings.geminiModel).toBe('gemini-2.5-flash');
    expect(settings.rpmLimit).toBe(10);
    expect(settings.minScoreThreshold).toBe(50);
    expect(settings.jobPrompt.length).toBeGreaterThan(20);
    expect(settings.teknokentPrompt.length).toBeGreaterThan(20);
  });
});
