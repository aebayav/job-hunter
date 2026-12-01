import type { Response } from 'express';
import type { LiveSystemStatus } from '../../shared/types.js';

const initialStatus: LiveSystemStatus = {
  browserState: 'closed',
  browserMessage: '',
  rpmUsed: 0,
  rpmLimit: 0,
  geminiQueued: 0,
  rateLimited: false,
  quotaWarning: null,
  activeScan: null,
  pendingApprovalCount: 0,
  waitingFormReviewCount: 0,
};

export class SseHub {
  private snapshot: LiveSystemStatus = { ...initialStatus };
  private readonly subscribers = new Set<Response>();

  subscribe(res: Response): () => void {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    this.subscribers.add(res);

    const unsubscribe = () => {
      this.subscribers.delete(res);
      res.off('close', unsubscribe);
    };

    res.once('close', unsubscribe);
    this.writeStatus(res);
    return unsubscribe;
  }

  publishStatus(patch: Partial<LiveSystemStatus>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const subscriber of this.subscribers) {
      if (subscriber.writableEnded || subscriber.destroyed) {
        this.subscribers.delete(subscriber);
        continue;
      }
      this.writeStatus(subscriber);
    }
  }

  getSnapshot(): LiveSystemStatus {
    return { ...this.snapshot };
  }

  private writeStatus(res: Response): void {
    res.write(`data: ${JSON.stringify(this.snapshot)}\n\n`);
  }
}
