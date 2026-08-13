import Dexie, { type EntityTable } from 'dexie';
import type { OnoNetwork, ScanSnapshot } from '@ono/source-adapters';
import type { BoardEntry } from './useScanner';

export interface CachedBoardSnapshot {
  network: OnoNetwork;
  verifiedAt: number;
  snapshot: ScanSnapshot;
  boards: Record<string, BoardEntry[]>;
  observations: number;
}

class OnoDatabase extends Dexie {
  snapshots!: EntityTable<CachedBoardSnapshot, 'network'>;

  constructor() {
    super('ono-observatory');
    this.version(1).stores({ snapshots: '&network, verifiedAt' });
  }
}

const database = new OnoDatabase();

export async function loadCachedSnapshot(
  network: OnoNetwork,
): Promise<CachedBoardSnapshot | undefined> {
  return database.snapshots.get(network);
}

export async function saveCachedSnapshot(value: CachedBoardSnapshot): Promise<void> {
  const snapshot: ScanSnapshot = {
    ...value.snapshot,
    blocks: value.snapshot.blocks.map((block) => ({ ...block, rawBlock: new Uint8Array() })),
  };
  await database.snapshots.put({ ...value, snapshot });
}
