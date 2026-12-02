import type {
  AppSettings,
  CandidateProfile,
  CvRecord,
  LiveSystemStatus,
  Opportunity,
  ScanRun,
  TechnoparkSeed,
  UpskillReport,
} from '../../shared/types.js';

/** Draft fields the approval UI can edit on an opportunity. */
export interface OpportunityDraftInput {
  draftSubject: string;
  draftBody: string;
  selectedCvId: number | null;
  useTailoredCv?: boolean;
}

export interface JobsScanParams {
  platform: 'linkedin' | 'kariyernet' | 'youthall' | 'both' | 'all';
  keywords: string;
  location: string;
  limit?: number;
}

export interface ManualApplyInput {
  url?: string;
  rawText?: string;
  title?: string;
  company?: string;
  city?: string;
}

export interface TeknokentScanParams {
  city: string;
  technoparkIds?: number[];
  keywords?: string[];
  maxCompanies?: number;
}

export interface TechnoparkInput {
  city: string;
  name: string;
  directoryUrl?: string;
}

export interface SmtpTestResult {
  ok: boolean;
  message?: string;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const message = (body as { error?: string } | null)?.error;
    throw new Error(message ?? `İstek başarısız (HTTP ${res.status})`);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function jsonInit(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

export function getStatus(): Promise<LiveSystemStatus> {
  return request<LiveSystemStatus>('/api/status');
}

export function openBrowser(url?: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/api/browser/open', jsonInit('POST', url ? { url } : {}));
}

export function resumeLogin(): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/api/browser/resume-login', jsonInit('POST', {}));
}

export function listCvs(): Promise<CvRecord[]> {
  return request<CvRecord[]>('/api/cvs');
}

export function uploadCv(file: File, label: string, isDefault: boolean): Promise<CvRecord> {
  const form = new FormData();
  form.append('file', file);
  form.append('label', label);
  form.append('isDefault', isDefault ? 'true' : 'false');
  return request<CvRecord>('/api/cvs', { method: 'POST', body: form });
}

export function deleteCv(id: number): Promise<void> {
  return request<void>(`/api/cvs/${id}`, { method: 'DELETE' });
}

export function getProfile(): Promise<CandidateProfile> {
  return request<CandidateProfile>('/api/profile');
}

export function saveProfile(profile: CandidateProfile): Promise<CandidateProfile> {
  return request<CandidateProfile>('/api/profile', jsonInit('PUT', profile));
}

export function bootstrapProfileFromCvs(): Promise<CandidateProfile> {
  return request<CandidateProfile>('/api/profile/bootstrap-from-cvs', jsonInit('POST', {}));
}

export function getSettings(): Promise<AppSettings> {
  return request<AppSettings>('/api/settings');
}

export function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  return request<AppSettings>('/api/settings', jsonInit('PUT', patch));
}

export async function testSmtpConnection(): Promise<SmtpTestResult> {
  const res = await fetch('/api/settings/test-smtp', jsonInit('POST', {}));
  if (res.ok) return { ok: true };
  const body = await res.json().catch(() => null);
  const message = (body as { error?: string } | null)?.error;
  return { ok: false, message: message ?? `Bağlantı testi başarısız (HTTP ${res.status})` };
}

export function retryUnevaluated(): Promise<{ requeued: number }> {
  return request<{ requeued: number }>('/api/opportunities/retry-unevaluated', jsonInit('POST', {}));
}

export function listTechnoparks(city?: string): Promise<TechnoparkSeed[]> {
  const query = city ? `?city=${encodeURIComponent(city)}` : '';
  return request<TechnoparkSeed[]>(`/api/technoparks${query}`);
}

export function addTechnopark(input: TechnoparkInput): Promise<TechnoparkSeed> {
  return request<TechnoparkSeed>('/api/technoparks', jsonInit('POST', input));
}

export function startJobsScan(params: JobsScanParams): Promise<ScanRun[]> {
  return request<ScanRun[]>('/api/scans/jobs', jsonInit('POST', params));
}

export function startTeknokentScan(params: TeknokentScanParams): Promise<ScanRun[]> {
  return request<ScanRun[]>('/api/scans/teknokent', jsonInit('POST', params));
}

export function submitManualApply(input: ManualApplyInput): Promise<Opportunity> {
  return request<Opportunity>('/api/opportunities/manual-apply', jsonInit('POST', input));
}

export function listOpportunities(): Promise<Opportunity[]> {
  return request<Opportunity[]>('/api/opportunities');
}

export function updateOpportunityDraft(id: number, draft: OpportunityDraftInput): Promise<Opportunity> {
  return request<Opportunity>(`/api/opportunities/${id}`, jsonInit('PATCH', draft));
}

export function regenerateOpportunityCv(id: number): Promise<Opportunity> {
  return request<Opportunity>(`/api/opportunities/${id}/regenerate-cv`, jsonInit('POST', {}));
}

export function generateInterviewPrep(id: number): Promise<Opportunity> {
  return request<Opportunity>(`/api/opportunities/${id}/interview-prep`, jsonInit('POST', {}));
}

export function getLatestUpskillReport(): Promise<UpskillReport | null> {
  return request<UpskillReport | null>('/api/upskill/latest');
}

export function analyzeUpskill(): Promise<UpskillReport> {
  return request<UpskillReport>('/api/upskill/analyze', jsonInit('POST', {}));
}

export function getTailoredCvPdfUrl(id: number): string {
  return `/api/opportunities/${id}/tailored-cv.pdf`;
}

export function approveOpportunity(id: number): Promise<Opportunity> {
  return request<Opportunity>(`/api/opportunities/${id}/approve`, jsonInit('POST', {}));
}

export function confirmSubmitOpportunity(id: number): Promise<Opportunity> {
  return request<Opportunity>(`/api/opportunities/${id}/confirm-submit`, jsonInit('POST', {}));
}

export function rejectOpportunity(id: number): Promise<Opportunity> {
  return request<Opportunity>(`/api/opportunities/${id}/reject`, jsonInit('POST', {}));
}
