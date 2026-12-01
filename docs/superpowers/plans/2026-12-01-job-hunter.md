# Job Hunter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a local-first, human-in-the-loop job search and Turkish Technopark HR outreach application powered by the free Gemini API, a persistent headed Playwright browser, SMTP email delivery, and a Master-Detail approval inbox UI.

**Architecture:** A single long-lived Node.js (TypeScript/Express) server owns a `node:sqlite` database, a sliding-window rate-limited `@google/genai` service, a serialized headed Playwright persistent context (`data/browser-profile`), and a `nodemailer` SMTP sender, streaming live operational state to a React (Vite) frontend via Server-Sent Events (SSE). Every job application and HR email stops in a `pending_approval` inbox (and pauses at `waiting_form_review` if employer-specific screening questions appear) so nothing is ever submitted without explicit user approval.

**Tech Stack:** Node.js v26+ (`node:sqlite`), TypeScript, Express 5, Multer, `unpdf`, `@google/genai`, Playwright (`chromium`), `nodemailer`, React 19, Vite, Vitest + `@testing-library/react` + `supertest`.

**Spec:** `docs/superpowers/specs/2026-12-01-job-hunter-design.md`

## Global Constraints

- Platform: Windows PowerShell; always invoke npm/npx as `npm.cmd` and `npx.cmd` (PowerShell script policy blocks `npm.ps1`).
- Node runtime: Node.js v26.13+ built-in `node:sqlite` (`DatabaseSync`) — do not install native C++ addons like `better-sqlite3`.
- Approval hard rule: Zero job submissions and zero SMTP emails without an explicit user approval call (`POST /api/opportunities/:id/approve` and, when `status === 'waiting_form_review'`, `POST /api/opportunities/:id/confirm-submit`).
- Anti-bot / CAPTCHA hard rule: Never attempt to solve or bypass CAPTCHAs or login walls; immediately pause the browser task in `'waiting_for_user_login'` and wait for user resume.
- Gemini Free Tier protection: Default model `'gemini-2.5-flash'`, default rate limit `10` RPM (`6000ms` spacing), default match threshold `50`.
- Deduplication: Normalize job URLs (strip tracking query params) and normalize email addresses (lowercase, strip `mailto:` and query strings); never re-apply or re-email a `'completed'` or `'rejected'` target.
- UI design quality: Before implementing UI in Task 8, read and follow both `C:\Users\abaya\.gemini\config\skills\frontend-design\SKILL.md` and `C:\Users\abaya\.gemini\config\skills\unslop\SKILL.md` (Master-Detail Option A layout; Turkish UI copy; no purple gradients, neon glows, or emoji clutter).
- Secrets & runtime data: `.gitignore` must exclude `node_modules/`, `dist/`, `data/`, `.env`, and `.superpowers/`.

## Review Focus

- Asset/tracking strings masquerading as emails on company sites (`banner@2x.png`, `logo@3x.webp`, `abc@sentry.io`, `mailto:ik@firma.com?subject=CV`) must be filtered/sanitized so only real addresses enter the queue (pinned in Task 6).
- Scanned or empty-text PDF uploads must fail cleanly with HTTP `422` and a clear Turkish error message instead of storing blank CV text that blinds Gemini (pinned in Task 2).
- Gemini HTTP `429` rate-limit errors must trigger retry backoff in `RateLimitQueue` and, if exhausted (daily RPD cap), leave the opportunity in `'discovered'` status rather than crashing the scan or losing scraped records (pinned in Task 3).
- Tracking query parameters on LinkedIn/Kariyer.net URLs (`?trk=...`, `&refId=...`) and duplicate company emails across contact/career pages must resolve to the same `dedupeKey` and block duplicate sends (pinned in Task 1 and Task 4).
- Manual closure of the headed Playwright window (`X` button) by the user must be detected and cleanly relaunched on the next browser action instead of throwing unhandled `TargetClosedError` (pinned in Task 5).

---

## File Map

- `package.json`, `tsconfig.json`, `vitest.config.ts`, `vite.config.ts`, `.gitignore`, `index.html`
- `src/shared/types.ts` — All shared DTOs, status unions, SSE payload types
- `src/server/db/database.ts` — `AppDatabase` wrapping `node:sqlite` `DatabaseSync`, migrations, normalization helpers, and CRUD methods
- `src/server/cv/pdfExtractor.ts` — PDF text extraction (`unpdf`) + file persistence in `data/cvs/`
- `src/server/events/sseHub.ts` — Live status emitter (`SseHub`) for SSE `/api/events`
- `src/server/ai/rateLimitQueue.ts` — Sliding-window RPM scheduler + `429` backoff
- `src/server/ai/geminiService.ts` — `@google/genai` structured evaluation & screening Q&A generator
- `src/server/mailer/smtpMailer.ts` — `nodemailer` PDF-attached email sender with completed-target guard
- `src/server/browser/browserManager.ts` — Headed persistent Playwright lifecycle, serialized lock, login/CAPTCHA pause & resume
- `src/server/browser/adapters/linkedinAdapter.ts` — LinkedIn read-only job search + Easy Apply with custom-question pause
- `src/server/browser/adapters/kariyernetAdapter.ts` — Kariyer.net read-only job search + in-site apply with custom-question pause
- `src/server/browser/adapters/teknokentDirectory.ts` — Seeded Turkish technoparks by city
- `src/server/browser/adapters/teknokentScraper.ts` — Technopark directory extractor + company website email crawler/classifier
- `src/server/orchestrator/scanOrchestrator.ts` — Coordinates scans, pre-filtering, Gemini evaluation, approval execution, and form-review confirmation
- `src/server/app.ts`, `src/server/index.ts` — Express REST + SSE routes and server entrypoint
- `src/client/main.tsx`, `src/client/App.tsx`, `src/client/styles.css`, `src/client/api/client.ts`, `src/client/hooks/useLiveStatus.ts`
- `src/client/components/TopStatusBar.tsx`, `src/client/components/NavRail.tsx`
- `src/client/views/ApprovalQueueView.tsx`, `src/client/views/ScanLauncherView.tsx`, `src/client/views/CvProfileView.tsx`, `src/client/views/SettingsPromptsView.tsx`
- `tests/server/*.test.ts`, `tests/client/*.test.tsx`

