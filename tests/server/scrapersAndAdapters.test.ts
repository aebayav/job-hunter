import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractAndClassifyEmails, passesLocalPreFilter } from '../../src/server/browser/adapters/teknokentScraper.js';
import { decideEasyApplyStepAction } from '../../src/server/browser/adapters/linkedinAdapter.js';
import { seedTechnoparksIfEmpty, SEEDED_TECHNOPARKS } from '../../src/server/browser/adapters/teknokentDirectory.js';
import { AppDatabase } from '../../src/server/db/database.js';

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

describe('Technopark seeding & the custom badge', () => {
  let db: AppDatabase;

  beforeEach(() => {
    db = new AppDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('seeds built-in technoparks as non-custom while user-added rows stay custom', () => {
    seedTechnoparksIfEmpty(db);

    const seeded = db.listTechnoparks();
    expect(seeded).toHaveLength(SEEDED_TECHNOPARKS.length);
    for (const technopark of seeded) {
      expect(technopark.isCustom).toBe(false); // no "özel" badge for the 15 built-ins
    }

    const added = db.addCustomTechnopark({ city: 'Ankara', name: 'Benim Parkım', directoryUrl: 'https://x.example/rehber' });
    expect(added.isCustom).toBe(true);

    // A later boot must not overwrite either kind (seeding only fills an empty table).
    seedTechnoparksIfEmpty(db);
    expect(db.listTechnoparks()).toHaveLength(SEEDED_TECHNOPARKS.length + 1);
    expect(db.listTechnoparks().find((t) => t.name === 'Benim Parkım')!.isCustom).toBe(true);
  });

  it('moves built-in rows off retired directory URLs on later boots, never touching custom rows', () => {
    const retired = 'https://www.teknoparkankara.com.tr/firma-rehberi';
    db.addCustomTechnopark({ city: 'Ankara', name: 'Teknopark Ankara', directoryUrl: retired, isCustom: false });
    db.addCustomTechnopark({ city: 'Ankara', name: 'Kendi kaydım', directoryUrl: retired });

    seedTechnoparksIfEmpty(db);

    const rows = db.listTechnoparks('Ankara');
    expect(rows.find((t) => t.name === 'Teknopark Ankara')!.directoryUrl).toBe('https://www.teknoparkankara.com.tr/firmalar');
    expect(rows.find((t) => t.name === 'Kendi kaydım')!.directoryUrl).toBe(retired);
  });
});
