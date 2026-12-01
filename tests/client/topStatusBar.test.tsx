// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { TopStatusBar } from '../../src/client/components/TopStatusBar.js';
import type { LiveSystemStatus } from '../../src/shared/types.js';

// vitest runs without globals, so RTL's automatic cleanup never registers.
afterEach(cleanup);

const waitingForLoginStatus = {
  browserState: 'waiting_for_user_login',
  browserMessage: 'LinkedIn oturumu gerekli',
  rpmUsed: 0,
  rpmLimit: 10,
  geminiQueued: 0,
  rateLimited: false,
  quotaWarning: null,
  activeScan: null,
  pendingApprovalCount: 0,
  waitingFormReviewCount: 0,
} as LiveSystemStatus;

describe('TopStatusBar resume-login handling', () => {
  it('keeps the pill, disables the button while resuming, and resolves quietly on success', async () => {
    let release: (() => void) | undefined;
    const onResumeLogin = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    render(
      <TopStatusBar status={waitingForLoginStatus} onResumeLogin={onResumeLogin} onOpenBrowser={vi.fn()} />,
    );

    const button = screen.getByRole('button', { name: /Giriş Yaptım, Devam Et/i });
    fireEvent.click(button);
    expect(onResumeLogin).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Devam Ediliyor…/i)).toBeInTheDocument();
    expect(button).toBeDisabled();

    release!();
    await vi.waitFor(() => expect(screen.getByRole('button', { name: /Giriş Yaptım, Devam Et/i })).toBeEnabled());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('surfaces a rejected resume-login next to the status pill instead of swallowing it', async () => {
    const onResumeLogin = vi.fn().mockRejectedValue(new Error('Sunucuya ulaşılamadı'));
    render(
      <TopStatusBar status={waitingForLoginStatus} onResumeLogin={onResumeLogin} onOpenBrowser={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Giriş Yaptım, Devam Et/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Sunucuya ulaşılamadı');
    expect(screen.getByRole('button', { name: /Giriş Yaptım, Devam Et/i })).toBeEnabled();
  });
});
