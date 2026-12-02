export interface RateLimitQueueStats {
  usedInWindow: number;
  rpmLimit: number;
  queued: number;
  rateLimited: boolean;
}

export class QuotaExhaustedError extends Error {
  override readonly cause: unknown;

  constructor(cause?: unknown) {
    super('Gemini API quota exhausted after retrying rate-limited requests');
    this.name = 'QuotaExhaustedError';
    this.cause = cause;
  }
}

export class GeminiTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Gemini isteği ${Math.round(timeoutMs / 1000)} sn içinde yanıt vermedi (zaman aşımı)`);
    this.name = 'GeminiTimeoutError';
  }
}

interface RateLimitQueueOptions {
  rpmLimit: number;
  maxRetries?: number;
  /** Retries for 5xx/timeouts (model overloaded, network). */
  maxTransientRetries?: number;
  requestTimeoutMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  onStatsChange?: (stats: RateLimitQueueStats) => void;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class RateLimitQueue {
  private rpmLimit: number;
  private readonly maxRetries: number;
  private readonly maxTransientRetries: number;
  private readonly requestTimeoutMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly onStatsChange?: (stats: RateLimitQueueStats) => void;
  private readonly startTimes: number[] = [];
  private lastStartAt: number | undefined;
  private logicalNow = 0;
  private queued = 0;
  private rateLimited = false;
  private tail: Promise<void> = Promise.resolve();

  constructor(opts: RateLimitQueueOptions) {
    this.rpmLimit = Math.max(1, opts.rpmLimit);
    this.maxRetries = Math.max(0, opts.maxRetries ?? 2);
    this.maxTransientRetries = Math.max(0, opts.maxTransientRetries ?? 3);
    this.requestTimeoutMs = Math.max(1, opts.requestTimeoutMs ?? 90_000);
    this.sleepFn = opts.sleepFn ?? realSleep;
    this.onStatsChange = opts.onStatsChange;
  }

  setRpmLimit(rpmLimit: number): void {
    this.rpmLimit = Math.max(1, rpmLimit);
    this.emitStats();
  }

  enqueue<T>(fn: () => Promise<T>): Promise<T> {
    this.queued += 1;
    this.emitStats();

    const result = this.tail.then(async () => {
      this.queued -= 1;
      this.emitStats();
      return this.runWithRetries(fn);
    });

    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  private async runWithRetries<T>(fn: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      await this.waitForStartSlot();
      this.recordStart();
      this.rateLimited = false;
      this.emitStats();

      try {
        return await this.withTimeout(fn);
      } catch (error) {
        if (this.isTransientError(error)) {
          // 503 "high demand", 500, ağ kopması, zaman aşımı: kota sorunu
          // değil, kısa bir beklemeyle genelde düzelir.
          if (attempt >= this.maxTransientRetries) throw error;
          await this.sleep((2 ** attempt) * 5000);
          continue;
        }
        if (!this.isRateLimitError(error)) {
          throw error;
        }

        this.rateLimited = true;
        this.emitStats();

        if (attempt >= this.maxRetries) {
          throw new QuotaExhaustedError(error);
        }

        const retryAfterMs = this.getRetryAfterMs(error);
        await this.sleep(retryAfterMs ?? (2 ** attempt) * 5000);
      }
    }
  }

  private async waitForStartSlot(): Promise<void> {
    while (true) {
      const now = this.now();
      this.pruneStartTimes(now);
      const minInterval = Math.ceil(60000 / this.rpmLimit);
      const intervalWait = this.lastStartAt === undefined
        ? 0
        : Math.max(0, this.lastStartAt + minInterval - now);
      const windowWait = this.startTimes.length >= this.rpmLimit
        ? Math.max(0, this.startTimes[0] + 60000 - now)
        : 0;
      const waitMs = Math.max(intervalWait, windowWait);

      if (waitMs <= 0) {
        return;
      }

      await this.sleep(waitMs);
    }
  }

  private async sleep(ms: number): Promise<void> {
    const now = this.now();
    await this.sleepFn(ms);
    this.logicalNow = Math.max(this.logicalNow, now + ms);
  }

  private recordStart(): void {
    const now = this.now();
    this.pruneStartTimes(now);
    this.startTimes.push(now);
    this.lastStartAt = now;
  }

  private now(): number {
    this.logicalNow = Math.max(this.logicalNow, Date.now());
    return this.logicalNow;
  }

  private pruneStartTimes(now: number): void {
    while (this.startTimes.length > 0 && now - this.startTimes[0] >= 60000) {
      this.startTimes.shift();
    }
  }

  /**
   * The queue runs one request at a time, so a single request that never
   * answers would stall every evaluation behind it. Each call is capped.
   */
  private async withTimeout<T>(fn: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new GeminiTimeoutError(this.requestTimeoutMs)),
        this.requestTimeoutMs,
      );
    });
    try {
      return await Promise.race([fn(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private isTransientError(error: unknown): boolean {
    if (error instanceof GeminiTimeoutError) return true;
    if (typeof error !== 'object' || error === null) {
      return /\b(500|502|503|504)\b|UNAVAILABLE|INTERNAL|DEADLINE_EXCEEDED|high demand|overloaded/i.test(String(error));
    }
    const candidate = error as { status?: unknown; message?: unknown; code?: unknown };
    if (typeof candidate.status === 'number' && [500, 502, 503, 504].includes(candidate.status)) return true;
    return /\b(500|502|503|504)\b|UNAVAILABLE|INTERNAL|DEADLINE_EXCEEDED|high demand|overloaded|fetch failed|ECONNRESET|ETIMEDOUT/i.test(
      `${String(candidate.message ?? '')} ${String(candidate.code ?? '')}`,
    );
  }

  private isRateLimitError(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) {
      return /429|RESOURCE_EXHAUSTED/i.test(String(error));
    }

    const candidate = error as { status?: unknown; message?: unknown };
    return candidate.status === 429
      || /429|RESOURCE_EXHAUSTED/i.test(String(candidate.message ?? ''));
  }

  private getRetryAfterMs(error: unknown): number | undefined {
    if (typeof error !== 'object' || error === null) {
      return undefined;
    }

    const retryAfterMs = (error as { retryAfterMs?: unknown }).retryAfterMs;
    return typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs)
      ? retryAfterMs
      : undefined;
  }

  private emitStats(): void {
    const now = this.now();
    this.pruneStartTimes(now);
    this.onStatsChange?.({
      usedInWindow: this.startTimes.length,
      rpmLimit: this.rpmLimit,
      queued: this.queued,
      rateLimited: this.rateLimited,
    });
  }
}
