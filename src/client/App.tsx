import { useCallback, useEffect, useState } from 'react';
import type { AppSettings, CandidateProfile, CvRecord, Opportunity, TechnoparkSeed } from '../shared/types.js';
import {
  addTechnopark,
  approveOpportunity,
  confirmSubmitOpportunity,
  deleteCv,
  getProfile,
  getSettings,
  listCvs,
  listOpportunities,
  listTechnoparks,
  openBrowser,
  rejectOpportunity,
  resumeLogin,
  retryUnevaluated,
  saveProfile,
  saveSettings,
  startJobsScan,
  startTeknokentScan,
  testSmtpConnection,
  updateOpportunityDraft,
  uploadCv,
  type JobsScanParams,
  type OpportunityDraftInput,
  type SmtpTestResult,
  type TeknokentScanParams,
  type TechnoparkInput,
} from './api/client.js';
import { useLiveStatus } from './hooks/useLiveStatus.js';
import { NavRail, type ViewId } from './components/NavRail.js';
import { TopStatusBar } from './components/TopStatusBar.js';
import { ApprovalQueueView } from './views/ApprovalQueueView.js';
import { ScanLauncherView } from './views/ScanLauncherView.js';
import { CvProfileView } from './views/CvProfileView.js';
import { SettingsPromptsView } from './views/SettingsPromptsView.js';

export function App() {
  const [view, setView] = useState<ViewId>('queue');
  const status = useLiveStatus();
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [cvs, setCvs] = useState<CvRecord[]>([]);
  const [profile, setProfile] = useState<CandidateProfile | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [technoparks, setTechnoparks] = useState<TechnoparkSeed[]>([]);

  const refreshOpportunities = useCallback(async () => {
    try {
      setOpportunities(await listOpportunities());
    } catch {
      // Load failures leave the previous list; actions surface their own errors.
    }
  }, []);

  const refreshCvs = useCallback(async () => {
    try {
      setCvs(await listCvs());
    } catch {
      // Same quiet handling as the initial opportunity load.
    }
  }, []);

  const refreshTechnoparks = useCallback(async () => {
    try {
      setTechnoparks(await listTechnoparks());
    } catch {
      // Same quiet handling as the initial opportunity load.
    }
  }, []);

  useEffect(() => {
    void refreshOpportunities();
    void refreshCvs();
    void refreshTechnoparks();
    void getProfile().then(setProfile, () => undefined);
    void getSettings().then(setSettings, () => undefined);
  }, [refreshOpportunities, refreshCvs, refreshTechnoparks]);

  // Live counters change whenever the queue moves; re-pull the list then.
  const pendingCount = status?.pendingApprovalCount;
  const formCount = status?.waitingFormReviewCount;
  useEffect(() => {
    void refreshOpportunities();
  }, [pendingCount, formCount, refreshOpportunities]);

  const handleSaveDraft = useCallback(async (id: number, draft: OpportunityDraftInput): Promise<void> => {
    const updated = await updateOpportunityDraft(id, draft);
    setOpportunities((prev) => prev.map((item) => (item.id === id ? updated : item)));
  }, []);

  const handleApprove = useCallback(
    async (id: number, draft: OpportunityDraftInput): Promise<void> => {
      await updateOpportunityDraft(id, draft);
      await approveOpportunity(id);
      await refreshOpportunities();
    },
    [refreshOpportunities],
  );

  const handleConfirmSubmit = useCallback(
    async (id: number): Promise<void> => {
      await confirmSubmitOpportunity(id);
      await refreshOpportunities();
    },
    [refreshOpportunities],
  );

  const handleReject = useCallback(
    async (id: number): Promise<void> => {
      await rejectOpportunity(id);
      await refreshOpportunities();
    },
    [refreshOpportunities],
  );

  const handleStartJobsScan = useCallback(async (params: JobsScanParams) => {
    return startJobsScan(params);
  }, []);

  const handleStartTeknokentScan = useCallback(async (params: TeknokentScanParams) => {
    return startTeknokentScan(params);
  }, []);

  const handleAddTechnopark = useCallback(
    async (input: TechnoparkInput) => {
      const added = await addTechnopark(input);
      await refreshTechnoparks();
      return added;
    },
    [refreshTechnoparks],
  );

  const handleUploadCv = useCallback(
    async (files: File[], label: string, isDefault: boolean): Promise<void> => {
      for (const file of files) {
        await uploadCv(file, label, isDefault);
      }
      await refreshCvs();
    },
    [refreshCvs],
  );

  const handleDeleteCv = useCallback(
    async (id: number): Promise<void> => {
      await deleteCv(id);
      await refreshCvs();
      await refreshOpportunities();
    },
    [refreshCvs, refreshOpportunities],
  );

  const handleSaveProfile = useCallback(async (next: CandidateProfile): Promise<void> => {
    setProfile(await saveProfile(next));
  }, []);

  const handleSaveSettings = useCallback(async (patch: Partial<AppSettings>): Promise<AppSettings> => {
    const saved = await saveSettings(patch);
    setSettings(saved);
    return saved;
  }, []);

  const handleTestSmtp = useCallback(async (): Promise<SmtpTestResult> => {
    return testSmtpConnection();
  }, []);

  const handleRetryUnevaluated = useCallback(
    async (): Promise<{ requeued: number }> => {
      const result = await retryUnevaluated();
      await refreshOpportunities();
      return result;
    },
    [refreshOpportunities],
  );

  const handleOpenBrowser = useCallback(async (): Promise<void> => {
    await openBrowser();
  }, []);

  const handleResumeLogin = useCallback(async (): Promise<void> => {
    await resumeLogin();
  }, []);

  return (
    <div className="app">
      <TopStatusBar status={status} onResumeLogin={handleResumeLogin} onOpenBrowser={handleOpenBrowser} />
      <div className="app-body">
        <NavRail
          active={view}
          onSelect={setView}
          pendingCount={status?.pendingApprovalCount ?? 0}
          formCount={status?.waitingFormReviewCount ?? 0}
        />
        <main className="app-content">
          {view === 'queue' && (
            <ApprovalQueueView
              opportunities={opportunities}
              cvs={cvs}
              onSaveDraft={handleSaveDraft}
              onApprove={handleApprove}
              onConfirmSubmit={handleConfirmSubmit}
              onReject={handleReject}
            />
          )}
          {view === 'scan' && (
            <ScanLauncherView
              technoparks={technoparks}
              onStartJobsScan={handleStartJobsScan}
              onStartTeknokentScan={handleStartTeknokentScan}
              onAddTechnopark={handleAddTechnopark}
            />
          )}
          {view === 'cvs' && (
            <CvProfileView
              cvs={cvs}
              profile={profile}
              onUploadCv={handleUploadCv}
              onDeleteCv={handleDeleteCv}
              onSaveProfile={handleSaveProfile}
            />
          )}
          {view === 'settings' && (
            <SettingsPromptsView
              settings={settings}
              onSaveSettings={handleSaveSettings}
              onTestSmtp={handleTestSmtp}
              onRetryUnevaluated={handleRetryUnevaluated}
            />
          )}
        </main>
      </div>
    </div>
  );
}
