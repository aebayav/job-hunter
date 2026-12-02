// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { ApprovalQueueView } from '../../src/client/views/ApprovalQueueView.js';
import { CareerCoachView } from '../../src/client/views/CareerCoachView.js';
import type { Opportunity } from '../../src/shared/types.js';

// vitest runs without globals, so RTL's automatic cleanup never registers.
afterEach(cleanup);

describe('Tailored CV & CareerCoach UI', () => {
  it('displays 5-dimension fit breakdown, ATS coverage badge, PostingGuard warning, and CV regeneration in ApprovalQueueView', () => {
    const onRegenerateCv = vi.fn();
    const opp = {
      id: 7,
      type: 'job_youthall',
      title: 'AI Engineer',
      company: 'DeepTR',
      city: 'İstanbul',
      sourceUrl: 'https://www.youthall.com/tr/jobs/deeptr/ai-7',
      applyMode: 'external',
      recipientEmail: null,
      emailType: null,
      status: 'pending_approval',
      score: 89,
      reasoning: 'LLM ve Python deneyimi güçlü.',
      selectedCvId: 1,
      draftSubject: '',
      draftBody: 'Ön yazı',
      screeningQuestions: [],
      guardWarnings: ['Gizli HTML bloğu temizlendi'],
      tailoringStatus: 'ready',
      tailoredCvPath: 'data/tailored-cvs/opp-7-cv.pdf',
      useTailoredCv: true,
      reviewerNotes: 'Özet somutlaştırıldı.',
      atsReport: {
        coveragePercent: 88,
        matchedKeywords: ['python', 'llm'],
        honestGaps: ['Ray'],
        contactLayerOk: true,
        pageCount: 2,
      },
      fitBreakdown: {
        technicalSkills: 92,
        experienceMatch: 88,
        workModeLocation: 85,
        languageGateScore: 90,
        trMarketFit: 85,
        detectedLanguage: 'en',
        languageGateStatus: 'flag',
        languageGateNote: 'İleri İngilizce mülakat',
        dealBreakerTriggered: false,
        dealBreakerReason: null,
      },
      interviewPrep: null,
      errorMessage: null,
    } as any;

    render(
      <ApprovalQueueView
        opportunities={[opp]}
        cvs={[{ id: 1, label: 'Ana CV', originalName: 'ana.pdf' } as any]}
        onSaveDraft={vi.fn()}
        onApprove={vi.fn()}
        onConfirmSubmit={vi.fn()}
        onReject={vi.fn()}
        onRegenerateCv={onRegenerateCv}
      />,
    );

    expect(screen.getByText(/Gizli HTML bloğu temizlendi/i)).toBeInTheDocument();
    expect(screen.getByText(/%88 ATS/i)).toBeInTheDocument();
    expect(screen.getByText(/Ray/)).toBeInTheDocument();
    expect(screen.getByText(/Özet somutlaştırıldı/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /CV Yenile/i }));
    expect(onRegenerateCv).toHaveBeenCalledWith(7);
  });

  it('renders STAR interview prep pack and Upskill report trigger in CareerCoachView', () => {
    const onGenerateUpskill = vi.fn();
    render(
      <CareerCoachView
        opportunities={[
          {
            id: 7,
            title: 'AI Engineer',
            company: 'DeepTR',
            city: 'İstanbul',
            status: 'completed',
            interviewPrep: {
              language: 'tr',
              companyBrief: 'DeepTR doğal dil işleme ürünleri geliştirir.',
              likelyQuestions: [
                {
                  question: 'Üretimde LLM gecikmesini nasıl düşürdünüz?',
                  whyAsked: 'Ölçekleme',
                  starAnswer: 'S/T/A/R yanıtı',
                },
              ],
              gapBridges: [
                {
                  gap: 'Ray',
                  honestBridge: 'Dağıtık görev kuyrukları deneyimimle hızlı adapte olurum.',
                },
              ],
              questionsToAsk: ['İlk 6 ayda başarı kriteri nedir?'],
              createdAt: '2026-12-02',
            },
          } as any,
        ]}
        latestUpskill={null}
        onGenerateInterviewPrep={vi.fn()}
        onGenerateUpskill={onGenerateUpskill}
      />,
    );

    expect(screen.getByText(/Üretimde LLM gecikmesini nasıl düşürdünüz\?/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Beceri Açığı Analizi/i }));
    expect(onGenerateUpskill).toHaveBeenCalled();
  });

  it('drops stale local draft edits after CV regeneration and approves the regenerated values', async () => {
    const onApprove = vi.fn();
    const baseOpp = {
      id: 9,
      type: 'job_youthall',
      title: 'Backend Developer',
      company: 'DeepTR',
      city: 'İstanbul',
      sourceUrl: 'https://www.youthall.com/tr/jobs/deeptr/backend-9',
      applyMode: 'external',
      recipientEmail: null,
      emailType: null,
      status: 'pending_approval',
      score: 89,
      reasoning: 'Go deneyimi güçlü.',
      selectedCvId: 1,
      draftSubject: 'Eski Konu',
      draftBody: 'Eski Gövde',
      screeningQuestions: [],
      guardWarnings: [],
      tailoringStatus: 'ready',
      tailoredCvPath: 'data/tailored-cvs/opp-9-cv.pdf',
      useTailoredCv: true,
      reviewerNotes: null,
      atsReport: null,
      fitBreakdown: null,
      interviewPrep: null,
      errorMessage: null,
    } as any;
    const regenerated: Opportunity = {
      ...baseOpp,
      draftSubject: 'Yeni Terzi Konu',
      draftBody: 'Yeni Terzi Gövde',
    };

    // Parent-controlled harness: regeneration resolves and refreshes the
    // opportunity from the server, exactly like App.tsx does.
    function Harness() {
      const [opp, setOpp] = useState<Opportunity>(baseOpp);
      return (
        <ApprovalQueueView
          opportunities={[opp]}
          cvs={[{ id: 1, label: 'Ana CV', originalName: 'ana.pdf' } as any]}
          onSaveDraft={vi.fn().mockResolvedValue(undefined)}
          onApprove={onApprove}
          onConfirmSubmit={vi.fn()}
          onReject={vi.fn()}
          onRegenerateCv={(id) => {
            setOpp({ ...regenerated, id });
            return Promise.resolve();
          }}
        />
      );
    }

    render(<Harness />);

    // User makes local edits that would previously shadow the regenerated values.
    fireEvent.change(screen.getByLabelText(/Konu/i), { target: { value: 'Kullanıcının eski düzenlemesi' } });
    fireEvent.change(screen.getByLabelText(/Ön yazı/i), { target: { value: 'Eski yerel gövde' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /CV Yenile/i }));
    });

    // Fresh server values win after regeneration; stale edits are gone.
    expect(screen.getByDisplayValue('Yeni Terzi Konu')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Yeni Terzi Gövde')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Onayla/i }));
    expect(onApprove).toHaveBeenCalledWith(
      9,
      expect.objectContaining({ draftSubject: 'Yeni Terzi Konu', draftBody: 'Yeni Terzi Gövde' }),
    );
  });

  it('disables the approve action with a hazırlanıyor note while the tailored CV is still generating', () => {
    const onApprove = vi.fn();
    const opp = {
      id: 12,
      type: 'job_youthall',
      title: 'AI Engineer',
      company: 'DeepTR',
      city: 'İstanbul',
      sourceUrl: 'https://www.youthall.com/tr/jobs/deeptr/ai-12',
      applyMode: 'external',
      recipientEmail: null,
      emailType: null,
      status: 'pending_approval',
      score: 89,
      reasoning: null,
      selectedCvId: 1,
      draftSubject: 'Konu',
      draftBody: 'Gövde',
      screeningQuestions: [],
      guardWarnings: [],
      tailoringStatus: 'generating',
      tailoredCvPath: null,
      useTailoredCv: false,
      reviewerNotes: null,
      atsReport: null,
      fitBreakdown: null,
      interviewPrep: null,
      errorMessage: null,
    } as any;

    render(
      <ApprovalQueueView
        opportunities={[opp]}
        cvs={[{ id: 1, label: 'Ana CV', originalName: 'ana.pdf' } as any]}
        onSaveDraft={vi.fn()}
        onApprove={onApprove}
        onConfirmSubmit={vi.fn()}
        onReject={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: /CV Hazırlanıyor/i })).toBeDisabled();
    expect(
      screen.getByText(/Terzi işi CV hazırlanıyor; işlem bitince onaylayabilirsiniz/i),
    ).toBeInTheDocument();
    // The item itself stays visible and selectable in the approval queue.
    // (The title renders in both the list row and the detail pane.)
    expect(screen.getAllByText('AI Engineer').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /CV Hazırlanıyor/i }));
    expect(onApprove).not.toHaveBeenCalled();
  });
});