---

### Task 1: Project Scaffolding, Shared Types, and SQLite Persistence (`node:sqlite`)

**Files:**
- Create: `.gitignore`, `package.json`, `tsconfig.json`, `vitest.config.ts`
- Create: `src/shared/types.ts`
- Create: `src/server/db/database.ts`
- Test: `tests/server/database.test.ts`

**Interfaces:**
- Produces in `src/shared/types.ts`:
  - `OpportunityType = 'job_linkedin' | 'job_kariyernet' | 'teknokent_email'`
  - `EmailType = 'hr' | 'general' | null`
  - `OpportunityStatus = 'discovered' | 'evaluated' | 'pending_approval' | 'below_threshold' | 'approved_executing' | 'waiting_form_review' | 'completed' | 'failed' | 'rejected'`
  - `BrowserState = 'closed' | 'idle' | 'busy' | 'waiting_for_user_login' | 'waiting_form_review'`
  - `CvRecord`, `CandidateProfile`, `AppSettings`, `ScreeningQuestionItem`, `Opportunity`, `ScanRun`, `TechnoparkSeed`, `LiveSystemStatus`
- Produces in `src/server/db/database.ts`:
  - `normalizeJobUrl(rawUrl: string): string`
  - `normalizeEmail(rawEmail: string): string`
  - `class AppDatabase` (`constructor(dbPath: string)`, `close()`, `insertCv()`, `listCvs()`, `deleteCv()`, `getProfile()`, `saveProfile()`, `getSettings()`, `saveSettings()`, `upsertDiscoveredOpportunity()`, `updateOpportunityEvaluation()`, `updateOpportunityDraft()`, `setOpportunityStatus()`, `listOpportunities(filter?)`, `getOpportunityById()`, `isTargetBlocked(dedupeKey: string): boolean`, `listTechnoparks(city?: string)`, `addCustomTechnopark()`, `createScanRun()`, `updateScanRun()`)

- [ ] **Step 1: Initialize git, `.gitignore`, `package.json`, `tsconfig.json`, and `vitest.config.ts`, then install dependencies**

Initialize git (`git init`) if `.git` is absent. Configure `package.json` (`"type": "module"`) with scripts `"dev"`, `"dev:server"`, `"dev:client"`, `"build"`, `"test": "vitest run"` and install:
`express`, `cors`, `multer`, `unpdf`, `@google/genai`, `playwright`, `nodemailer`, `react`, `react-dom` and devDependencies `typescript`, `@types/node`, `@types/express`, `@types/cors`, `@types/multer`, `@types/nodemailer`, `@types/react`, `@types/react-dom`, `vite`, `@vitejs/plugin-react`, `vitest`, `jsdom`, `@testing-library/react`, `@testing-library/jest-dom`, `supertest`, `@types/supertest`, `tsx`, `concurrently`.

- [ ] **Step 2: Write the failing database & deduplication tests in `tests/server/database.test.ts`**

```ts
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
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm.cmd test -- tests/server/database.test.ts`
Expected: FAIL (`Cannot find module '../../src/server/db/database.js'`)

- [ ] **Step 4: Implement `src/shared/types.ts` and `src/server/db/database.ts`**

Use `import { DatabaseSync } from 'node:sqlite'`. Create tables `cvs`, `candidate_profile`, `settings`, `opportunities` (`dedupe_key TEXT UNIQUE`), `scan_runs`, and `technoparks`. Strip `utm_*`, `trk`, `refId`, `trackingId`, `position`, `pageNum` in `normalizeJobUrl`. Strip `^mailto:` and `\?.*$` and lowercase in `normalizeEmail`.

- [ ] **Step 5: Run test to verify it passes**

Run: `npm.cmd test -- tests/server/database.test.ts`
Expected: PASS (3 passed)

- [ ] **Step 6: Commit**

```powershell
git add .gitignore package.json package-lock.json tsconfig.json vitest.config.ts docs/ src/shared/types.ts src/server/db/database.ts tests/server/database.test.ts
git commit -m "feat: scaffold project and add node:sqlite persistence layer"
```

