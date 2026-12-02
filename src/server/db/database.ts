import { DatabaseSync } from 'node:sqlite';
import type {
  AppSettings,
  ApplyMode,
  AtsReport,
  CandidateProfile,
  CvRecord,
  EmailType,
  FitBreakdown,
  InterviewPrepPack,
  Opportunity,
  OpportunityStatus,
  OpportunityType,
  ScanKind,
  ScanRun,
  ScanStatus,
  ScreeningQuestionItem,
  TailoredCvData,
  TailoringStatus,
  TechnoparkSeed,
  UpskillGapItem,
  UpskillReport,
} from '../../shared/types.js';

const TRACKING_PARAM = /^(utm_.*|trk|refId|trackingId|position|pageNum)$/;

const DEFAULT_SETTINGS: AppSettings = {
  geminiApiKey: '',
  geminiModel: 'gemini-3.5-flash-lite',
  rpmLimit: 10,
  minScoreThreshold: 50,
  jobPrompt:
    'Sen deneyimli bir teknik işe alım uzmanısın. İş ilanını adayın CV ve profiline göre 5 boyutta değerlendir, ilanın diline (TR/EN) uygun ikna edici ve gerçeklere dayalı bir ön yazı hazırla.',
  teknokentPrompt:
    'Sen bir teknokent firmasına başvuru e-postası hazırlayan asistansın. Firmanın faaliyet alanını değerlendir, adayın CV\'sine uygunluğunu 0-100 puanla belirt ve firmaya özel, kısa ve kibar bir e-posta konusu ile gövdesi yaz.',
  smtpHost: 'smtp.gmail.com',
  smtpPort: 465,
  smtpUser: '',
  smtpPass: '',
  senderName: '',
};

const DEFAULT_PROFILE: CandidateProfile = {
  fullName: '',
  email: '',
  phone: '',
  city: '',
  linkedinUrl: '',
  githubUrl: '',
  workPreference: '',
  experienceYears: '',
  salaryExpectation: '',
  experienceSummary: '',
  notes: '',
  languages: '',
  militaryStatus: '',
  dealBreakers: '',
  starExamples: '',
};

export function normalizeJobUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return trimmed;
  }
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAM.test(key)) url.searchParams.delete(key);
  }
  url.hash = '';
  const pathname = url.pathname.replace(/\/+$/, '');
  const query = url.searchParams.toString();
  return `${url.origin}${pathname}${query ? `?${query}` : ''}`;
}

export function normalizeEmail(rawEmail: string): string {
  return rawEmail
    .trim()
    .replace(/^mailto:/i, '')
    .replace(/\?.*$/, '')
    .trim()
    .toLowerCase();
}

interface CvRow {
  id: number;
  label: string;
  original_name: string;
  file_path: string;
  extracted_text: string;
  is_default: number;
  created_at: string;
}

interface OpportunityRow {
  id: number;
  type: OpportunityType;
  dedupe_key: string;
  title: string;
  company: string;
  city: string | null;
  source_url: string;
  apply_mode: ApplyMode;
  raw_description: string;
  recipient_email: string | null;
  email_type: EmailType;
  status: OpportunityStatus;
  score: number | null;
  reasoning: string | null;
  selected_cv_id: number | null;
  draft_subject: string;
  draft_body: string;
  screening_questions: string;
  guard_warnings: string;
  fit_breakdown: string | null;
  tailoring_status: TailoringStatus;
  tailored_cv_data: string | null;
  tailored_cv_path: string | null;
  use_tailored_cv: number;
  reviewer_notes: string | null;
  ats_report: string | null;
  interview_prep: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

interface ScanRunRow {
  id: number;
  kind: ScanKind;
  params: string;
  status: ScanStatus;
  discovered_count: number;
  processed_count: number;
  error_message: string | null;
  created_at: string;
  finished_at: string | null;
}

interface TechnoparkRow {
  id: number;
  city: string;
  name: string;
  directory_url: string | null;
  is_custom: number;
}

interface UpskillReportRow {
  id: number;
  analyzed_count: number;
  top_gaps_json: string;
  summary_advice: string;
  created_at: string;
}

export interface NewOpportunity {
  type: OpportunityType;
  dedupeKey: string;
  title: string;
  company: string;
  city: string | null;
  sourceUrl: string;
  applyMode: ApplyMode;
  rawDescription: string;
  recipientEmail: string | null;
  emailType: EmailType;
  guardWarnings?: string[];
}

export interface OpportunityFilter {
  status?: OpportunityStatus;
  type?: OpportunityType;
}

export class AppDatabase {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA foreign_keys = ON');
    this.migrate();
  }

