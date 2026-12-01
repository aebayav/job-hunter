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
