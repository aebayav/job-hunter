import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { extractText } from 'unpdf';
import type { AppDatabase } from '../db/database.js';
import type { CvRecord } from '../../shared/types.js';

const MIN_NON_WHITESPACE_CHARS = 20;

export class EmptyPdfTextError extends Error {
  constructor() {
    super('PDF içerisinden okunabilir metin çıkarılamadı (taranmış görsel olabilir).');
    this.name = 'EmptyPdfTextError';
  }
}

export async function extractTextFromPdfBuffer(buffer: Uint8Array): Promise<string> {
  const { text } = await extractText(new Uint8Array(buffer), { mergePages: true });
  return Array.isArray(text) ? text.join('\n') : text;
}

export class CvService {
  constructor(
    private readonly db: AppDatabase,
    private readonly storageDir: string,
    private readonly pdfTextExtractor: (buffer: Uint8Array) => Promise<string> = extractTextFromPdfBuffer,
  ) {}

  async uploadCv(params: { originalName: string; label: string; buffer: Buffer; isDefault?: boolean }): Promise<CvRecord> {
    const text = await this.pdfTextExtractor(params.buffer);
    if (text.replace(/\s/g, '').length < MIN_NON_WHITESPACE_CHARS) {
      throw new EmptyPdfTextError();
    }

    fs.mkdirSync(this.storageDir, { recursive: true });
    const filePath = path.join(this.storageDir, `${randomUUID()}.pdf`);
    fs.writeFileSync(filePath, params.buffer);

    try {
      return this.db.insertCv({
        label: params.label,
        originalName: params.originalName,
        filePath,
        extractedText: text,
        isDefault: params.isDefault,
      });
    } catch (error) {
      fs.rmSync(filePath, { force: true });
      throw error;
    }
  }

  removeCv(id: number): void {
    const cv = this.db.getCvById(id);
    if (cv) {
      fs.rmSync(cv.filePath, { force: true });
    }
    this.db.deleteCv(id);
  }
}
