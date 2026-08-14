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
export interface PolicySequence {
  kind: string;
  sequence: number;
  acceptedAt: number;
}
export interface Preference {
  key: string;
  value: string;
}
export interface CachedManifest {
  hash: string;
  bytes: Uint8Array;
  verifiedAt: number;
  storeId: string;
}
export interface DelegationObservation {
  key: string;
  bytes: Uint8Array;
  observedAt: number;
  height: number;
  transport: 'bridge' | 'direct';
}
export interface CachedRawBlock {
  hash: string;
  height: number;
  bytes: Uint8Array;
  cachedAt: number;
}

class OnoDatabase extends Dexie {
  snapshots!: EntityTable<CachedBoardSnapshot, 'network'>;
  drafts!: EntityTable<AdvertiserDraft, 'id'>;
  policySequences!: EntityTable<PolicySequence, 'kind'>;
  preferences!: EntityTable<Preference, 'key'>;
  manifests!: EntityTable<CachedManifest, 'hash'>;
  delegations!: EntityTable<DelegationObservation, 'key'>;
  rawBlocks!: EntityTable<CachedRawBlock, 'hash'>;

  constructor() {
    super('ono-observatory');
    this.version(1).stores({ snapshots: '&network, verifiedAt' });
    this.version(2).stores({ snapshots: '&network, verifiedAt', drafts: '&id, savedAt' });
    this.version(3).stores({
      snapshots: '&network, verifiedAt',
      drafts: '&id, savedAt',
      policySequences: '&kind, sequence',
    });
    this.version(4).stores({
      snapshots: '&network, verifiedAt',
      drafts: '&id, savedAt',
      policySequences: '&kind, sequence',
      preferences: '&key',
      manifests: '&hash, verifiedAt',
      delegations: '&key, observedAt',
    });
    this.version(5).stores({
      snapshots: '&network, verifiedAt',
      drafts: '&id, savedAt',
      policySequences: '&kind, sequence',
      preferences: '&key',
      manifests: '&hash, verifiedAt',
      delegations: '&key, observedAt',
      rawBlocks: '&hash, height, cachedAt',
    });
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

export async function loadPolicySequence(kind: string): Promise<number> {
  return (await database.policySequences.get(kind))?.sequence ?? 0;
}

export async function acceptPolicySequence(kind: string, sequence: number): Promise<void> {
  await database.transaction('rw', database.policySequences, async () => {
    const current = await database.policySequences.get(kind);
    if (current && sequence < current.sequence) throw new Error('Policy rollback rejected');
    await database.policySequences.put({ kind, sequence, acceptedAt: Date.now() });
  });
}

export async function loadPreference(key: string): Promise<string | undefined> {
  return (await database.preferences.get(key))?.value;
}
export async function savePreference(key: string, value: string): Promise<void> {
  await database.preferences.put({ key, value });
}
export async function loadManifest(hash: string): Promise<CachedManifest | undefined> {
  return database.manifests.get(hash);
}
export async function saveManifest(value: CachedManifest): Promise<void> {
  await database.manifests.put({ ...value, bytes: Uint8Array.from(value.bytes) });
}
export async function loadDelegation(key: string): Promise<DelegationObservation | undefined> {
  return database.delegations.get(key);
}
export async function saveDelegation(value: DelegationObservation): Promise<void> {
  await database.delegations.put({ ...value, bytes: Uint8Array.from(value.bytes) });
}
export async function loadRawBlock(hash: string): Promise<Uint8Array | undefined> {
  const cached = await database.rawBlocks.get(hash);
  return cached ? Uint8Array.from(cached.bytes) : undefined;
}
export async function saveRawBlock(hash: string, height: number, bytes: Uint8Array): Promise<void> {
  await database.transaction('rw', database.rawBlocks, async () => {
    await database.rawBlocks.put({
      hash,
      height,
      bytes: Uint8Array.from(bytes),
      cachedAt: Date.now(),
    });
    const excess = (await database.rawBlocks.count()) - 32;
    if (excess > 0) {
      const oldest = await database.rawBlocks.orderBy('cachedAt').limit(excess).primaryKeys();
      await database.rawBlocks.bulkDelete(oldest);
    }
  });
}
export async function clearAllLocalData(): Promise<void> {
  await database.transaction('rw', database.tables, async () => {
    await Promise.all(database.tables.map((table) => table.clear()));
  });
  if ('caches' in globalThis)
    await Promise.all((await caches.keys()).map((key) => caches.delete(key)));
  if ('serviceWorker' in navigator)
    await Promise.all(
      (await navigator.serviceWorker.getRegistrations()).map((item) => item.unregister()),
    );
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