  close(): void {
    this.db.close();
  }

  insertCv(input: {
    label: string;
    originalName: string;
    filePath: string;
    extractedText: string;
    isDefault?: boolean;
  }): CvRecord {
    const isDefault = input.isDefault === true;
    if (isDefault) {
      this.db.prepare('UPDATE cvs SET is_default = 0').run();
    }
    const result = this.db
      .prepare(
        `INSERT INTO cvs (label, original_name, file_path, extracted_text, is_default, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(input.label, input.originalName, input.filePath, input.extractedText, isDefault ? 1 : 0, now());
    return this.getCvById(Number(result.lastInsertRowid))!;
  }

  listCvs(): CvRecord[] {
    const rows = this.db.prepare('SELECT * FROM cvs ORDER BY id ASC').all() as unknown as CvRow[];
    return rows.map(toCvRecord);
  }

  getCvById(id: number): CvRecord | undefined {
    const row = this.db.prepare('SELECT * FROM cvs WHERE id = ?').get(id) as unknown as CvRow | undefined;
    return row ? toCvRecord(row) : undefined;
  }

  deleteCv(id: number): void {
    this.db.prepare('DELETE FROM cvs WHERE id = ?').run(id);
  }

  getProfile(): CandidateProfile {
    return this.readJson('candidate_profile', DEFAULT_PROFILE);
  }

  saveProfile(patch: Partial<CandidateProfile>): CandidateProfile {
    const merged = { ...this.getProfile(), ...patch };
    this.writeJson('candidate_profile', merged);
    return merged;
  }

  getSettings(): AppSettings {
    return this.readJson('settings', DEFAULT_SETTINGS);
  }

  saveSettings(patch: Partial<AppSettings>): AppSettings {
    const merged = { ...this.getSettings(), ...patch };
    this.writeJson('settings', merged);
    return merged;
  }

  upsertDiscoveredOpportunity(input: NewOpportunity): { inserted: boolean; record: Opportunity } {
    const existing = this.getOpportunityByDedupeKey(input.dedupeKey);
    if (existing) return { inserted: false, record: existing };

    const timestamp = now();
    const result = this.db
      .prepare(
        `INSERT INTO opportunities (
           type, dedupe_key, title, company, city, source_url, apply_mode, raw_description,
           recipient_email, email_type, status, screening_questions, guard_warnings,
           draft_subject, draft_body, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'discovered', '[]', ?, '', '', ?, ?)`,
      )
      .run(
        input.type,
        input.dedupeKey,
        input.title,
        input.company,
        input.city,
        input.sourceUrl,
        input.applyMode,
        input.rawDescription,
        input.recipientEmail,
        input.emailType,
        JSON.stringify(input.guardWarnings ?? []),
        timestamp,
        timestamp,
      );
    return { inserted: true, record: this.getOpportunityById(Number(result.lastInsertRowid))! };
  }

  updateOpportunityEvaluation(
    id: number,
    evaluation: {
      score: number;
      reasoning: string;
      selectedCvId: number | null;
      draftSubject: string;
      draftBody: string;
      status: OpportunityStatus;
      fitBreakdown?: FitBreakdown | null;
      tailoringStatus?: TailoringStatus;
      guardWarnings?: string[];
    },
  ): Opportunity {
    const current = this.getOpportunityById(id);
    if (!current || current.status === 'completed' || current.status === 'rejected') {
      return current!;
    }
    this.db
      .prepare(
        `UPDATE opportunities
         SET score = ?,
             reasoning = ?,
             selected_cv_id = ?,
             draft_subject = ?,
             draft_body = ?,
             status = ?,
             fit_breakdown = ?,
             tailoring_status = ?,
             guard_warnings = ?,
             updated_at = ?
         WHERE id = ? AND status NOT IN ('completed', 'rejected')`,
      )
      .run(
        evaluation.score,
        evaluation.reasoning,
        evaluation.selectedCvId,
        evaluation.draftSubject,
        evaluation.draftBody,
        evaluation.status,
        evaluation.fitBreakdown === undefined
          ? (current.fitBreakdown ? JSON.stringify(current.fitBreakdown) : null)
          : (evaluation.fitBreakdown ? JSON.stringify(evaluation.fitBreakdown) : null),
        evaluation.tailoringStatus ?? current.tailoringStatus,
        JSON.stringify(evaluation.guardWarnings ?? current.guardWarnings),
        now(),
        id,
      );
    return this.getOpportunityById(id)!;
  }

  saveOpportunityTailoring(
    id: number,
    data: {
      tailoringStatus: TailoringStatus;
      tailoredCvData?: TailoredCvData | null;
      tailoredCvPath?: string | null;
      useTailoredCv?: boolean;
      reviewerNotes?: string | null;
      atsReport?: AtsReport | null;
      draftSubject?: string;
      draftBody?: string;
    },
  ): Opportunity {
    const current = this.getOpportunityById(id)!;
    const nextCvData = data.tailoredCvData === undefined ? current.tailoredCvData : data.tailoredCvData;
    const nextCvPath = data.tailoredCvPath === undefined ? current.tailoredCvPath : data.tailoredCvPath;
    const nextUseTailored = data.useTailoredCv === undefined ? current.useTailoredCv : data.useTailoredCv;
    const nextReviewerNotes = data.reviewerNotes === undefined ? current.reviewerNotes : data.reviewerNotes;
    const nextAts = data.atsReport === undefined ? current.atsReport : data.atsReport;

    this.db
      .prepare(
        `UPDATE opportunities
         SET tailoring_status = ?,
             tailored_cv_data = ?,
             tailored_cv_path = ?,
             use_tailored_cv = ?,
             reviewer_notes = ?,
             ats_report = ?,
             draft_subject = ?,
             draft_body = ?,
             updated_at = ?
         WHERE id = ? AND status NOT IN ('completed', 'rejected')`,
      )
      .run(
        data.tailoringStatus,
        nextCvData ? JSON.stringify(nextCvData) : null,
        nextCvPath,
        nextUseTailored ? 1 : 0,
        nextReviewerNotes,
        nextAts ? JSON.stringify(nextAts) : null,
        data.draftSubject ?? current.draftSubject,
        data.draftBody ?? current.draftBody,
        now(),
        id,
      );
    return this.getOpportunityById(id)!;
  }

  saveOpportunityInterviewPrep(id: number, pack: InterviewPrepPack): Opportunity {
    this.db
      .prepare('UPDATE opportunities SET interview_prep = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(pack), now(), id);
    return this.getOpportunityById(id)!;
  }

  updateOpportunityDraft(
    id: number,
    draft: Partial<Pick<Opportunity, 'draftSubject' | 'draftBody' | 'selectedCvId' | 'useTailoredCv'>>,
  ): Opportunity {
    const current = this.getOpportunityById(id)!;
    this.db
      .prepare(
        'UPDATE opportunities SET draft_subject = ?, draft_body = ?, selected_cv_id = ?, use_tailored_cv = ?, updated_at = ? WHERE id = ?',
      )
      .run(
        draft.draftSubject ?? current.draftSubject,
        draft.draftBody ?? current.draftBody,
        draft.selectedCvId === undefined ? current.selectedCvId : draft.selectedCvId,
        (draft.useTailoredCv === undefined ? current.useTailoredCv : draft.useTailoredCv) ? 1 : 0,
        now(),
        id,
      );
    return this.getOpportunityById(id)!;
  }

  setOpportunityStatus(
    id: number,
    status: OpportunityStatus,
    extra?: { screeningQuestions?: ScreeningQuestionItem[]; errorMessage?: string },
  ): Opportunity {
    this.db
      .prepare(
        `UPDATE opportunities
         SET status = ?,
             screening_questions = COALESCE(?, screening_questions),
             error_message = COALESCE(?, error_message),
             updated_at = ?
         WHERE id = ? AND status NOT IN ('completed', 'rejected')`,
      )
      .run(
        status,
        extra?.screeningQuestions ? JSON.stringify(extra.screeningQuestions) : null,
        extra?.errorMessage ?? null,
        now(),
        id,
      );
    return this.getOpportunityById(id)!;
  }

  listOpportunities(filter: OpportunityFilter = {}): Opportunity[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter.status) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    if (filter.type) {
      clauses.push('type = ?');
      params.push(filter.type);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM opportunities ${where} ORDER BY id DESC`)
      .all(...params) as unknown as OpportunityRow[];
    return rows.map(toOpportunity);
  }

