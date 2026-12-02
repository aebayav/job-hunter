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

  it('detects Kariyer.net .aspx login paths and does not over-block lookalike paths', () => {
    expect(detectAuthOrCaptchaWall({
      url: 'https://www.kariyer.net/giris.aspx',
      title: 'Üye Girişi - Kariyer.net',
      bodyText: 'E-posta adresiniz Şifreniz',
    }).blocked).toBe(true);

    expect(detectAuthOrCaptchaWall({
      url: 'https://www.kariyer.net/uye-giris.aspx?ReturnUrl=/is-ilanlari',
      title: 'Giriş',
      bodyText: '',
    }).blocked).toBe(true);

    expect(detectAuthOrCaptchaWall({
      url: 'https://www.linkedin.com/uas/login.aspx?session_redirect=%2Fjobs',
      title: 'LinkedIn',
      bodyText: '',
    }).blocked).toBe(true);

    expect(detectAuthOrCaptchaWall({
      url: 'https://www.kariyer.net/is-ilanlari/girisimci-yetistirme-programi',
      title: 'Girişimci Programı',
      bodyText: 'Hemen Başvur',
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

  it('fails a pending login wait when the browser window is closed, releasing the lock for queued scans', async () => {
    // Gerçek durum (tarama #43-45): LinkedIn girişi beklenirken pencere
    // kapandı, bekleme hiç bitmedi ve sıradaki teknokent taraması saatlerce
    // hiç başlamadı.
    let closeCb: (() => void) | undefined;
    const launcher = vi.fn(async () => ({
      on: vi.fn((event: string, cb: () => void) => {
        if (event === 'close') closeCb = cb;
      }),
      pages: () => [],
    }) as any);
    const hub = new SseHub();
    const mgr = new BrowserManager({ profileDir: 'data/test', sseHub: hub, launcher });

    const stuckScan = mgr.runExclusive('LinkedIn', async () => {
      await mgr.waitForUserLogin('LinkedIn oturumu gerekli');
      return 'should not finish';
    });
    let queuedRan = false;
    const queuedScan = mgr.runExclusive('Teknokent', async () => {
      queuedRan = true;
    });

    await vi.waitFor(() => expect(hub.getSnapshot().browserState).toBe('waiting_for_user_login'));
    closeCb?.();

    await expect(stuckScan).rejects.toThrow('Tarayıcı penceresi kapatıldı');
    await queuedScan;
    expect(queuedRan).toBe(true);
  });

  it('cancels a login wait after the timeout', async () => {
    const hub = new SseHub();
    const mgr = new BrowserManager({
      profileDir: 'data/test',
      sseHub: hub,
      launcher: async () => ({ on: vi.fn(), pages: () => [] }) as any,
      loginWaitTimeoutMs: 20,
    });
    await expect(mgr.waitForUserLogin('Kariyer.net oturumu')).rejects.toThrow('dakika içinde tamamlanmadı');
    expect(hub.getSnapshot().browserState).toBe('idle');
  });

  it('serializes openUrlInTab after an in-flight exclusive browser task', async () => {
    const events: string[] = [];
    let releaseTask!: () => void;
    let signalTaskStarted!: () => void;
    const taskGate = new Promise<void>((resolve) => { releaseTask = resolve; });
    const taskStarted = new Promise<void>((resolve) => { signalTaskStarted = resolve; });
    const page = {
      goto: vi.fn(async () => { events.push('navigation:start'); }),
      bringToFront: vi.fn(async () => { events.push('navigation:end'); }),
    };
    const context = {
      on: vi.fn(),
      pages: () => [page],
      newPage: vi.fn(),
      close: vi.fn(),
    };
    const mgr = new BrowserManager({
      profileDir: 'data/test',
      sseHub: new SseHub(),
      launcher: async () => context as any,
    });

    const activeTask = mgr.runExclusive('active task', async () => {
      events.push('task:start');
      signalTaskStarted();
      await taskGate;
      events.push('task:end');
    });
    await taskStarted;

    const navigation = mgr.openUrlInTab('https://example.com');
    await Promise.resolve();
    const eventsBeforeTaskRelease = [...events];

    releaseTask();
    await Promise.all([activeTask, navigation]);
    expect(eventsBeforeTaskRelease).toEqual(['task:start']);
    expect(events).toEqual([
      'task:start',
      'task:end',
      'navigation:start',
      'navigation:end',
    ]);
  });

  it('waits for active exclusive work before closing and rejects new work during shutdown', async () => {
    let contextClosed = false;
    let releaseTask!: () => void;
    let signalTaskStarted!: () => void;
    const taskGate = new Promise<void>((resolve) => { releaseTask = resolve; });
    const taskStarted = new Promise<void>((resolve) => { signalTaskStarted = resolve; });
    const context = {
      on: vi.fn(),
      pages: () => [],
      close: vi.fn(async () => { contextClosed = true; }),
    };
    const mgr = new BrowserManager({
      profileDir: 'data/test',
      sseHub: new SseHub(),
      launcher: async () => context as any,
    });

    const activeTask = mgr.runExclusive('active task', async () => {
      signalTaskStarted();
      await taskGate;
      if (contextClosed) {
        throw new Error('Target page, context or browser has been closed');
      }
    });
    await taskStarted;

    const shutdown = mgr.close();
    let lateTaskStarted = false;
    const lateTask = mgr.runExclusive('late task', async () => {
      lateTaskStarted = true;
    });
    const lateTaskResult = lateTask.then(
      () => null,
      (error: unknown) => error,
    );
    const activeTaskResult = activeTask.then(
      () => null,
      (error: unknown) => error,
    );
    const closedBeforeTaskFinished = contextClosed;

    releaseTask();
    await shutdown;
    const [activeTaskError, lateTaskError] = await Promise.all([
      activeTaskResult,
      lateTaskResult,
    ]);

    expect(closedBeforeTaskFinished).toBe(false);
    expect(activeTaskError).toBeNull();
    expect(lateTaskError).toBeInstanceOf(Error);
    expect((lateTaskError as Error).message).toBe('BrowserManager is closing');
    expect(lateTaskStarted).toBe(false);
    expect(contextClosed).toBe(true);
  });

  it('resumes a login pause so shutdown can wait for the active task to settle', async () => {
    const hub = new SseHub();
    const context = {
      on: vi.fn(),
      pages: () => [],
      close: vi.fn(),
    };
    const mgr = new BrowserManager({
      profileDir: 'data/test',
      sseHub: hub,
      launcher: async () => context as any,
    });
    let signalLoginWait!: () => void;
    const loginWaiting = new Promise<void>((resolve) => { signalLoginWait = resolve; });
    const activeTask = mgr.runExclusive('login task', async () => {
      const pause = mgr.waitForUserLogin('Please sign in');
      signalLoginWait();
      await pause;
    });

    await loginWaiting;
    const shutdown = mgr.close();
    const stateAfterShutdownRequested = hub.getSnapshot().browserState;
    mgr.resumeUserLogin();
    await Promise.all([activeTask, shutdown]);

    expect(stateAfterShutdownRequested).not.toBe('waiting_for_user_login');
    expect(context.close).toHaveBeenCalledOnce();
  });

  it('does not start a new login pause after shutdown has begun', async () => {
    let finishClose!: () => void;
    const closeGate = new Promise<void>((resolve) => { finishClose = resolve; });
    const hub = new SseHub();
    const context = {
      on: vi.fn(),
      pages: () => [],
      close: vi.fn(async () => { await closeGate; }),
    };
    const mgr = new BrowserManager({
      profileDir: 'data/test',
      sseHub: hub,
      launcher: async () => context as any,
    });

    await mgr.ensureContext();
    const shutdown = mgr.close();
    const loginPause = mgr.waitForUserLogin('Please sign in');
    const waitingForLoginDuringShutdown =
      hub.getSnapshot().browserState === 'waiting_for_user_login';
    mgr.resumeUserLogin();
    finishClose();
    await Promise.all([shutdown, loginPause]);

    expect(waitingForLoginDuringShutdown).toBe(false);
  });
});
