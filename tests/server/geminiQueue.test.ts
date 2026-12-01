import { describe, it, expect, vi } from 'vitest';
import { RateLimitQueue } from '../../src/server/ai/rateLimitQueue.js';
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
      settings: { geminiApiKey: 'test-key', geminiModel: 'gemini-2.5-flash', jobPrompt: 'p1', teknokentPrompt: 'p2' } as any,
    });
    expect(out.score).toBe(87);
    expect(out.selectedCvId).toBe(3);
  });
});
