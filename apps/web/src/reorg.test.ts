import { describe, expect, it } from 'vitest';
import type { Hex32, ScanSnapshot } from '@ono/source-adapters';
import { detectChainReorganization } from './useScanner';

describe('detectChainReorganization', () => {
  it('detects a tip rollback and a changed canonical slot hash', () => {
    const previous = snapshot(100, [{ height: 98, hash: '11'.repeat(32) }]);
    expect(detectChainReorganization(previous, snapshot(99, []))).toBe(true);
    expect(
      detectChainReorganization(previous, snapshot(101, [{ height: 98, hash: '22'.repeat(32) }])),
    ).toBe(true);
  });

  it('does not classify ordinary forward progress as a reorganization', () => {
    const block = { height: 98, hash: '11'.repeat(32) };
    expect(detectChainReorganization(snapshot(100, [block]), snapshot(101, [block]))).toBe(false);
  });
});

function snapshot(
  tipHeight: number,
  blocks: Array<{ height: number; hash: string }>,
): ScanSnapshot {
  return {
    network: 'signet',
    tip: { height: tipHeight, hash: 'aa'.repeat(32) as Hex32 },
    epochs: { hourly: 0, daily: 0, weekly: 0, monthly: 0 },
    requestedHeights: blocks.map((block) => block.height),
    blocks: blocks.map((block) => ({
      height: block.height,
      hash: block.hash as Hex32,
      rawBlock: new Uint8Array(),
      agreeingSourceIds: ['a', 'b'],
    })),
    sourceFailures: [],
  };
}