  getOpportunityById(id: number): Opportunity | undefined {
    const row = this.db.prepare('SELECT * FROM opportunities WHERE id = ?').get(id) as unknown as OpportunityRow | undefined;
    return row ? toOpportunity(row) : undefined;
  }

  isTargetBlocked(dedupeKey: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS blocked FROM opportunities WHERE dedupe_key = ? AND status IN ('completed', 'rejected')")
      .get(dedupeKey);
    return row !== undefined;
  }

  listTechnoparks(city?: string): TechnoparkSeed[] {
    const rows = city
      ? (this.db.prepare('SELECT * FROM technoparks WHERE city = ? ORDER BY name ASC').all(city) as unknown as TechnoparkRow[])
      : (this.db.prepare('SELECT * FROM technoparks ORDER BY city ASC, name ASC').all() as unknown as TechnoparkRow[]);
    return rows.map(toTechnopark);
  }

  /** Moves a built-in (non-custom) technopark from a retired directory URL to its new one. */
  replaceBuiltInTechnoparkUrl(oldUrl: string, newUrl: string): void {
    this.db
      .prepare('UPDATE technoparks SET directory_url = ? WHERE directory_url = ? AND is_custom = 0')
      .run(newUrl, oldUrl);
  }

  addCustomTechnopark(input: { city: string; name: string; directoryUrl: string | null; isCustom?: boolean }): TechnoparkSeed {
    const isCustom = input.isCustom ?? true;
    const result = this.db
      .prepare('INSERT INTO technoparks (city, name, directory_url, is_custom) VALUES (?, ?, ?, ?)')
      .run(input.city, input.name, input.directoryUrl, isCustom ? 1 : 0);
    const row = this.db.prepare('SELECT * FROM technoparks WHERE id = ?').get(Number(result.lastInsertRowid)) as unknown as TechnoparkRow;
    return toTechnopark(row);
  }

