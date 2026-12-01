import { describe, it, expect, vi } from 'vitest';
import { extractAndClassifyEmails, passesLocalPreFilter } from '../../src/server/browser/adapters/teknokentScraper.js';
import { decideEasyApplyStepAction } from '../../src/server/browser/adapters/linkedinAdapter.js';

describe('Email classification & adapter custom-question pause rules', () => {
  it('filters out image/sentry false positives, strips mailto params, and prioritizes HR emails over general emails', () => {
    const html = `
      <img src="hero@2x.png" />
      <span>error@o1234.ingest.sentry.io</span>
      <p>İletişim: info@ornekteknoloji.com.tr ve kariyer@ornekteknoloji.com.tr</p>
    `;
    const mailtos = ['mailto:IK@OrnekTeknoloji.com.tr?subject=Basvuru'];
    const found = extractAndClassifyEmails(html, mailtos);

    expect(found.map((f) => f.email)).toEqual([
      'ik@ornekteknoloji.com.tr',
      'kariyer@ornekteknoloji.com.tr',
      'info@ornekteknoloji.com.tr',
    ]);
    expect(found[0].emailType).toBe('hr');
    expect(found[2].emailType).toBe('general');
  });

  it('pauses before final submit when custom employer screening questions are encountered', () => {
    expect(
      decideEasyApplyStepAction({ hasSubmitButton: true, customQuestionsDetected: true })
    ).toBe('pause_for_review');

    expect(
      decideEasyApplyStepAction({ hasSubmitButton: true, customQuestionsDetected: false })
    ).toBe('submit_immediately');
  });

  it('applies cheap local keyword pre-filter when filter keywords are provided', () => {
    expect(passesLocalPreFilter('Gömülü Sistemler ve Savunma Yazılımları A.Ş.', ['yazılım', 'backend'])).toBe(true);
    expect(passesLocalPreFilter('Organik Tarım ve Gübre Teknolojileri', ['yazılım', 'backend'])).toBe(false);
    expect(passesLocalPreFilter('Herhangi Bir Firma', [])).toBe(true);
  });
});
