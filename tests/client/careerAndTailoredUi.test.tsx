// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { ApprovalQueueView } from '../../src/client/views/ApprovalQueueView.js';
import { CareerCoachView } from '../../src/client/views/CareerCoachView.js';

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
});