  createScanRun(input: { kind: ScanKind; params?: unknown }): ScanRun {
    const result = this.db
      .prepare(
        "INSERT INTO scan_runs (kind, params, status, discovered_count, processed_count, created_at) VALUES (?, ?, 'running', 0, 0, ?)",
      )
      .run(input.kind, JSON.stringify(input.params ?? {}), now());
    return this.getScanRun(Number(result.lastInsertRowid))!;
  }

  /**
   * Scans run in memory; after a restart no worker owns a 'running' row any
   * more. Marks them failed so the UI never shows a scan that cannot finish.
   */
  failInterruptedScanRuns(message: string): number {
    return Number(
      this.db
        .prepare("UPDATE scan_runs SET status = 'failed', error_message = ?, finished_at = ? WHERE status = 'running'")
        .run(message, now()).changes,
    );
  }

  /** Tailoring runs in memory too: after a restart 'generating' rows can never finish. */
  failInterruptedTailoring(message: string): number {
    return Number(
      this.db
        .prepare(
          "UPDATE opportunities SET tailoring_status = 'failed', use_tailored_cv = 0, reviewer_notes = ? WHERE tailoring_status = 'generating'",
        )
        .run(message).changes,
    );
  }

  updateScanRun(
    id: number,
    patch: Partial<Pick<ScanRun, 'status' | 'discoveredCount' | 'processedCount' | 'errorMessage'>>,
  ): ScanRun {
    const current = this.getScanRun(id)!;
    const status = patch.status ?? current.status;
    const finishedAt = status === 'running' ? null : now();
    this.db
      .prepare(
        `UPDATE scan_runs
         SET status = ?, discovered_count = ?, processed_count = ?, error_message = ?, finished_at = ?
         WHERE id = ?`,
      )
      .run(
        status,
        patch.discoveredCount ?? current.discoveredCount,
        patch.processedCount ?? current.processedCount,
        patch.errorMessage === undefined ? current.errorMessage : patch.errorMessage,
        finishedAt,
        id,
      );
    return this.getScanRun(id)!;
  }

