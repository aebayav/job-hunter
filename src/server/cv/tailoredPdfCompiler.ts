import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser } from 'playwright';
import { extractText } from 'unpdf';
import type { AtsReport, CandidateProfile, TailoredCvData } from '../../shared/types.js';

const STOPWORDS = new Set([
  // English common prose words
  'the', 'and', 'for', 'with', 'you', 'your', 'our', 'are', 'will', 'that', 'this', 'from', 'have',
  'has', 'need', 'looking', 'experience', 'years', 'year', 'team', 'work', 'working', 'role', 'job',
  'strong', 'good', 'knowledge', 'ability', 'skills', 'skill', 'plus', 'preferred', 'required',
  'must', 'into', 'about', 'more', 'who', 'what', 'when', 'where', 'their', 'they', 'them', 'also',
  // Turkish common prose words
  'için', 'ile', 'bir', 'veya', 'olan', 'olarak', 'üzere', 'göre', 'daha', 'çok', 'iyi', 'yeni',
  'ekip', 'iş', 'ilan', 'arıyoruz', 'aranmaktadır', 'sahip', 'tercihen', 'mezun', 'yıl', 'deneyim',
  'deneyimli', 'bilgi', 'konusunda', 'alanında', 'takım', 'çalışma', 'uygun', 'ilgili', 'geliştirme',
]);

