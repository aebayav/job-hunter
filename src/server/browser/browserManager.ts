import { chromium, type BrowserContext } from 'playwright';
import type { BrowserState } from '../../shared/types.js';
import type { SseHub } from '../events/sseHub.js';

type AuthWallSnapshot = {
  url: string;
  title: string;
  bodyText: string;
};

type Launcher = (profileDir: string) => Promise<BrowserContext>;

const isMissingChromiumBinary = (error: unknown): boolean =>
  error instanceof Error && /executable doesn't exist at/i.test(error.message);

const launchPersistentContext: Launcher = async (profileDir) => {
  const options = {
    headless: false,
    viewport: { width: 1366, height: 860 },
  } as const;

  try {
    return await chromium.launchPersistentContext(profileDir, options);
  } catch (error) {
    if (!isMissingChromiumBinary(error)) {
      throw error;
    }

    return chromium.launchPersistentContext(profileDir, {
      ...options,
      channel: 'chrome',
    });
  }
};

export function detectAuthOrCaptchaWall(
  snapshot: AuthWallSnapshot,
): { blocked: boolean; reason?: string } {
  let url: URL | undefined;
  try {
    url = new URL(snapshot.url);
  } catch {
    // Text-based CAPTCHA checks can still identify a challenge on malformed URLs.
  }

  const host = url?.hostname.toLowerCase() ?? '';
  const path = url?.pathname.toLowerCase() ?? '';
  const isLinkedIn = host === 'linkedin.com' || host.endsWith('.linkedin.com');
  const isKariyer = host === 'kariyer.net' || host.endsWith('.kariyer.net');

  if (
    (isLinkedIn && /\/(?:login|checkpoint|authwall|uas\/login|challenge)(?:[\/.]|$)/i.test(path)) ||
    (isKariyer && /\/(?:login|giris|uye-giris|account\/login)(?:[\/.]|$)/i.test(path))
  ) {
    return { blocked: true, reason: 'Login or security checkpoint detected' };
  }

  const challengeText = `${snapshot.title}\n${snapshot.bodyText}`.toLowerCase();
  if (
    /\bcaptcha\b|security verification|verify (?:that )?you(?:'|’)re human|verify you are human|prove you(?:'|’)re human|robot check|unusual activity/i.test(
      challengeText,
    )
  ) {
    return { blocked: true, reason: 'CAPTCHA or security verification detected' };
  }

  // WAF / bot-koruma reddi: sayfa normal URL'de döner ama erişim engellenir.
  // Hiçbir bypass denenmez; kullanıcıya devredilir.
  if (
    /access to this page has been denied|eri[sş]im engellendi|eri[sş]iminiz engellendi|request blocked|access denied\b|\b403 forbidden\b|rate limit exceeded|too many requests/i.test(
      challengeText,
    )
  ) {
    return { blocked: true, reason: 'Erişim engelleme / bot koruması algılandı' };
  }

  return { blocked: false };
}

/** How long a scan may sit in "Giriş Bekleniyor" before it is cancelled. */
const DEFAULT_LOGIN_WAIT_TIMEOUT_MS = 15 * 60_000;

export class BrowserManager {
  private readonly profileDir: string;
  private readonly sseHub: SseHub;
  private readonly launcher: Launcher;
  private context: BrowserContext | null = null;
  private contextPromise: Promise<BrowserContext> | null = null;
  private mutex: Promise<void> = Promise.resolve();
  private closing = false;
  private closePromise: Promise<void> | null = null;
  private loginPause: {
    promise: Promise<void>;
    resolve: () => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    previousState: BrowserState;
    previousMessage: string;
  } | null = null;
  private readonly loginWaitTimeoutMs: number;

  constructor(opts: {
    profileDir: string;
    sseHub: SseHub;
    launcher?: Launcher;
    loginWaitTimeoutMs?: number;
  }) {
    this.profileDir = opts.profileDir;
    this.sseHub = opts.sseHub;
    this.launcher = opts.launcher ?? launchPersistentContext;
    this.loginWaitTimeoutMs = opts.loginWaitTimeoutMs ?? DEFAULT_LOGIN_WAIT_TIMEOUT_MS;
  }

  /**
   * Fails a pending login pause so the scan holding the browser lock ends
   * with an error instead of waiting forever (which blocked every later scan:
   * scans run one at a time through `runExclusive`).
   */
  private abortLoginPause(message: string): void {
    const pause = this.loginPause;
    if (!pause) return;
    this.loginPause = null;
    clearTimeout(pause.timer);
    pause.reject(new Error(message));
  }

