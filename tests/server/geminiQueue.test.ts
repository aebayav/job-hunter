import { describe, it, expect, vi } from 'vitest';
import { QuotaExhaustedError, RateLimitQueue } from '../../src/server/ai/rateLimitQueue.js';
import { GeminiService } from '../../src/server/ai/geminiService.js';

describe('RateLimitQueue & GeminiService', () => {
  it('spaces calls according to rpmLimit and retries on 429 before succeeding', async () => {
    const delays: number[] = [];
    const sleepFn = async (ms: number) => { delays.push(ms); };
    const queue = new RateLimitQueue({ rpmLimit: 10, maxRetries: 2, sleepFn });

    let attempts = 0;
    const result = await queue.enqueue(async () => {
      attempts++;
      if (attempts === 1) {
        const err = Object.assign(new Error('Too Many Requests'), { status: 429 });
        throw err;
      }
      return 'ok';
    });

    expect(result).toBe('ok');
    expect(attempts).toBe(2);
    expect(delays.some((d) => d >= 1000)).toBe(true);
  });

  it('throws QuotaExhaustedError after 429 retries and preserves the original cause', async () => {
    const originalError = Object.assign(new Error('Too Many Requests'), { status: 429 });
    const queue = new RateLimitQueue({ rpmLimit: 60, maxRetries: 1, sleepFn: async () => {} });
    let attempts = 0;

    const result = queue.enqueue(async () => {
      attempts++;
      throw originalError;
    });

    await expect(result).rejects.toBeInstanceOf(QuotaExhaustedError);
    await expect(result).rejects.toMatchObject({
      name: 'QuotaExhaustedError',
      cause: originalError,
    });
    expect(attempts).toBe(2);
  });

  it('retries 503 "high demand" errors with backoff instead of failing (not a quota error)', async () => {
    // Gerçek hata: {"error":{"code":503,"message":"This model is currently experiencing high demand..."}}
    const queue = new RateLimitQueue({ rpmLimit: 60, sleepFn: async () => {} });
    let attempts = 0;
    const result = await queue.enqueue(async () => {
      attempts++;
      if (attempts < 3) {
        throw new Error('{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}');
      }
      return 'ok';
    });
    expect(result).toBe('ok');
    expect(attempts).toBe(3);
  });

  it('gives up on persistent 503s with the original error, not QuotaExhaustedError', async () => {
    const queue = new RateLimitQueue({ rpmLimit: 60, maxTransientRetries: 1, sleepFn: async () => {} });
    const result = queue.enqueue(async () => {
      throw Object.assign(new Error('UNAVAILABLE'), { status: 503 });
    });
    await expect(result).rejects.toThrow('UNAVAILABLE');
    await expect(result).rejects.not.toBeInstanceOf(QuotaExhaustedError);
  });

  it('times out a hanging request so the next queued call still runs', async () => {
    const queue = new RateLimitQueue({ rpmLimit: 600, maxTransientRetries: 0, requestTimeoutMs: 20, sleepFn: async () => {} });
    const hanging = queue.enqueue(() => new Promise<string>(() => undefined));
    const next = queue.enqueue(async () => 'sonraki');
    await expect(hanging).rejects.toThrow('zaman aşımı');
    await expect(next).resolves.toBe('sonraki');
  });

  it('throws QuotaExhaustedError when the error message indicates exhausted quota', async () => {
    const originalError = new Error('RESOURCE_EXHAUSTED: quota exceeded');
    const queue = new RateLimitQueue({ rpmLimit: 60, maxRetries: 1, sleepFn: async () => {} });
    let attempts = 0;

    const result = queue.enqueue(async () => {
      attempts++;
      throw originalError;
    });

    await expect(result).rejects.toBeInstanceOf(QuotaExhaustedError);
    await expect(result).rejects.toMatchObject({
      name: 'QuotaExhaustedError',
      cause: originalError,
    });
    expect(attempts).toBe(2);
  });

  it('parses structured JSON evaluation and clamps selectedCvId to an existing CV', async () => {
    const fakeClient = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          text: JSON.stringify({
            score: 87,
            reasoning: 'Go ve mikroservis deneyimi tam uyumlu.',
            selectedCvId: 999, // invalid ID -> must fall back to default/first CV
            draftSubject: 'Yazılım Mühendisi Başvurusu',
            draftBody: 'Merhaba ekibinizle çalışmak isterim.',
          }),
        }),
      },
    };
    const queue = new RateLimitQueue({ rpmLimit: 60, sleepFn: async () => {} });
    const svc = new GeminiService(queue, () => fakeClient as any);
    const out = await svc.evaluateOpportunity({
      opportunity: { id: 1, type: 'teknokent_email', title: 'SimSoft', company: 'SimSoft', rawDescription: 'Go backend' } as any,
      cvs: [{ id: 3, label: 'Backend CV', extractedText: 'Go developer', isDefault: true } as any],
      profile: { fullName: 'Ada Lovelace' } as any,
      settings: { geminiApiKey: 'test-key', geminiModel: 'gemini-3.5-flash-lite', jobPrompt: 'p1', teknokentPrompt: 'p2' } as any,
    });
    expect(out.score).toBe(87);
    expect(out.selectedCvId).toBe(3);
  });
});
