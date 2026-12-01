export type OpportunityType = 'job_linkedin' | 'job_kariyernet' | 'teknokent_email';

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

export type BrowserState = 'closed' | 'idle' | 'busy' | 'waiting_for_user_login' | 'waiting_form_review';

export type ScanKind = 'linkedin' | 'kariyernet' | 'teknokent';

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

/** A job listing discovered by a read-only platform scan (LinkedIn / Kariyer.net). */
export interface DiscoveredJob {
  title: string;
  company: string;
  city: string;
  sourceUrl: string;
  applyMode: 'easy_apply' | 'external';
  rawDescription: string;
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
