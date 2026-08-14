import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScanSnapshot } from '@ono/source-adapters';
import { parseInWorker } from './useScanner';

class FakeWorker {
  static latest: FakeWorker | undefined;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;

  constructor() {
    FakeWorker.latest = this;
  }

  postMessage() {}

  terminate() {
    this.terminated = true;
  }
}

afterEach(() => vi.unstubAllGlobals());

describe('protocol worker ownership', () => {
  it('terminates verification immediately when its scan is aborted', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const controller = new AbortController();
    const snapshot = {
      blocks: [],
    } as unknown as ScanSnapshot;
    const result = parseInWorker('signet', snapshot, controller.signal);
    controller.abort(new Error('cancelled generation'));
    await expect(result).rejects.toThrow('cancelled generation');
    expect(FakeWorker.latest?.terminated).toBe(true);
  });
});
