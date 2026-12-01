import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppDatabase } from '../../src/server/db/database.js';
import { CvService, EmptyPdfTextError } from '../../src/server/cv/pdfExtractor.js';

describe('CvService & PDF extraction', () => {
  let db: AppDatabase;
  let tmpDir: string;

  beforeEach(() => {
    db = new AppDatabase(':memory:');
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-cv-'));
  });
  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects scanned or empty-text PDFs with EmptyPdfTextError and writes nothing to DB', async () => {
    const svc = new CvService(db, tmpDir, async () => '   \n  ');
    await expect(
      svc.uploadCv({ originalName: 'scan.pdf', label: 'Backend CV', buffer: Buffer.from('%PDF-1.4') })
    ).rejects.toThrow(EmptyPdfTextError);
    expect(db.listCvs()).toHaveLength(0);
  });

  it('stores PDF on disk and saves extracted text and label in SQLite', async () => {
    const svc = new CvService(db, tmpDir, async () => 'Ad Soyad - Senior TypeScript & Go Developer');
    const saved = await svc.uploadCv({
      originalName: 'ozgecmis.pdf',
      label: 'Backend CV',
      buffer: Buffer.from('%PDF-1.4 dummy'),
      isDefault: true,
    });
    expect(saved.label).toBe('Backend CV');
    expect(fs.existsSync(saved.filePath)).toBe(true);
    expect(db.listCvs()).toHaveLength(1);
  });

  it('removes the stored PDF and rethrows when the DB insert fails', async () => {
    vi.spyOn(db, 'insertCv').mockImplementation(() => {
      throw new Error('insert failed');
    });
    const svc = new CvService(db, tmpDir, async () => 'Ad Soyad - Senior TypeScript & Go Developer');
    await expect(
      svc.uploadCv({ originalName: 'ozgecmis.pdf', label: 'Backend CV', buffer: Buffer.from('%PDF-1.4 dummy') })
    ).rejects.toThrow('insert failed');
    expect(fs.readdirSync(tmpDir)).toHaveLength(0);
  });
});