---

### Task 2: PDF CV Extractor & Upload Service

**Files:**
- Create: `src/server/cv/pdfExtractor.ts`
- Test: `tests/server/pdfExtractor.test.ts`

**Interfaces:**
- Consumes: `AppDatabase`, `CvRecord` from Task 1
- Produces in `src/server/cv/pdfExtractor.ts`:
  - `class EmptyPdfTextError extends Error`
  - `extractTextFromPdfBuffer(buffer: Uint8Array): Promise<string>`
  - `class CvService` (`constructor(db: AppDatabase, storageDir: string)`, `uploadCv(params: { originalName: string; label: string; buffer: Buffer; isDefault?: boolean }): Promise<CvRecord>`, `removeCv(id: number): void`)

- [ ] **Step 1: Write failing tests in `tests/server/pdfExtractor.test.ts` (including Review Focus empty/scanned PDF case)**

```ts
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
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm.cmd test -- tests/server/pdfExtractor.test.ts`
Expected: FAIL (`Cannot find module '../../src/server/cv/pdfExtractor.js'`)

- [ ] **Step 3: Implement `src/server/cv/pdfExtractor.ts`**

Use `extractText` from `unpdf` (`new Uint8Array(buffer)`, `{ mergePages: true }`) as the default extractor injectable in `CvService` constructor for testing. Reject extracted text shorter than 20 non-whitespace characters with `EmptyPdfTextError('PDF içerisinden okunabilir metin çıkarılamadı (taranmış görsel olabilir).')`. Delete stored file on `removeCv(id)`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm.cmd test -- tests/server/pdfExtractor.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```powershell
git add src/server/cv/pdfExtractor.ts tests/server/pdfExtractor.test.ts
git commit -m "feat: add PDF CV text extraction and storage service"
```

---

### Task 3: SSE Live Hub, Rate-Limited Queue, and Gemini Evaluation Service

**Files:**
- Create: `src/server/events/sseHub.ts`
- Create: `src/server/ai/rateLimitQueue.ts`
- Create: `src/server/ai/geminiService.ts`
- Test: `tests/server/geminiQueue.test.ts`

**Interfaces:**
- Consumes: `CvRecord`, `CandidateProfile`, `AppSettings`, `Opportunity`, `ScreeningQuestionItem`, `LiveSystemStatus` from Task 1
- Produces:
  - `class SseHub` (`subscribe(res: Response): () => void`, `publishStatus(patch: Partial<LiveSystemStatus>): void`, `getSnapshot(): LiveSystemStatus`)
  - `class RateLimitQueue` (`constructor(opts: { rpmLimit: number; maxRetries?: number; sleepFn?: (ms: number) => Promise<void>; onStatsChange?: (stats: { usedInWindow: number; rpmLimit: number; queued: number; rateLimited: boolean }) => void })`, `setRpmLimit(rpm: number): void`, `enqueue<T>(fn: () => Promise<T>): Promise<T>`)
  - `interface EvaluationResult { score: number; reasoning: string; selectedCvId: number; draftSubject: string; draftBody: string }`
  - `class GeminiService` (`evaluateOpportunity(input: { opportunity: Opportunity; cvs: CvRecord[]; profile: CandidateProfile; settings: AppSettings }): Promise<EvaluationResult>`, `answerScreeningQuestions(input: { jobTitle: string; company: string; questions: ScreeningQuestionItem[]; cv: CvRecord; profile: CandidateProfile; settings: AppSettings }): Promise<ScreeningQuestionItem[]>`)

- [ ] **Step 1: Write failing tests in `tests/server/geminiQueue.test.ts` (including Review Focus `429` retry & quota exhaustion handling)**

