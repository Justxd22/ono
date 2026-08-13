import init, { parseBlock, rankObservations, verifyHeaderSegment } from './ono-wasm/ono_wasm';
import type { HeaderChainProof } from '@ono/source-adapters';

type Network = 'mainnet' | 'signet' | 'regtest';
interface BlockInput {
  height: number;
  rawBlock: Uint8Array;
}
interface ScanRequest {
  id: number;
  network: Network;
  blocks: BlockInput[];
  headerProof?: HeaderChainProof;
}

const networkBytes: Record<Network, number> = { mainnet: 0, signet: 1, regtest: 2 };
let initialized: Promise<unknown> | undefined;

self.onmessage = async (event: MessageEvent<ScanRequest>) => {
  const { id, network, blocks, headerProof } = event.data;
  try {
    initialized ??= init();
    await initialized;
    if (headerProof) {
      verifyHeaderSegment(
        networkBytes[network],
        headerProof.height,
        headerProof.header,
        headerProof.epochBoundaryHeight,
        headerProof.epochBoundaryHeader,
        headerProof.headers,
      );
    }
    const observations = blocks.flatMap(
      ({ height, rawBlock }) =>
        parseBlock(networkBytes[network], height, rawBlock) as Observation[],
    );
    const boards: Record<string, BoardEntry[]> = {};
    for (const observation of observations) {
      const key = `${observation.record.record.scope}:${observation.record.record.epoch_start}`;
      (boards[key] ??= []).push(observation as unknown as BoardEntry);
    }
    for (const [key, group] of Object.entries(boards)) boards[key] = rankObservations(group);
    self.postMessage({ id, ok: true, observations: observations.length, boards });
  } catch (error) {
    self.postMessage({
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};

interface Observation {
  record: { record: { scope: string; epoch_start: number } };
}
export interface BoardEntry {
  onion_key: number[];
  total_burn_sats: bigint;
  earliest_position: { height: number; tx_index: number; output_index: number };
  latest_position: { height: number; tx_index: number; output_index: number };
  manifest_hash: number[];
  ad_key: number[];
  contribution_count: number;
}
