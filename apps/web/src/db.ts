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

export interface AdvertiserDraft {
  id: 'current';
  fields: Record<string, string>;
  savedAt: number;
}

class OnoDatabase extends Dexie {
  snapshots!: EntityTable<CachedBoardSnapshot, 'network'>;
  drafts!: EntityTable<AdvertiserDraft, 'id'>;

  constructor() {
    super('ono-observatory');
    this.version(1).stores({ snapshots: '&network, verifiedAt' });
    this.version(2).stores({ snapshots: '&network, verifiedAt', drafts: '&id, savedAt' });
  }
}

export async function loadAdvertiserDraft(): Promise<AdvertiserDraft | undefined> {
  return database.drafts.get('current');
}

export async function saveAdvertiserDraft(fields: Record<string, string>): Promise<void> {
  await database.drafts.put({ id: 'current', fields, savedAt: Date.now() });
}

export async function clearAdvertiserDraft(): Promise<void> {
  await database.drafts.delete('current');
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
