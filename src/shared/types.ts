export type OpportunityType =
  | 'job_linkedin'
  | 'job_kariyernet'
  | 'job_youthall'
  | 'teknokent_email'
  | 'manual_job';

export type ApplyMode = 'easy_apply' | 'external' | 'email';

export type EmailType = 'hr' | 'general' | null;

export type OpportunityStatus =
  | 'discovered'
  | 'evaluated'
  | 'pending_approval'
  | 'below_threshold'
  | 'approved_executing'
  | 'waiting_form_review'
  | 'completed'
  | 'failed'
  | 'rejected';

export type TailoringStatus = 'none' | 'generating' | 'ready' | 'quota_skipped' | 'failed';

export type BrowserState = 'closed' | 'idle' | 'busy' | 'waiting_for_user_login' | 'waiting_form_review';

export type ScanKind = 'linkedin' | 'kariyernet' | 'youthall' | 'teknokent';

export type ScanStatus = 'running' | 'completed' | 'failed';

export interface CvRecord {
  id: number;
  label: string;
  originalName: string;
  filePath: string;
  extractedText: string;
  isDefault: boolean;
  createdAt: string;
}

export interface CandidateProfile {
  fullName: string;
  email: string;
  phone: string;
  city: string;
  linkedinUrl: string;
  githubUrl: string;
  workPreference: string;
  experienceYears: string;
  salaryExpectation: string;
  experienceSummary: string;
  notes: string;
  languages: string;
  militaryStatus: string;
  dealBreakers: string;
  starExamples: string;
}

export interface AppSettings {
  geminiApiKey: string;
  geminiModel: string;
  rpmLimit: number;
  minScoreThreshold: number;
  jobPrompt: string;
  teknokentPrompt: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  senderName: string;
}

export interface ScreeningQuestionItem {
  question: string;
  answer: string;
}

export interface FitBreakdown {
  technicalSkills: number;
  experienceMatch: number;
  workModeLocation: number;
  languageGateScore: number;
  trMarketFit: number;
  detectedLanguage: 'tr' | 'en';
  languageGateStatus: 'pass' | 'flag' | 'fail';
  languageGateNote: string;
  dealBreakerTriggered: boolean;
  dealBreakerReason: string | null;
  /**
   * Step-1 evaluation gaps persisted through the `fit_breakdown` JSON column so
   * they survive below_threshold / quota_skipped / failed paths where no PDF (and
   * therefore no `AtsReport`) is ever compiled. `AtsReport.honestGaps` remains the
   * authoritative source whenever a tailored PDF was actually compiled.
   */
  honestGaps?: string[];
}

export interface TailoredCvExperience {
  role: string;
  company: string;
  period: string;
  location: string;
  bullets: string[];
}

export interface TailoredCvProject {
  name: string;
  detail: string;
}

export interface TailoredCvSkillGroup {
  category: string;
  items: string[];
}

export interface TailoredCvEducation {
  degree: string;
  school: string;
  year: string;
}

export interface TailoredCvData {
  language: 'tr' | 'en';
  fullName: string;
  targetHeadline: string;
  contactLine: string;
  linksLine: string;
  summary: string;
  experience: TailoredCvExperience[];
  projects: TailoredCvProject[];
  skills: TailoredCvSkillGroup[];
  education: TailoredCvEducation[];
  languages: string[];
}

export interface AtsReport {
  coveragePercent: number;
  matchedKeywords: string[];
  honestGaps: string[];
  contactLayerOk: boolean;
  pageCount: number;
}

export interface InterviewQuestionItem {
  question: string;
  whyAsked: string;
  starAnswer: string;
}

export interface InterviewGapBridge {
  gap: string;
  honestBridge: string;
}

export interface InterviewPrepPack {
  language: 'tr' | 'en';
  companyBrief: string;
  likelyQuestions: InterviewQuestionItem[];
  gapBridges: InterviewGapBridge[];
  questionsToAsk: string[];
  createdAt: string;
}

export interface UpskillGapItem {
  skill: string;
  frequency: number;
  priority: 'high' | 'medium' | 'low';
  studyPlan: string;
}

export interface UpskillReport {
  id: number;
  analyzedCount: number;
  topGaps: UpskillGapItem[];
  summaryAdvice: string;
  createdAt: string;
}

export interface Opportunity {
  id: number;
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
  status: OpportunityStatus;
  score: number | null;
  reasoning: string | null;
  selectedCvId: number | null;
  draftSubject: string;
  draftBody: string;
  screeningQuestions: ScreeningQuestionItem[];
  guardWarnings: string[];
  fitBreakdown: FitBreakdown | null;
  tailoringStatus: TailoringStatus;
  tailoredCvData: TailoredCvData | null;
  tailoredCvPath: string | null;
  useTailoredCv: boolean;
  reviewerNotes: string | null;
  atsReport: AtsReport | null;
  interviewPrep: InterviewPrepPack | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScanRun {
  id: number;
  kind: ScanKind;
  params: string;
  status: ScanStatus;
  discoveredCount: number;
  processedCount: number;
  errorMessage: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface TechnoparkSeed {
  id: number;
  city: string;
  name: string;
  directoryUrl: string | null;
  isCustom: boolean;
}

/** A job listing discovered by a read-only platform scan (LinkedIn / Kariyer.net / Youthall). */
export interface DiscoveredJob {
  title: string;
  company: string;
  city: string;
  sourceUrl: string;
  applyMode: 'easy_apply' | 'external';
  rawDescription: string;
  /**
   * PostingGuard warnings captured by adapters that pre-sanitize detail-page
   * HTML (e.g. Youthall). The orchestrator merges them with its own re-run so
   * hidden-HTML/Unicode-tag warnings are never lost for pre-cleaned listings.
   */
  guardWarnings?: string[];
}

/** A technopark company whose website exposed at least one real email address. */
export interface DiscoveredCompanyEmail {
  companyName: string;
  city: string;
  websiteUrl: string;
  sourceDirectoryUrl: string;
  rawDescription: string;
  emails: { email: string; emailType: 'hr' | 'general' }[];
}

export interface LiveSystemStatus {
  browserState: BrowserState;
  browserMessage: string;
  rpmUsed: number;
  rpmLimit: number;
  geminiQueued: number;
  rateLimited: boolean;
  quotaWarning: string | null;
  activeScan: string | null;
  pendingApprovalCount: number;
  waitingFormReviewCount: number;
}