```ts
import { describe, it, expect, vi } from 'vitest';
import { RateLimitQueue } from '../../src/server/ai/rateLimitQueue.js';
import { GeminiService } from '../../src/server/ai/geminiService.js';

describe('RateLimitQueue & GeminiService', () => {
  it('spaces calls according to rpmLimit and retries on 429 before succeeding', async () => {
    const delays: number[] = [];
    const sleepFn = async (ms: number) => { delays.push(ms); };
    const queue = new RateLimitQueue({ rpmLimit: 10, maxRetries: 2, sleepFn });

    let attempts = 0;
    const result = await queue.enqueue(async () => {
      attempts++;
      if (attempts === 1) {
        const err = Object.assign(new Error('Too Many Requests'), { status: 429 });
        throw err;
      }
      return 'ok';
    });

    expect(result).toBe('ok');
    expect(attempts).toBe(2);
    expect(delays.some((d) => d >= 1000)).toBe(true);
  });

  it('parses structured JSON evaluation and clamps selectedCvId to an existing CV', async () => {
    const fakeClient = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          text: JSON.stringify({
            score: 87,
            reasoning: 'Go ve mikroservis deneyimi tam uyumlu.',
            selectedCvId: 999, // invalid ID -> must fall back to default/first CV
            draftSubject: 'Yazılım Mühendisi Başvurusu',
            draftBody: 'Merhaba ekibinizle çalışmak isterim.',
          }),
        }),
      },
    };
    const queue = new RateLimitQueue({ rpmLimit: 60, sleepFn: async () => {} });
    const svc = new GeminiService(queue, () => fakeClient as any);
    const out = await svc.evaluateOpportunity({
      opportunity: { id: 1, type: 'teknokent_email', title: 'SimSoft', company: 'SimSoft', rawDescription: 'Go backend' } as any,
      cvs: [{ id: 3, label: 'Backend CV', extractedText: 'Go developer', isDefault: true } as any],
      profile: { fullName: 'Ada Lovelace' } as any,
      settings: { geminiApiKey: 'test-key', geminiModel: 'gemini-2.5-flash', jobPrompt: 'p1', teknokentPrompt: 'p2' } as any,
    });
    expect(out.score).toBe(87);
    expect(out.selectedCvId).toBe(3);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm.cmd test -- tests/server/geminiQueue.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `sseHub.ts`, `rateLimitQueue.ts`, and `geminiService.ts`**

In `RateLimitQueue`, enforce minimum interval `Math.ceil(60000 / rpmLimit)` between task starts, track timestamps in the last 60s, and on error with `status === 429` or message matching `/429|RESOURCE_EXHAUSTED/i`, emit `rateLimited: true`, sleep `retryAfterMs ?? (2 ** attempt) * 5000`, and retry up to `maxRetries` before rethrowing `QuotaExhaustedError`. In `GeminiService`, use `new GoogleGenAI({ apiKey })` from `@google/genai` with `config: { responseMimeType: 'application/json', responseSchema: ... }`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm.cmd test -- tests/server/geminiQueue.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```powershell
git add src/server/events/sseHub.ts src/server/ai/rateLimitQueue.ts src/server/ai/geminiService.ts tests/server/geminiQueue.test.ts
git commit -m "feat: add SSE status hub, RPM rate-limit queue, and Gemini structured evaluator"
```

---

### Task 4: SMTP Mailer with Attachment & Duplicate-Send Guard

**Files:**
- Create: `src/server/mailer/smtpMailer.ts`
- Test: `tests/server/smtpMailer.test.ts`

**Interfaces:**
- Consumes: `AppDatabase`, `AppSettings`, `Opportunity`, `CvRecord` from Task 1
- Produces in `src/server/mailer/smtpMailer.ts`:
  - `class SmtpMailer` (`constructor(db: AppDatabase, transportFactory?: (settings: AppSettings) => { sendMail: Function; verify: Function })`, `verifyConnection(settings: AppSettings): Promise<void>`, `sendOpportunityEmail(params: { opportunity: Opportunity; cv: CvRecord; settings: AppSettings }): Promise<{ messageId: string }>`)

- [ ] **Step 1: Write failing tests in `tests/server/smtpMailer.test.ts` (including duplicate-send guard)**

```ts
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppDatabase } from '../../src/server/db/database.js';
import { SmtpMailer } from '../../src/server/mailer/smtpMailer.js';

