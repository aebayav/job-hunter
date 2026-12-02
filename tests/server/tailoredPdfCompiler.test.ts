import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Browser } from 'playwright';
import {
  renderTailoredCvHtml,
  computeAtsReport,
  TailoredPdfCompiler,
} from '../../src/server/cv/tailoredPdfCompiler.js';

describe('TailoredPdfCompiler & ATS verification', () => {
  const sampleCv = {
    language: 'tr' as const,
    fullName: 'Çağrı Şahin <script>alert(1)</script>',
    targetHeadline: 'Kıdemli Yazılım Mühendisi — Dağıtık Sistemler & Go',
    contactLine: 'cagri@ornek.com · +90 555 111 22 33 · İstanbul',
    linksLine: 'github.com/cagri · linkedin.com/in/cagri',
    summary: 'Yüksek ölçekli mikroservis ve mesajlaşma altyapıları geliştirir.',
    experience: [
      {
        role: 'Kıdemli Mühendis',
        company: 'Örnek A.Ş.',
        period: '2022–2026',
        location: 'İstanbul',
        bullets: ['PostgreSQL ve Kafka ile günlük 10M olay işledi.'],
      },
    ],
    projects: [{ name: 'Dağıtık İzleme', detail: 'OpenTelemetry tabanlı izleme hattı' }],
    skills: [{ category: 'Backend', items: ['TypeScript', 'Go', 'PostgreSQL', 'Kafka'] }],
    education: [{ degree: 'Bilgisayar Mühendisliği', school: 'ODTÜ', year: '2022' }],
    languages: ['Türkçe (Anadil)', 'İngilizce (C1)'],
  };

  it('escapes HTML injection while preserving Turkish characters (ğüşiöçİĞÜŞÖÇ) and adapts section titles for TR/EN', () => {
    const htmlTr = renderTailoredCvHtml(sampleCv);
    expect(htmlTr).toContain('Çağrı Şahin');
    expect(htmlTr).toContain('Deneyim');
    expect(htmlTr).not.toContain('<script>');
    expect(htmlTr).toContain('&lt;script&gt;');

    const htmlEn = renderTailoredCvHtml({ ...sampleCv, language: 'en' });
    expect(htmlEn).toContain('Experience');
    expect(htmlEn).toContain('Technical Skills');
  });

  it('re-renders in compact mode when first compile exceeds 2 pages and computes ATS report', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-tailored-'));
    const htmlCalls: string[] = [];
    const htmlToPdf = vi.fn(async (html: string) => {
      htmlCalls.push(html);
      return new Uint8Array(Buffer.from('%PDF-1.4 simulated'));
    });
    let inspectCall = 0;
    const pdfInspector = vi.fn(async () => {
      inspectCall++;
      return {
        pageCount: inspectCall === 1 ? 3 : 2,
        text: 'Çağrı Şahin cagri@ornek.com +90 555 111 22 33 TypeScript Go PostgreSQL Kafka',
      };
    });

    const compiler = new TailoredPdfCompiler({ outputDir: tmpDir, htmlToPdf, pdfInspector });
    const result = await compiler.compileAndVerify({
      opportunityId: 42,
      cvData: sampleCv,
      profile: { email: 'cagri@ornek.com', phone: '+90 555 111 22 33' } as any,
      postingText: 'We need TypeScript, Go, PostgreSQL, Kafka, and Rust experience.',
      honestGaps: ['Rust'],
    });

    expect(htmlCalls).toHaveLength(2);
    expect(result.atsReport.pageCount).toBe(2);
    expect(result.atsReport.contactLayerOk).toBe(true);
    expect(result.atsReport.matchedKeywords).toEqual(
      expect.arrayContaining(['typescript', 'postgresql', 'kafka']),
    );
    expect(result.atsReport.honestGaps).toContain('Rust');
    expect(fs.existsSync(result.pdfPath)).toBe(true);
    await compiler.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('flags contactLayerOk=false when neither email nor phone survives in extracted PDF text', () => {
    const report = computeAtsReport({
      extractedPdfText: 'Sadece isim ve beceriler TypeScript',
      pageCount: 1,
      postingText: 'TypeScript developer',
      candidateEmail: 'cagri@ornek.com',
      candidatePhone: '+90 555 111 22 33',
      declaredHonestGaps: [],
    });
    expect(report.contactLayerOk).toBe(false);
  });

  it('relaunches the headless browser after a failed launch or a crash instead of caching the dead promise', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-tailored-relaunch-'));
    const disconnectedHandlers: Record<string, () => void> = {};
    const pageMock = {
      setContent: vi.fn(async () => undefined),
      pdf: vi.fn(async () => new Uint8Array(Buffer.from('%PDF-1.4 relaunched'))),
      close: vi.fn(async () => undefined),
    };
    const browserMock = {
      newPage: vi.fn(async () => pageMock),
      on: vi.fn((event: string, handler: () => void) => {
        disconnectedHandlers[event] = handler;
      }),
      close: vi.fn(async () => undefined),
    };
    let launchCalls = 0;
    const browserLauncher = vi.fn(async (): Promise<Browser> => {
      launchCalls += 1;
      if (launchCalls === 1) throw new Error('chromium launch failed');
      return browserMock as unknown as Browser;
    });
    const pdfInspector = vi.fn(async () => ({ text: 'TypeScript Go', pageCount: 1 }));
    const compiler = new TailoredPdfCompiler({ outputDir: tmpDir, browserLauncher, pdfInspector });
    const params = {
      opportunityId: 77,
      cvData: sampleCv,
      profile: { email: '', phone: '' } as any,
      postingText: 'TypeScript developer',
      honestGaps: [],
    };

    // First compile: launch fails and must reject (not cache the failure).
    await expect(compiler.compileAndVerify(params)).rejects.toThrow('chromium launch failed');

    // Second compile: the rejected promise was dropped, so a fresh launch succeeds.
    const second = await compiler.compileAndVerify(params);
    expect(launchCalls).toBe(2);
    expect(second.atsReport.pageCount).toBe(1);
    expect(fs.existsSync(second.pdfPath)).toBe(true);

    // Third compile after the browser crashes (disconnected): relaunch again.
    disconnectedHandlers['disconnected']();
    const third = await compiler.compileAndVerify(params);
    expect(launchCalls).toBe(3);
    expect(third.atsReport.contactLayerOk).toBe(true);

    await compiler.close();
    expect(browserMock.close).toHaveBeenCalledTimes(1);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
