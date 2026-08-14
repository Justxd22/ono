import { describe, expect, it } from 'vitest';
import type { ScanSnapshot } from '@ono/source-adapters';
import { cloneBlocksForWorker } from './scannerTransfer';

describe('cloneBlocksForWorker', () => {
  it('keeps the canonical snapshot attached when worker copies are transferred', () => {
    const rawBlock = new Uint8Array([1, 2, 3, 4]);
    const snapshot = {
      blocks: [{ height: 42, hash: '00'.repeat(32), rawBlock, agreeingSourceIds: ['a', 'b'] }],
    } as unknown as ScanSnapshot;
    const copies = cloneBlocksForWorker(snapshot);
    structuredClone(copies, { transfer: copies.map((item) => item.rawBlock.buffer) });
    expect(copies[0]?.rawBlock.byteLength).toBe(0);
    expect(snapshot.blocks[0]?.rawBlock).toEqual(new Uint8Array([1, 2, 3, 4]));
  });
});