  saveUpskillReport(input: Omit<UpskillReport, 'id' | 'createdAt'>): UpskillReport {
    const createdAt = now();
    const result = this.db
      .prepare(
        `INSERT INTO upskill_reports (analyzed_count, top_gaps_json, summary_advice, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(input.analyzedCount, JSON.stringify(input.topGaps), input.summaryAdvice, createdAt);
    const row = this.db
      .prepare('SELECT * FROM upskill_reports WHERE id = ?')
      .get(Number(result.lastInsertRowid)) as unknown as UpskillReportRow;
    return toUpskillReport(row);
  }

  getLatestUpskillReport(): UpskillReport | null {
    const row = this.db
      .prepare('SELECT * FROM upskill_reports ORDER BY id DESC LIMIT 1')
      .get() as unknown as UpskillReportRow | undefined;
    return row ? toUpskillReport(row) : null;
  }

  private getScanRun(id: number): ScanRun | undefined {
    const row = this.db.prepare('SELECT * FROM scan_runs WHERE id = ?').get(id) as unknown as ScanRunRow | undefined;
    return row ? toScanRun(row) : undefined;
  }

  private getOpportunityByDedupeKey(dedupeKey: string): Opportunity | undefined {
    const row = this.db
      .prepare('SELECT * FROM opportunities WHERE dedupe_key = ?')
      .get(dedupeKey) as unknown as OpportunityRow | undefined;
    return row ? toOpportunity(row) : undefined;
  }

  private readJson<T extends object>(table: 'settings' | 'candidate_profile', defaults: T): T {
    const row = this.db.prepare(`SELECT data FROM ${table} WHERE id = 1`).get() as { data: string } | undefined;
    return row ? { ...defaults, ...(JSON.parse(row.data) as Partial<T>) } : { ...defaults };
  }

  private writeJson(table: 'settings' | 'candidate_profile', value: object): void {
    this.db
      .prepare(
        `INSERT INTO ${table} (id, data) VALUES (1, ?)
         ON CONFLICT(id) DO UPDATE SET data = excluded.data`,
      )
      .run(JSON.stringify(value));
  }

  private migrate(): void {
    const { user_version: version } = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
    if (version < 1) {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS cvs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          label TEXT NOT NULL,
          original_name TEXT NOT NULL,
          file_path TEXT NOT NULL,
          extracted_text TEXT NOT NULL,
          is_default INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS candidate_profile (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          data TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          data TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS opportunities (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          type TEXT NOT NULL,
          dedupe_key TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL,
          company TEXT NOT NULL,
          city TEXT,
          source_url TEXT NOT NULL,
          apply_mode TEXT NOT NULL,
          raw_description TEXT NOT NULL,
          recipient_email TEXT,
          email_type TEXT,
          status TEXT NOT NULL,
          score INTEGER,
          reasoning TEXT,
          selected_cv_id INTEGER REFERENCES cvs(id) ON DELETE SET NULL,
          draft_subject TEXT NOT NULL DEFAULT '',
          draft_body TEXT NOT NULL DEFAULT '',
          screening_questions TEXT NOT NULL DEFAULT '[]',
          error_message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS scan_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL,
          params TEXT NOT NULL,
          status TEXT NOT NULL,
          discovered_count INTEGER NOT NULL DEFAULT 0,
          processed_count INTEGER NOT NULL DEFAULT 0,
          error_message TEXT,
          created_at TEXT NOT NULL,
          finished_at TEXT
        );

        CREATE TABLE IF NOT EXISTS technoparks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          city TEXT NOT NULL,
          name TEXT NOT NULL,
          directory_url TEXT,
          is_custom INTEGER NOT NULL DEFAULT 0
        );

        PRAGMA user_version = 1;
      `);
    }