  async ensureContext(): Promise<BrowserContext> {
    if (this.closing) {
      throw new Error('BrowserManager is closing');
    }
    return this.ensureContextInternal();
  }

  private async ensureContextInternal(): Promise<BrowserContext> {
    if (this.context) {
      return this.context;
    }
    if (this.contextPromise) {
      return this.contextPromise;
    }

    const launchPromise = this.launcher(this.profileDir).then((context) => {
      this.context = context;
      context.on('close', () => {
        if (this.context === context) {
          this.context = null;
          this.abortLoginPause('Tarayıcı penceresi kapatıldı; giriş beklenen tarama iptal edildi.');
          this.sseHub.publishStatus({ browserState: 'closed', browserMessage: '' });
        }
      });
      this.sseHub.publishStatus({ browserState: 'idle', browserMessage: '' });
      return context;
    });

    this.contextPromise = launchPromise;
    try {
      return await launchPromise;
    } finally {
      if (this.contextPromise === launchPromise) {
        this.contextPromise = null;
      }
    }
  }

  runExclusive<T>(label: string, fn: (ctx: BrowserContext) => Promise<T>): Promise<T> {
    if (this.closing) {
      return Promise.reject(new Error('BrowserManager is closing'));
    }

    const task = this.mutex.then(async () => {
      const context = await this.ensureContextInternal();
      this.sseHub.publishStatus({ browserState: 'busy', browserMessage: label });
      try {
        return await fn(context);
      } finally {
        const currentState = this.sseHub.getSnapshot().browserState;
        if (currentState === 'busy') {
          this.sseHub.publishStatus({ browserState: 'idle', browserMessage: '' });
        }
      }
    });

    this.mutex = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  waitForUserLogin(reason: string): Promise<void> {
    if (this.closing) {
      return Promise.resolve();
    }
    if (this.loginPause) {
      return this.loginPause.promise;
    }

    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((complete, fail) => {
      resolve = complete;
      reject = fail;
    });
    const snapshot = this.sseHub.getSnapshot();
    const timer = setTimeout(() => {
      this.abortLoginPause(
        `Giriş ${Math.round(this.loginWaitTimeoutMs / 60_000)} dakika içinde tamamlanmadı; tarama iptal edildi (${reason}).`,
      );
      this.sseHub.publishStatus({ browserState: 'idle', browserMessage: '' });
    }, this.loginWaitTimeoutMs);
    timer.unref?.();
    this.loginPause = {
      promise,
      resolve,
      reject,
      timer,
      previousState: snapshot.browserState,
      previousMessage: snapshot.browserMessage,
    };
    this.sseHub.publishStatus({
      browserState: 'waiting_for_user_login',
      browserMessage: reason,
    });
    return promise;
  }

  resumeUserLogin(): void {
    const pause = this.loginPause;
    if (!pause) {
      return;
    }

    this.loginPause = null;
    clearTimeout(pause.timer);
    this.sseHub.publishStatus({
      browserState: pause.previousState,
      browserMessage: pause.previousMessage,
    });
    pause.resolve();
  }

  async openUrlInTab(url: string): Promise<void> {
    await this.runExclusive('Opening URL', async (context) => {
      const page = context.pages()[0] ?? (await context.newPage());
      await page.goto(url);
      await page.bringToFront();
    });
  }

  close(): Promise<void> {
    if (this.closePromise) {
      return this.closePromise;
    }

    this.closing = true;
    this.resumeUserLogin();
    const shutdown = this.mutex.then(async () => {
      const context =
        this.context ??
        (this.contextPromise ? await this.contextPromise.catch(() => null) : null);
      try {
        if (context) {
          await context.close();
        }
      } finally {
        if (this.context === context) {
          this.context = null;
        }
        this.sseHub.publishStatus({ browserState: 'closed', browserMessage: '' });
      }
    });
    this.closePromise = shutdown.then(
      () => {
        this.closing = false;
        this.closePromise = null;
      },
      (error: unknown) => {
        this.closing = false;
        this.closePromise = null;
        throw error;
      },
    );
    this.mutex = this.closePromise.then(
      () => undefined,
      () => undefined,
    );
    return this.closePromise;
  }
}