describe('SmtpMailer', () => {
  it('sends email with PDF CV attachment and blocks sending twice to a completed recipient', async () => {
    const db = new AppDatabase(':memory:');
    const tmpPdf = path.join(os.tmpdir(), `cv-${Date.now()}.pdf`);
    fs.writeFileSync(tmpPdf, '%PDF-1.4 test');

    const sendMail = vi.fn().mockResolvedValue({ messageId: '<msg-1>' });
    const mailer = new SmtpMailer(db, () => ({ sendMail, verify: vi.fn() }));

    const { record } = db.upsertDiscoveredOpportunity({
      type: 'teknokent_email',
      dedupeKey: 'email:ik@firma.com.tr',
      title: 'Firma A.Ş.',
      company: 'Firma',
      city: 'Ankara',
      sourceUrl: 'https://firma.com.tr',
      applyMode: 'email',
      rawDescription: 'Yazılım',
      recipientEmail: 'ik@firma.com.tr',
      emailType: 'hr',
    });
    db.updateOpportunityDraft(record.id, { draftSubject: 'Başvuru', draftBody: 'Merhaba', selectedCvId: 1 });

    const cv = { id: 1, originalName: 'Backend_CV.pdf', filePath: tmpPdf } as any;
    const settings = { smtpHost: 'smtp.gmail.com', smtpPort: 465, smtpUser: 'me@gmail.com', smtpPass: 'app-pass', senderName: 'Ad Soyad' } as any;

    await mailer.sendOpportunityEmail({ opportunity: db.getOpportunityById(record.id)!, cv, settings });
    db.setOpportunityStatus(record.id, 'completed');
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0].attachments[0].path).toBe(tmpPdf);

    await expect(
      mailer.sendOpportunityEmail({ opportunity: db.getOpportunityById(record.id)!, cv, settings })
    ).rejects.toThrow(/daha önce gönderildi|engellendi/i);

    fs.unlinkSync(tmpPdf);
    db.close();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm.cmd test -- tests/server/smtpMailer.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `src/server/mailer/smtpMailer.ts`**

Validate SMTP fields (`smtpHost`, `smtpUser`, `smtpPass`), check `db.isTargetBlocked(opportunity.dedupeKey)` before sending, verify `fs.existsSync(cv.filePath)`, and invoke `nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } })`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm.cmd test -- tests/server/smtpMailer.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```powershell
git add src/server/mailer/smtpMailer.ts tests/server/smtpMailer.test.ts
git commit -m "feat: add SMTP mailer with PDF CV attachment and duplicate-send protection"
```

---

### Task 5: Persistent Headed Playwright `BrowserManager` (Login/CAPTCHA Pause & Window-Close Recovery)

**Files:**
- Create: `src/server/browser/browserManager.ts`
- Test: `tests/server/browserManager.test.ts`

**Interfaces:**
- Consumes: `SseHub` from Task 3, `BrowserState` from Task 1
- Produces in `src/server/browser/browserManager.ts`:
  - `detectAuthOrCaptchaWall(snapshot: { url: string; title: string; bodyText: string }): { blocked: boolean; reason?: string }`
  - `class BrowserManager` (`constructor(opts: { profileDir: string; sseHub: SseHub; launcher?: (profileDir: string) => Promise<BrowserContext> })`, `ensureContext(): Promise<BrowserContext>`, `runExclusive<T>(label: string, fn: (ctx: BrowserContext) => Promise<T>): Promise<T>`, `waitForUserLogin(reason: string): Promise<void>`, `resumeUserLogin(): void`, `openUrlInTab(url: string): Promise<void>`, `close(): Promise<void>`)

- [ ] **Step 1: Write failing tests in `tests/server/browserManager.test.ts` (including Review Focus manual window-close recovery & CAPTCHA pause)**

```ts
import { describe, it, expect, vi } from 'vitest';
import { SseHub } from '../../src/server/events/sseHub.js';
import { BrowserManager, detectAuthOrCaptchaWall } from '../../src/server/browser/browserManager.js';

describe('BrowserManager & auth/CAPTCHA wall detection', () => {
  it('detects LinkedIn/Kariyer login urls and CAPTCHA challenges without attempting bypass', () => {
    expect(detectAuthOrCaptchaWall({
      url: 'https://www.linkedin.com/checkpoint/challenge/123',
      title: 'Security Verification',
      bodyText: 'Verify you are human',
    }).blocked).toBe(true);

    expect(detectAuthOrCaptchaWall({
      url: 'https://www.linkedin.com/jobs/search/?keywords=backend',
      title: 'Backend Jobs',
      bodyText: 'Kolay Başvuru',
    }).blocked).toBe(false);
  });

  it('relaunches persistent context automatically if the user closed the browser window', async () => {
    let closed = false;
    const makeCtx = () => ({
      pages: () => (closed ? [] : [{}]),
      newPage: vi.fn(async () => {
        if (closed) throw new Error('Target page, context or browser has been closed');
        return { goto: vi.fn(), bringToFront: vi.fn() };
      }),
      on: vi.fn((event: string, cb: () => void) => {
        if (event === 'close') (makeCtx as any).lastCloseCb = cb;
      }),
      close: vi.fn(),
    });

    let launchCount = 0;
    const launcher = vi.fn(async () => {
      launchCount++;
      closed = false;
      return makeCtx() as any;
    });

    const hub = new SseHub();
    const mgr = new BrowserManager({ profileDir: 'data/test-profile', sseHub: hub, launcher });

    await mgr.ensureContext();
    expect(launchCount).toBe(1);

    // Simulate user clicking X on browser window
    closed = true;
    (makeCtx as any).lastCloseCb?.();

    await mgr.ensureContext();
    expect(launchCount).toBe(2);
  });

  it('pauses in waiting_for_user_login until resumeUserLogin() is called', async () => {
    const hub = new SseHub();
    const mgr = new BrowserManager({ profileDir: 'data/test', sseHub: hub, launcher: async () => ({ on: vi.fn(), pages: () => [] } as any) });

    let resumed = false;
    const p = mgr.waitForUserLogin('LinkedIn oturumu gerekli').then(() => { resumed = true; });
    expect(hub.getSnapshot().browserState).toBe('waiting_for_user_login');
    expect(resumed).toBe(false);

    mgr.resumeUserLogin();
    await p;
    expect(resumed).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm.cmd test -- tests/server/browserManager.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `src/server/browser/browserManager.ts`**

Launch Playwright via `chromium.launchPersistentContext(profileDir, { headless: false, viewport: { width: 1366, height: 860 } })` (attempt `channel: 'chrome'` fallback only if bundled Chromium binary is missing, and install Chromium via `npx.cmd playwright install chromium` during verification). Listen to `context.on('close', ...)` to null out the cached context reference so `ensureContext()` cleanly relaunches. Serialize `runExclusive` through a promise chain mutex.

- [ ] **Step 4: Install Playwright Chromium if needed and run tests**

Run: `npx.cmd playwright install chromium`
Run: `npm.cmd test -- tests/server/browserManager.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```powershell
git add src/server/browser/browserManager.ts tests/server/browserManager.test.ts
git commit -m "feat: add persistent headed BrowserManager with login pause and window-close recovery"
```

---

### Task 6: Technopark Directory, Company Website Email Crawler, and LinkedIn / Kariyer.net Adapters

**Files:**
- Create: `src/server/browser/adapters/teknokentDirectory.ts`
- Create: `src/server/browser/adapters/teknokentScraper.ts`
- Create: `src/server/browser/adapters/linkedinAdapter.ts`
- Create: `src/server/browser/adapters/kariyernetAdapter.ts`
- Test: `tests/server/scrapersAndAdapters.test.ts`

**Interfaces:**
- Consumes: `BrowserManager` from Task 5, `GeminiService` from Task 3, `Opportunity`, `CvRecord`, `CandidateProfile`, `AppSettings`, `ScreeningQuestionItem` from Task 1
- Produces:
  - `SEEDED_TECHNOPARKS: TechnoparkSeed[]` (Ankara: ODTÜ Teknokent, Bilkent Cyberpark, Hacettepe Teknokent, Teknopark Ankara; İstanbul: İTÜ ARI Teknokent, Yıldız Teknopark, Teknopark İstanbul, Boğaziçi Teknopark; İzmir: Ege Teknopark, İYTE Teknopark, DEPARK; Kocaeli: Bilişim Vadisi, Kocaeli Üniversitesi Teknopark; Bursa: ULUTEK; Eskişehir: ATAP)
  - `extractAndClassifyEmails(htmlOrText: string, mailtoHrefs: string[]): { email: string; emailType: 'hr' | 'general' }[]`
  - `passesLocalPreFilter(text: string, keywords: string[]): boolean`
  - `class TeknokentScraper` (`scrapeDirectoryAndWebsites(params: { directoryUrls: { name: string; city: string; url: string }[]; keywords: string[]; maxCompanies?: number; onCompanyFound: (item: DiscoveredCompanyEmail) => Promise<void> }): Promise<void>`)
  - `interface ApplyExecutionResult { outcome: 'submitted' | 'paused_for_review' | 'opened_external'; questions?: ScreeningQuestionItem[]; message: string }`
  - `class LinkedInAdapter` (`searchJobs(params: { keywords: string; location: string; limit?: number }): Promise<DiscoveredJob[]>`, `applyToJob(params: { opportunity: Opportunity; cv: CvRecord; profile: CandidateProfile; settings: AppSettings }): Promise<ApplyExecutionResult>`, `confirmPendingSubmit(opportunityId: number): Promise<void>`)
  - `class KariyerNetAdapter` (same method contract as `LinkedInAdapter`)

- [ ] **Step 1: Write failing tests in `tests/server/scrapersAndAdapters.test.ts` (including Review Focus email sanitization & custom screening question pause)**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm.cmd test -- tests/server/scrapersAndAdapters.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `teknokentDirectory.ts`, `teknokentScraper.ts`, `linkedinAdapter.ts`, and `kariyernetAdapter.ts`**

- In `extractAndClassifyEmails`: reject endings `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`, `.css`, `.js` and hosts containing `sentry.io`, `wixpress.com`, `example.com`. Classify local-parts matching `/^(ik|hr|kariyer|career|careers|jobs|talent|insankaynaklari|isealim|people|personel)\b/i` as `'hr'`, others (`info`, `iletisim`, `contact`, `merhaba`, `ofis`, etc.) as `'general'`, sorted `'hr'` first.
- In `TeknokentScraper`: extract external company links from directory pages (excluding social media & technopark's own domain), run `passesLocalPreFilter`, visit company homepage + up to 3 internal links matching `/iletisim|contact|kariyer|career|insan-kaynaklari|hakkimizda/i` with per-page `12s` timeout.
- In `LinkedInAdapter` & `KariyerNetAdapter`:
  - `searchJobs` is strictly read-only (never clicks Apply). Marks whether listing has in-site apply (`applyMode: 'easy_apply'`) or external apply (`applyMode: 'external'`).
  - `applyToJob`: if `applyMode === 'external'`, opens listing in Playwright tab (`bringToFront()`) and returns `{ outcome: 'opened_external' }`. For in-site apply, fills CV upload / cover letter / basic contact fields; if custom inputs/selects/radios beyond phone/email/CV/cover-letter appear, extracts their labels + options, populates draft answers via `geminiService.answerScreeningQuestions`, writes them into the DOM fields, keeps the modal open on that page mapped by `opportunity.id`, and returns `{ outcome: 'paused_for_review', questions }` without clicking final Submit. `confirmPendingSubmit(opportunityId)` clicks the submit button on the held page (or brings page to front if user edited manually) and closes the modal.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm.cmd test -- tests/server/scrapersAndAdapters.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```powershell
git add src/server/browser/adapters/ tests/server/scrapersAndAdapters.test.ts
git commit -m "feat: add Technopark email crawler and LinkedIn/Kariyer.net browser adapters"
```

---

### Task 7: Scan Orchestrator & Express API Server (REST + SSE)

**Files:**
- Create: `src/server/orchestrator/scanOrchestrator.ts`
- Create: `src/server/app.ts`
- Create: `src/server/index.ts`
- Test: `tests/server/api.test.ts`

**Interfaces:**
- Consumes: Tasks 1–6
- Produces HTTP API in `src/server/app.ts` (`createApp(deps)`):
  - `GET /api/events` (SSE stream of `LiveSystemStatus`)
  - `GET /api/status`, `POST /api/browser/open`, `POST /api/browser/resume-login`
  - `GET /api/cvs`, `POST /api/cvs` (`multipart/form-data`: `file`, `label`, `isDefault`), `DELETE /api/cvs/:id`
  - `GET /api/profile`, `PUT /api/profile`
  - `GET /api/settings`, `PUT /api/settings`, `POST /api/settings/test-smtp`
  - `GET /api/technoparks?city=...`, `POST /api/technoparks`
  - `POST /api/scans/jobs` (`{ platform: 'linkedin' | 'kariyernet' | 'both', keywords: string, location: string, limit?: number }`)
  - `POST /api/scans/teknokent` (`{ city: string, technoparkIds?: number[], keywords?: string[], maxCompanies?: number }`)
  - `POST /api/opportunities/retry-unevaluated` (re-queues `'discovered'` items left from RPD exhaustion)
  - `GET /api/opportunities?status=...&type=...`
  - `PATCH /api/opportunities/:id` (`{ selectedCvId?, draftSubject?, draftBody? }`)
  - `POST /api/opportunities/:id/approve`
  - `POST /api/opportunities/:id/confirm-submit`
  - `POST /api/opportunities/:id/reject`

- [ ] **Step 1: Write failing integration tests in `tests/server/api.test.ts`**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm.cmd test -- tests/server/api.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `scanOrchestrator.ts`, `app.ts`, and `index.ts`**

- In `ScanOrchestrator`:
  - Save each scraped item immediately as `'discovered'`, then enqueue evaluation on `GeminiService`. If score `>= settings.minScoreThreshold`, transition to `'pending_approval'`, else `'below_threshold'`. If `QuotaExhaustedError` occurs, leave item as `'discovered'` and surface warning in `SseHub`.
  - `approveOpportunity(id)`: for `'teknokent_email'`, picks best recipient email (`'hr'` first, `'general'` fallback), sends via `SmtpMailer`, sets `'completed'`. For `'job_linkedin'` / `'job_kariyernet'`, calls adapter `applyToJob`: maps `'submitted'` / `'opened_external'` → `'completed'`, `'paused_for_review'` → `'waiting_form_review'` (persisting `screeningQuestions` JSON on the opportunity).
- In `src/server/index.ts`: bind port `3001` (configurable via `PORT`), initialize `data/job-hunter.sqlite`, `data/cvs`, `data/browser-profile`, and serve built `dist/client` in production.

- [ ] **Step 4: Run all backend tests**

Run: `npm.cmd test`
Expected: PASS (all server suites green)

- [ ] **Step 5: Commit**

```powershell
git add src/server/orchestrator/scanOrchestrator.ts src/server/app.ts src/server/index.ts tests/server/api.test.ts
git commit -m "feat: add scan orchestrator and Express REST/SSE API with two-step form review gate"
```

---

### Task 8: Master-Detail Control Panel UI (React + Vite, `frontend-design` & `unslop`)

**Files:**
- Create: `index.html`, `vite.config.ts`
- Create: `src/client/main.tsx`, `src/client/App.tsx`, `src/client/styles.css`
- Create: `src/client/api/client.ts`, `src/client/hooks/useLiveStatus.ts`
- Create: `src/client/components/TopStatusBar.tsx`, `src/client/components/NavRail.tsx`
- Create: `src/client/views/ApprovalQueueView.tsx`
- Create: `src/client/views/ScanLauncherView.tsx`
- Create: `src/client/views/CvProfileView.tsx`
- Create: `src/client/views/SettingsPromptsView.tsx`
- Test: `tests/client/approvalQueue.test.tsx`

**Interfaces:**
- Consumes: HTTP/SSE endpoints from Task 7 and shared types from `src/shared/types.ts`
- Produces: Complete Option A (Odaklı Onay Kutusu / Master-Detail) single-page web UI proxying `/api` to `http://localhost:3001` in Vite dev mode and building to `dist/client`.

- [ ] **Step 1: Read `frontend-design` and `unslop` skills before writing any UI code**

Read `C:\Users\abaya\.gemini\config\skills\frontend-design\SKILL.md` and `C:\Users\abaya\.gemini\config\skills\unslop\SKILL.md`. Establish a crisp, tactile editorial desk aesthetic (deep slate/obsidian ink surfaces or warm archival paper contrast, monospace tabular metrics for scores & RPM counters, clean SVG icons instead of emojis, clear visual distinction between `İK Maili` vs `Genel Mail` and `Kolay Başvuru` vs `Harici Başvuru` vs `Form Kontrolü Bekliyor`).

- [ ] **Step 2: Write failing UI component test in `tests/client/approvalQueue.test.tsx`**

```tsx
// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { ApprovalQueueView } from '../../src/client/views/ApprovalQueueView.js';

describe('ApprovalQueueView (Master-Detail)', () => {
  it('renders Master-Detail items with Genel Mail / Form Kontrolü badges, allows editing draft body, and fires approve/confirm callbacks', async () => {
    const onApprove = vi.fn();
    const onConfirmSubmit = vi.fn();
    const items = [
      {
        id: 10,
        type: 'teknokent_email',
        title: 'NovaAI Teknoloji',
        company: 'NovaAI',
        city: 'İstanbul',
        sourceUrl: 'https://novaai.io',
        applyMode: 'email',
        recipientEmail: 'info@novaai.io',
        emailType: 'general',
        score: 84,
        reasoning: 'LLM altyapısı geliştiriyorlar.',
        selectedCvId: 1,
        draftSubject: 'Yazılım Mühendisi Başvurusu',
        draftBody: 'Merhaba NovaAI ekibi,',
        status: 'pending_approval',
        screeningQuestions: [],
      },
      {
        id: 11,
        type: 'job_linkedin',
        title: 'Senior Backend Developer',
        company: 'Trendyol',
        city: 'İstanbul',
        sourceUrl: 'https://linkedin.com/jobs/view/11',
        applyMode: 'easy_apply',
        recipientEmail: null,
        emailType: null,
        score: 91,
        reasoning: 'Go ve Kafka deneyimi örtüşüyor.',
        selectedCvId: 1,
        draftSubject: '',
        draftBody: 'Ön yazı metni',
        status: 'waiting_form_review',
        screeningQuestions: [{ question: 'Net maaş beklentiniz?', answer: '95000' }],
      },
    ] as any;

    render(
      <ApprovalQueueView
        opportunities={items}
        cvs={[{ id: 1, label: 'Backend CV', originalName: 'backend.pdf' } as any]}
        onSaveDraft={vi.fn()}
        onApprove={onApprove}
        onConfirmSubmit={onConfirmSubmit}
        onReject={vi.fn()}
      />
    );

    expect(screen.getByText(/Genel Mail/i)).toBeInTheDocument();
    const bodyInput = screen.getByDisplayValue('Merhaba NovaAI ekibi,');
    fireEvent.change(bodyInput, { target: { value: 'Merhaba NovaAI İK,' } });
    fireEvent.click(screen.getByRole('button', { name: /Onayla/i }));
    expect(onApprove).toHaveBeenCalledWith(10, expect.objectContaining({ draftBody: 'Merhaba NovaAI İK,' }));

    // Select second item in waiting_form_review state
    fireEvent.click(screen.getByText('Senior Backend Developer'));
    expect(screen.getByText(/Net maaş beklentiniz\?/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Son Gönderimi Tamamla/i }));
    expect(onConfirmSubmit).toHaveBeenCalledWith(11);
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm.cmd test -- tests/client/approvalQueue.test.tsx`
Expected: FAIL

- [ ] **Step 4: Implement Vite config, `TopStatusBar`, `NavRail`, and the 4 views (`ApprovalQueueView`, `ScanLauncherView`, `CvProfileView`, `SettingsPromptsView`)**

- `TopStatusBar`: shows Playwright live status pill (`Hazır`, `Tarama Yapıyor`, `Giriş / Doğrulama Bekleniyor` with `"Giriş Yaptım, Devam Et"` button, `Form Kontrolü Bekleniyor`), `"Playwright Penceresini Aç"` trigger, active scan progress, and tabular `Gemini Kota: X / Y RPM` indicator.
- `ApprovalQueueView`: filter tabs (`Onay Bekleyen`, `Form Kontrolü`, `Düşük Uyum`, `Tamamlanan / Geçmiş`), Master-Detail split pane, keyboard navigation (`j`/`k` or arrow keys optional), CV selector dropdown, editable subject/body fields, and explicit action buttons.
- `ScanLauncherView`: LinkedIn & Kariyer.net search form + City dropdown (`Ankara`, `İstanbul`, `İzmir`, `Kocaeli`, `Bursa`, `Eskişehir`, vb.) with checkboxes for technoparks in that city and an inline form to add custom technopark directory URLs.
- `CvProfileView`: multi-PDF drag/file upload with role label, default CV toggle, extracted text preview modal/drawer, and Candidate Info Card (Ad Soyad, Telefon, Şehir, Deneyim Yılı, Maaş Beklentisi, Çalışma Tercihi, GitHub/LinkedIn, Ek Notlar).
- `SettingsPromptsView`: Gemini API key, model name (`gemini-2.5-flash`), RPM limit, min score threshold, editable Job Evaluation Prompt & Technokent Outreach Prompt, SMTP configuration + `"SMTP Bağlantısını Test Et"` button, and `"Bekleyen Keşifleri Yeniden Değerlendir"` button.
- Run the `unslop` quality pass across `styles.css` and all JSX views to ensure crisp alignment, restrained color hierarchy, clean SVG iconography, and zero AI-slop artifacts.

- [ ] **Step 5: Run full test suite and production build verification**

Run: `npm.cmd test`
Expected: PASS (all server and client test suites pass)

Run: `npm.cmd run build`
Expected: PASS (`tsc` typecheck + `vite build` succeed with zero errors)

- [ ] **Step 6: Commit**

```powershell
git add index.html vite.config.ts src/client/ tests/client/approvalQueue.test.tsx
git commit -m "feat: build Master-Detail approval inbox and control panel UI"
```