function escapeHtml(value: string): string {
  return (value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeForMatch(text: string): string {
  return text.toLocaleLowerCase('tr-TR');
}

function extractSalientKeywords(postingText: string): string[] {
  const rawTokens = postingText.match(/[A-Za-zÇĞİÖŞÜçğıöşü][A-Za-z0-9ÇĞİÖŞÜçğıöşü+#.-]{1,28}/g) ?? [];
  const counts = new Map<string, number>();

  for (const raw of rawTokens) {
    const cleaned = raw.replace(/^[.-]+|[.-]+$/g, '');
    if (cleaned.length < 2) continue;
    const lower = normalizeForMatch(cleaned);
    if (STOPWORDS.has(lower)) continue;
    // Prioritize technical-looking tokens (capitalized inside prose, symbols like C++/Node.js/.NET, or >=4 chars)
    const looksTechnical =
      /[+#.]/.test(cleaned) ||
      /[A-Z]/.test(cleaned.slice(1)) ||
      /^(go|ai|ml|qa|ui|ux|sql|aws|gcp|k8s|llm|rag|api|git|css|jwt|sso|erp|crm)$/i.test(cleaned) ||
      cleaned.length >= 4;
    if (!looksTechnical) continue;
    counts.set(lower, (counts.get(lower) ?? 0) + 1);
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 24)
    .map(([token]) => token);
}

export function renderTailoredCvHtml(cvData: TailoredCvData, opts: { compact?: boolean } = {}): string {
  const compact = opts.compact === true;
  const isEn = cvData.language === 'en';
  const labels = isEn
    ? {
        summary: 'Summary',
        experience: 'Experience',
        projects: 'Selected Projects',
        skills: 'Technical Skills',
        education: 'Education',
        languages: 'Languages',
      }
    : {
        summary: 'Özet',
        experience: 'Deneyim',
        projects: 'Seçili Projeler',
        skills: 'Teknik Yetkinlikler',
        education: 'Eğitim',
        languages: 'Diller',
      };

  const baseFontPt = compact ? '9.2pt' : '10pt';
  const lineHeight = compact ? '1.32' : '1.42';
  const sectionGap = compact ? '8px' : '12px';
  const pageMargin = compact ? '9mm 12mm' : '12mm 15mm';

  const expHtml = (cvData.experience ?? [])
    .map(
      (item) => `
      <div class="entry">
        <div class="entry-head">
          <div><strong>${escapeHtml(item.role)}</strong> — <span class="company">${escapeHtml(item.company)}</span></div>
          <div class="meta">${escapeHtml(item.period)}${item.location ? ` · ${escapeHtml(item.location)}` : ''}</div>
        </div>
        <ul>
          ${(item.bullets ?? []).map((b) => `<li>${escapeHtml(b)}</li>`).join('')}
        </ul>
      </div>`,
    )
    .join('');

  const projHtml = (cvData.projects ?? [])
    .map(
      (p) => `<div class="project-row"><strong>${escapeHtml(p.name)}:</strong> ${escapeHtml(p.detail)}</div>`,
    )
    .join('');

  const skillsHtml = (cvData.skills ?? [])
    .map(
      (g) =>
        `<div class="skill-row"><strong>${escapeHtml(g.category)}:</strong> ${(g.items ?? []).map(escapeHtml).join(', ')}</div>`,
    )
    .join('');

  const eduHtml = (cvData.education ?? [])
    .map(
      (e) => `
      <div class="entry-head">
        <div><strong>${escapeHtml(e.degree)}</strong> — ${escapeHtml(e.school)}</div>
        <div class="meta">${escapeHtml(e.year)}</div>
      </div>`,
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="${isEn ? 'en' : 'tr'}">
<head>
  <meta charset="utf-8" />
  <style>
    @page { size: A4; margin: ${pageMargin}; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      color: #16191d;
      background: #ffffff;
      font-family: 'Segoe UI', Calibri, Arial, sans-serif;
      font-size: ${baseFontPt};
      line-height: ${lineHeight};
    }
    header {
      border-bottom: 1.5px solid #1f3a52;
      padding-bottom: 7px;
      margin-bottom: ${sectionGap};
    }
    h1 {
      margin: 0;
      font-size: ${compact ? '17pt' : '19pt'};
      font-weight: 700;
      color: #112233;
      letter-spacing: -0.2px;
    }
    .headline {
      margin-top: 2px;
      font-size: ${compact ? '10pt' : '10.8pt'};
      font-weight: 600;
      color: #1f3a52;
    }
    .contact {
      margin-top: 4px;
      font-size: 8.8pt;
      color: #3d4652;
    }
    section {
      margin-top: ${sectionGap};
    }
    h2 {
      margin: 0 0 5px 0;
      font-size: 9.8pt;
      text-transform: uppercase;
      letter-spacing: 0.6px;
      color: #1f3a52;
      border-bottom: 1px solid #d7dde5;
      padding-bottom: 2px;
      break-after: avoid;
    }
    p.summary {
      margin: 0;
      color: #222831;
    }
    .entry {
      margin-bottom: ${compact ? '6px' : '9px'};
      break-inside: avoid;
    }
    .entry-head {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 12px;
    }
    .company { color: #2b3a4a; font-weight: 600; }
    .meta { font-size: 8.6pt; color: #525d6b; white-space: nowrap; }
    ul {
      margin: 3px 0 0 0;
      padding-left: 16px;
    }
    li { margin-bottom: 2px; }
    .skill-row, .project-row {
      margin-bottom: 3px;
      break-inside: avoid;
    }
  </style>
</head>
<body>
  <header>
    <h1>${escapeHtml(cvData.fullName)}</h1>
    ${cvData.targetHeadline ? `<div class="headline">${escapeHtml(cvData.targetHeadline)}</div>` : ''}
    ${cvData.contactLine ? `<div class="contact">${escapeHtml(cvData.contactLine)}</div>` : ''}
    ${cvData.linksLine ? `<div class="contact">${escapeHtml(cvData.linksLine)}</div>` : ''}
  </header>

  ${cvData.summary ? `<section><h2>${labels.summary}</h2><p class="summary">${escapeHtml(cvData.summary)}</p></section>` : ''}
  ${expHtml ? `<section><h2>${labels.experience}</h2>${expHtml}</section>` : ''}
  ${projHtml ? `<section><h2>${labels.projects}</h2>${projHtml}</section>` : ''}
  ${skillsHtml ? `<section><h2>${labels.skills}</h2>${skillsHtml}</section>` : ''}
  ${eduHtml ? `<section><h2>${labels.education}</h2>${eduHtml}</section>` : ''}
  ${
    cvData.languages && cvData.languages.length > 0
      ? `<section><h2>${labels.languages}</h2><div class="skill-row">${cvData.languages.map(escapeHtml).join(' · ')}</div></section>`
      : ''
  }
</body>
</html>`;
}

export function computeAtsReport(params: {
  extractedPdfText: string;
  pageCount: number;
  postingText: string;
  candidateEmail: string;
  candidatePhone: string;
  declaredHonestGaps: string[];
}): AtsReport {
  const normalizedPdf = normalizeForMatch(params.extractedPdfText);
  const keywords = extractSalientKeywords(params.postingText);

  const matchedKeywords = keywords.filter((kw) => normalizedPdf.includes(kw));
  const coveragePercent =
    keywords.length === 0 ? 100 : Math.round((matchedKeywords.length / keywords.length) * 100);

  const emailClean = params.candidateEmail.trim().toLowerCase();
  const phoneDigits = params.candidatePhone.replace(/\D/g, '');
  const pdfDigits = params.extractedPdfText.replace(/\D/g, '');

  const hasEmail = emailClean.length > 0 && normalizedPdf.includes(emailClean);
  const hasPhone = phoneDigits.length >= 7 && pdfDigits.includes(phoneDigits.slice(-7));
  const noContactConfigured = emailClean.length === 0 && phoneDigits.length < 7;

  return {
    coveragePercent,
    matchedKeywords,
    honestGaps: [...new Set(params.declaredHonestGaps)],
    contactLayerOk: noContactConfigured || hasEmail || hasPhone,
    pageCount: params.pageCount,
  };
}

async function defaultInspectPdf(buffer: Uint8Array): Promise<{ text: string; pageCount: number }> {
  const res = await extractText(new Uint8Array(buffer), { mergePages: false });
  const pages = Array.isArray(res.text) ? res.text : [String(res.text ?? '')];
  return {
    text: pages.join('\n'),
    pageCount: res.totalPages ?? pages.length,
  };
}

function defaultLaunchHeadlessBrowser(): Promise<Browser> {
  return chromium.launch({ headless: true }).catch(async () => {
    return chromium.launch({ headless: true, channel: 'chrome' });
  });
}

export class TailoredPdfCompiler {
  private readonly outputDir: string;
  private readonly htmlToPdfFn?: (html: string) => Promise<Uint8Array>;
  private readonly pdfInspector: (buffer: Uint8Array) => Promise<{ text: string; pageCount: number }>;
  private readonly browserLauncher: () => Promise<Browser>;
  private browserPromise: Promise<Browser> | null = null;

  constructor(opts: {
    outputDir: string;
    htmlToPdf?: (html: string) => Promise<Uint8Array>;
    pdfInspector?: (buffer: Uint8Array) => Promise<{ text: string; pageCount: number }>;
    browserLauncher?: () => Promise<Browser>;
  }) {
    this.outputDir = opts.outputDir;
    this.htmlToPdfFn = opts.htmlToPdf;
    this.pdfInspector = opts.pdfInspector ?? defaultInspectPdf;
    this.browserLauncher = opts.browserLauncher ?? defaultLaunchHeadlessBrowser;
  }

  async compileAndVerify(params: {
    opportunityId: number;
    cvData: TailoredCvData;
    profile: CandidateProfile;
    postingText: string;
    honestGaps: string[];
  }): Promise<{ pdfPath: string; atsReport: AtsReport }> {
    fs.mkdirSync(this.outputDir, { recursive: true });
    const render = this.htmlToPdfFn ?? ((html: string) => this.renderWithHeadlessChromium(html));

    let pdfBytes = await render(renderTailoredCvHtml(params.cvData, { compact: false }));
    let inspected = await this.pdfInspector(pdfBytes);

    if (inspected.pageCount > 2) {
      pdfBytes = await render(renderTailoredCvHtml(params.cvData, { compact: true }));
      inspected = await this.pdfInspector(pdfBytes);
    }

    const pdfPath = path.join(this.outputDir, `opp-${params.opportunityId}-cv.pdf`);
    fs.writeFileSync(pdfPath, pdfBytes);

    const atsReport = computeAtsReport({
      extractedPdfText: inspected.text,
      pageCount: inspected.pageCount,
      postingText: params.postingText,
      candidateEmail: params.profile.email ?? '',
      candidatePhone: params.profile.phone ?? '',
      declaredHonestGaps: params.honestGaps,
    });

    return { pdfPath, atsReport };
  }

  async close(): Promise<void> {
    if (this.browserPromise) {
      const browser = await this.browserPromise.catch(() => null);
      this.browserPromise = null;
      await browser?.close().catch(() => undefined);
    }
  }

  private async getBrowser(): Promise<Browser> {
    if (!this.browserPromise) {
      const launchPromise = this.browserLauncher();
      this.browserPromise = launchPromise;
      void launchPromise.then(
        (browser) => {
          // A crashed/killed headless Chromium must relaunch on the next compile
          // instead of serving a dead browser promise forever.
          browser.on('disconnected', () => {
            if (this.browserPromise === launchPromise) this.browserPromise = null;
          });
        },
        () => {
          // Launch failed: drop the rejected promise so the next compile
          // retries a fresh launch; the current caller still sees the error.
          if (this.browserPromise === launchPromise) this.browserPromise = null;
        },
      );
    }
    return this.browserPromise;
  }

  private async renderWithHeadlessChromium(html: string): Promise<Uint8Array> {
    const browser = await this.getBrowser();
    const page = await browser.newPage();
    try {
      await page.setContent(html, { waitUntil: 'load' });
      const buf = await page.pdf({
        format: 'A4',
        printBackground: true,
      });
      return new Uint8Array(buf);
    } finally {
      await page.close().catch(() => undefined);
    }
  }
}