    if (version < 2) {
      const existingCols = new Set(
        (this.db.prepare('PRAGMA table_info(opportunities)').all() as { name: string }[]).map((c) => c.name),
      );
      const addCol = (col: string, ddl: string) => {
        if (!existingCols.has(col)) {
          this.db.exec(`ALTER TABLE opportunities ADD COLUMN ${col} ${ddl}`);
        }
      };

      addCol('guard_warnings', "TEXT NOT NULL DEFAULT '[]'");
      addCol('fit_breakdown', 'TEXT');
      addCol('tailoring_status', "TEXT NOT NULL DEFAULT 'none'");
      addCol('tailored_cv_data', 'TEXT');
      addCol('tailored_cv_path', 'TEXT');
      addCol('use_tailored_cv', 'INTEGER NOT NULL DEFAULT 0');
      addCol('reviewer_notes', 'TEXT');
      addCol('ats_report', 'TEXT');
      addCol('interview_prep', 'TEXT');

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS upskill_reports (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          analyzed_count INTEGER NOT NULL DEFAULT 0,
          top_gaps_json TEXT NOT NULL DEFAULT '[]',
          summary_advice TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        PRAGMA user_version = 2;
      `);
    }
  }
}

function now(): string {
  return new Date().toISOString();
}

function toCvRecord(row: CvRow): CvRecord {
  return {
    id: row.id,
    label: row.label,
    originalName: row.original_name,
    filePath: row.file_path,
    extractedText: row.extracted_text,
    isDefault: row.is_default === 1,
    createdAt: row.created_at,
  };
}

function toOpportunity(row: OpportunityRow): Opportunity {
  return {
    id: row.id,
    type: row.type,
    dedupeKey: row.dedupe_key,
    title: row.title,
    company: row.company,
    city: row.city,
    sourceUrl: row.source_url,
    applyMode: row.apply_mode,
    rawDescription: row.raw_description,
    recipientEmail: row.recipient_email,
    emailType: row.email_type,
    status: row.status,
    score: row.score,
    reasoning: row.reasoning,
    selectedCvId: row.selected_cv_id,
    draftSubject: row.draft_subject,
    draftBody: row.draft_body,
    screeningQuestions: JSON.parse(row.screening_questions || '[]') as ScreeningQuestionItem[],
    guardWarnings: JSON.parse(row.guard_warnings || '[]') as string[],
    fitBreakdown: row.fit_breakdown ? (JSON.parse(row.fit_breakdown) as FitBreakdown) : null,
    tailoringStatus: row.tailoring_status ?? 'none',
    tailoredCvData: row.tailored_cv_data ? (JSON.parse(row.tailored_cv_data) as TailoredCvData) : null,
    tailoredCvPath: row.tailored_cv_path ?? null,
    useTailoredCv: row.use_tailored_cv === 1,
    reviewerNotes: row.reviewer_notes ?? null,
    atsReport: row.ats_report ? (JSON.parse(row.ats_report) as AtsReport) : null,
    interviewPrep: row.interview_prep ? (JSON.parse(row.interview_prep) as InterviewPrepPack) : null,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toScanRun(row: ScanRunRow): ScanRun {
  return {
    id: row.id,
    kind: row.kind,
    params: row.params,
    status: row.status,
    discoveredCount: row.discovered_count,
    processedCount: row.processed_count,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}

function toTechnopark(row: TechnoparkRow): TechnoparkSeed {
  return {
    id: row.id,
    city: row.city,
    name: row.name,
    directoryUrl: row.directory_url,
    isCustom: row.is_custom === 1,
  };
}

function toUpskillReport(row: UpskillReportRow): UpskillReport {
  return {
    id: row.id,
    analyzedCount: row.analyzed_count,
    topGaps: JSON.parse(row.top_gaps_json || '[]') as UpskillGapItem[],
    summaryAdvice: row.summary_advice,
    createdAt: row.created_at,
  };
}
