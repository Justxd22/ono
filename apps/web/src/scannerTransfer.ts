import type { ScanSnapshot } from '@ono/source-adapters';

export interface WorkerBlock {
  height: number;
  rawBlock: Uint8Array;
}

/** Creates worker-owned copies so transferring buffers cannot detach the verified snapshot. */
export function cloneBlocksForWorker(snapshot: ScanSnapshot): WorkerBlock[] {
  return snapshot.blocks.map(({ height, rawBlock }) => ({
    height,
    rawBlock: Uint8Array.from(rawBlock),
  }));
}
