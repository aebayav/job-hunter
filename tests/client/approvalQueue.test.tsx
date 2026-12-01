// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { ApprovalQueueView } from '../../src/client/views/ApprovalQueueView.js';

// vitest runs without globals, so RTL's automatic cleanup never registers.
afterEach(cleanup);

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

  it('keeps an approved_executing item visible in the Onay Bekleyen tab with disabled actions', () => {
    const items = [
      {
        id: 20,
        type: 'teknokent_email',
        title: 'Akme Yazılım',
        company: 'Akme',
        city: 'Ankara',
        sourceUrl: 'https://akme.test/',
        applyMode: 'email',
        recipientEmail: 'ik@akme.test',
        emailType: 'hr',
        score: 88,
        reasoning: null,
        selectedCvId: null,
        draftSubject: 'Başvuru',
        draftBody: 'Ön yazı',
        status: 'approved_executing',
        screeningQuestions: [],
        errorMessage: null,
      },
    ] as any;

    render(
      <ApprovalQueueView
        opportunities={items}
        cvs={[]}
        onSaveDraft={vi.fn()}
        onApprove={vi.fn()}
        onConfirmSubmit={vi.fn()}
        onReject={vi.fn()}
      />,
    );

    // Stays in the approval tab mid-action (no flicker out of the list)...
    // (The title renders in both the list row and the detail pane.)
    expect(screen.getAllByText('Akme Yazılım').length).toBeGreaterThan(0);
    expect(screen.getByText(/İşlem Sürüyor/i)).toBeInTheDocument();
    // ...and its actions are disabled while the server executes the approval.
    expect(screen.getByRole('button', { name: /Onay İşlemi Sürüyor…/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Reddet$/i })).toBeDisabled();
  });

  it('surfaces draft auto-save failures in the detail pane instead of swallowing them', async () => {
    const onSaveDraft = vi.fn().mockRejectedValue(new Error('Taslak kaydedilemedi'));
    const items = [
      {
        id: 30,
        type: 'teknokent_email',
        title: 'NovaAI Teknoloji',
        company: 'NovaAI',
        city: 'İstanbul',
        sourceUrl: 'https://novaai.io',
        applyMode: 'email',
        recipientEmail: 'info@novaai.io',
        emailType: 'general',
        score: 84,
        reasoning: null,
        selectedCvId: null,
        draftSubject: 'Yazılım Mühendisi Başvurusu',
        draftBody: 'Merhaba NovaAI ekibi,',
        status: 'pending_approval',
        screeningQuestions: [],
      },
    ] as any;

    render(
      <ApprovalQueueView
        opportunities={items}
        cvs={[]}
        onSaveDraft={onSaveDraft}
        onApprove={vi.fn()}
        onConfirmSubmit={vi.fn()}
        onReject={vi.fn()}
      />,
    );

    fireEvent.blur(screen.getByDisplayValue('Merhaba NovaAI ekibi,'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Taslak kaydedilemedi');
    expect(onSaveDraft).toHaveBeenCalledWith(30, expect.objectContaining({ draftBody: 'Merhaba NovaAI ekibi,' }));
  });
});
