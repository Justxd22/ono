import { useCallback, useEffect, useRef, useState } from 'react';
import {
  EsploraBitcoinSource,
  CoreJsonRpcSource,
  OnoGatewaySource,
  scanCurrentSlots,
  scanEpochSlots,
  type OnoNetwork,
  type OnoScope,
  type ScanSnapshot,
  type HeaderCheckpoint,
} from '@ono/source-adapters';
import {
  acceptPolicySequence,
  loadCachedSnapshot,
  loadPolicySequence,
  saveCachedSnapshot,
  loadRawBlock,
  saveRawBlock,
} from './db';
import { fetchVerifiedPolicy } from './signedPolicy';
import { selectPolicyKeys } from './policyKeys';
import { cloneBlocksForWorker } from './scannerTransfer';

const rawBlockCache = { load: loadRawBlock, save: saveRawBlock };

export interface BoardEntry {
  onion_key: number[];
  total_burn_sats: bigint;
  earliest_position: { height: number; tx_index: number; output_index: number };
  latest_position: { height: number; tx_index: number; output_index: number };
  manifest_hash: number[];
  ad_key: number[];
  contribution_count: number;
}

interface RuntimeConfig {
  network: OnoNetwork;
  mainnetCreatorEnabled: boolean;
  telemetry: false;
  build: string;
  sources: Array<{ id: string; kind: 'esplora' | 'core-rpc' | 'ono-gateway'; url: string }>;
  contentStores: Array<{ id: string; url: string }>;
  endpointRegistry?: PolicyReference;
  safetyRegistry?: PolicyReference;
  headerCheckpoint?: {
    height: number;
    headerHex: string;
    epochBoundaryHeight: number;
    epochBoundaryHeaderHex: string;
  };
}

interface PolicyReference {
  documentUrl: string;
  signatureUrl: string;
  keyIds: string[];
}
interface EndpointPolicy {
  sources: RuntimeConfig['sources'];
  contentStores: RuntimeConfig['contentStores'];
}
export interface SafetyEntry {
  onionKey?: string;
  manifestHash?: string;
  severity: 'warning' | 'critical';
  reasonCode: string;
  note: string;
  expiresAt: number;
}
interface SafetyPolicy {
  entries: SafetyEntry[];
}

type ReadyScannerState = {
  status: 'ready';
  snapshot: ScanSnapshot;
  boards: Record<string, BoardEntry[]>;
  observations: number;
  contentStores: Array<{ id: string; url: string }>;
  safetyEntries: SafetyEntry[];
  verifiedAt: number;
  chainTransition?: 'reorg';
};

type ScannerBaseState =
  | {
      status: 'loading';
      phase: string;
      previous?: ReadyScannerState;
    }
  | ReadyScannerState
  | { status: 'frozen'; error: string; previous?: ReadyScannerState };

export type HistoricalScanState =
  | { status: 'idle' }
  | { status: 'loading'; scope: OnoScope; epoch: number }
  | {
      status: 'ready';
      scope: OnoScope;
      epoch: number;
      snapshot: ScanSnapshot;
      board: BoardEntry[];
      observations: number;
      verifiedAt: number;
    }
  | { status: 'error'; scope: OnoScope; epoch: number; error: string };

export type ScannerState = ScannerBaseState & {
  historical: HistoricalScanState;
  scanPrevious(scope: OnoScope, epoch: number): Promise<void>;
};

export function useScanner(): ScannerState {
  const [state, setState] = useState<ScannerBaseState>({
    status: 'loading',
    phase: 'Loading source configuration',
  });
  const [historical, setHistorical] = useState<HistoricalScanState>({ status: 'idle' });
  const lastReady = useRef<ReadyScannerState | undefined>(undefined);
  const scanContext = useRef<{
    network: OnoNetwork;
    sources: Array<EsploraBitcoinSource | CoreJsonRpcSource | OnoGatewaySource>;
    checkpoint: HeaderCheckpoint | undefined;
  }>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      try {
        const response = await fetch('/ono-runtime.json', {
          credentials: 'same-origin',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`Runtime configuration returned HTTP ${response.status}`);
        const config = (await response.json()) as RuntimeConfig;
        if (
          config.telemetry !== false ||
          !Array.isArray(config.sources) ||
          config.sources.length < 2
        ) {
          throw new Error('Runtime configuration violates ONO source/privacy requirements');
        }
        const endpointPolicy = config.endpointRegistry
          ? await loadPolicy(
              'endpoints',
              config.endpointRegistry,
              validateEndpointPolicy,
              controller.signal,
            )
          : undefined;
        const selectedSources = endpointPolicy?.sources ?? config.sources;
        const selectedStores = endpointPolicy?.contentStores ?? config.contentStores ?? [];
        validateEndpoints(selectedSources, selectedStores);
        const safetyPolicy = config.safetyRegistry
          ? await loadPolicy(
              'safety',
              config.safetyRegistry,
              validateSafetyPolicy,
              controller.signal,
            )
          : undefined;
        const safetyEntries = validateSafetyEntries(safetyPolicy?.entries ?? []);
        const cached = await loadCachedSnapshot(config.network);
        if (cached) {
          lastReady.current = {
            status: 'ready',
            snapshot: cached.snapshot,
            boards: cached.boards,
            observations: cached.observations,
            contentStores: selectedStores,
            safetyEntries,
            verifiedAt: cached.verifiedAt,
          };
        }
        setState({
          status: 'loading',
          phase: 'Establishing Bitcoin source quorum',
          ...(lastReady.current ? { previous: lastReady.current } : {}),
        });
        const sources = selectedSources.map(({ id, kind, url }) => {
          if (kind === 'core-rpc') return new CoreJsonRpcSource(id, url);
          if (kind === 'ono-gateway') return new OnoGatewaySource(id, url, config.network);
          return new EsploraBitcoinSource(id, url);
        });
        const checkpoint: HeaderCheckpoint | undefined = config.headerCheckpoint
          ? {
              height: config.headerCheckpoint.height,
              header: strictHex(config.headerCheckpoint.headerHex, 80, 'checkpoint header'),
              epochBoundaryHeight: config.headerCheckpoint.epochBoundaryHeight,
              epochBoundaryHeader: strictHex(
                config.headerCheckpoint.epochBoundaryHeaderHex,
                80,
                'difficulty-boundary header',
              ),
            }
          : undefined;
        scanContext.current = { network: config.network, sources, checkpoint };
        const snapshot = await scanCurrentSlots(
          config.network,
          sources,
          controller.signal,
          checkpoint,
          rawBlockCache,
        );
        setState({
          status: 'loading',
          phase: `Verifying ${snapshot.blocks.length} qualifying blocks`,
          ...(lastReady.current ? { previous: lastReady.current } : {}),
        });
        const parsed = await parseInWorker(config.network, snapshot, controller.signal);
        const reorg = lastReady.current
          ? detectChainReorganization(lastReady.current.snapshot, snapshot)
          : false;
        const ready: ReadyScannerState = {
          status: 'ready',
          snapshot,
          ...parsed,
          contentStores: selectedStores,
          safetyEntries,
          verifiedAt: Date.now(),
          ...(reorg ? { chainTransition: 'reorg' as const } : {}),
        };
        lastReady.current = ready;
        setState(ready);
        await saveCachedSnapshot({
          network: config.network,
          verifiedAt: ready.verifiedAt,
          snapshot,
          boards: parsed.boards,
          observations: parsed.observations,
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        setState({
          status: 'frozen',
          error: error instanceof Error ? error.message : String(error),
          ...(lastReady.current ? { previous: lastReady.current } : {}),
        });
      } finally {
        if (!controller.signal.aborted) refreshTimer = setTimeout(() => void run(), 60_000);
      }
    };
    void run();
    return () => {
      controller.abort();
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
    };
  }, []);

  const scanPrevious = useCallback(async (scope: OnoScope, epoch: number) => {
    const context = scanContext.current;
    if (!context) {
      setHistorical({ status: 'error', scope, epoch, error: 'Live source quorum is not ready' });
      return;
    }
    setHistorical({ status: 'loading', scope, epoch });
    const controller = new AbortController();
    try {
      const snapshot = await scanEpochSlots(
        context.network,
        context.sources,
        scope,
        epoch,
        controller.signal,
        context.checkpoint,
        rawBlockCache,
      );
      const parsed = await parseInWorker(context.network, snapshot, controller.signal);
      setHistorical({
        status: 'ready',
        scope,
        epoch,
        snapshot,
        board: parsed.boards[`${scope}:${epoch}`] ?? [],
        observations: parsed.observations,
        verifiedAt: Date.now(),
      });
    } catch (error) {
      setHistorical({
        status: 'error',
        scope,
        epoch,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      controller.abort();
    }
  }, []);

  return { ...state, historical, scanPrevious } as ScannerState;
}

function strictHex(value: string, bytes: number, field: string): Uint8Array {
  if (value.length !== bytes * 2 || !/^[0-9a-f]+$/.test(value))
    throw new Error(`${field} must be exactly ${bytes} lowercase hex bytes`);
  return Uint8Array.from(value.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16));
}

export function parseInWorker(
  network: OnoNetwork,
  snapshot: ScanSnapshot,
  signal: AbortSignal,
): Promise<{ boards: Record<string, BoardEntry[]>; observations: number }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const worker = new Worker(new URL('./scanner.worker.ts', import.meta.url), { type: 'module' });
    const id = crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
    const finish = () => {
      signal.removeEventListener('abort', onAbort);
      worker.terminate();
    };
    const onAbort = () => {
      finish();
      reject(signal.reason ?? new DOMException('Scan cancelled', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = (
      event: MessageEvent<{
        id: number;
        ok: boolean;
        boards?: Record<string, BoardEntry[]>;
        observations?: number;
        error?: string;
      }>,
    ) => {
      if (event.data.id !== id) return;
      finish();
      if (!event.data.ok || !event.data.boards || event.data.observations === undefined) {
        reject(new Error(event.data.error ?? 'Protocol worker failed'));
      } else resolve({ boards: event.data.boards, observations: event.data.observations });
    };
    worker.onerror = (event) => {
      finish();
      reject(new Error(event.message || 'Protocol worker crashed'));
    };
    const blocks = cloneBlocksForWorker(snapshot);
    worker.postMessage(
      { id, network, blocks, headerProof: snapshot.headerProof },
      blocks.map(({ rawBlock }) => rawBlock.buffer),
    );
  });
}

export function boardForScope(state: ReadyScannerState, scope: OnoScope): BoardEntry[] {
  return state.boards[`${scope}:${state.snapshot.epochs[scope]}`] ?? [];
}

export function detectChainReorganization(previous: ScanSnapshot, next: ScanSnapshot): boolean {
  if (next.tip.height < previous.tip.height) return true;
  return next.blocks.some((block) =>
    previous.blocks.some((prior) => prior.height === block.height && prior.hash !== block.hash),
  );
}

async function loadPolicy<T>(
  kind: 'endpoints' | 'safety',
  reference: PolicyReference,
  validate: (payload: unknown) => T,
  signal: AbortSignal,
): Promise<T> {
  const minimum = await loadPolicySequence(kind);
  const verified = await fetchVerifiedPolicy<unknown>(
    reference.documentUrl,
    reference.signatureUrl,
    selectPolicyKeys(reference.keyIds),
    kind,
    minimum,
    signal,
  );
  const payload = validate(verified.document.payload);
  await acceptPolicySequence(kind, verified.document.sequence);
  return payload;
}

function validateEndpointPolicy(value: unknown): EndpointPolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Malformed endpoint policy payload');
  const payload = value as Partial<EndpointPolicy>;
  validateEndpoints(payload.sources ?? [], payload.contentStores ?? []);
  return { sources: payload.sources!, contentStores: payload.contentStores! };
}

function validateEndpoints(
  sources: RuntimeConfig['sources'],
  stores: RuntimeConfig['contentStores'],
): void {
  if (!Array.isArray(sources) || sources.length < 2 || sources.length > 8)
    throw new Error('Endpoint policy requires two to eight Bitcoin sources');
  if (!Array.isArray(stores) || stores.length > 8)
    throw new Error('Endpoint policy has too many content stores');
  const ids = [...sources, ...stores].map((item) => item?.id);
  if (
    ids.some((id) => typeof id !== 'string' || !/^[a-z0-9-]{1,32}$/.test(id)) ||
    new Set(ids).size !== ids.length
  )
    throw new Error('Endpoint policy IDs must be unique lowercase tokens');
  for (const source of sources) {
    if (!['esplora', 'core-rpc', 'ono-gateway'].includes(source.kind))
      throw new Error('Endpoint policy contains an unsupported source kind');
    validateServiceUrl(source.url);
  }
  for (const store of stores) validateServiceUrl(store.url);
}

function validateServiceUrl(value: string): void {
  const url = new URL(value, window.location.origin);
  if (url.protocol !== 'https:' && url.origin !== window.location.origin)
    throw new Error('Official endpoints require HTTPS or same origin');
  if (url.username || url.password || url.hash) throw new Error('Official endpoint URL is unsafe');
}

function validateSafetyPolicy(value: unknown): SafetyPolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Malformed safety policy payload');
  const entries = (value as Partial<SafetyPolicy>).entries;
  return { entries: validateSafetyEntries(entries ?? []) };
}

function validateSafetyEntries(entries: SafetyEntry[]): SafetyEntry[] {
  if (!Array.isArray(entries) || entries.length > 10_000)
    throw new Error('Safety policy entry count exceeds limit');
  const now = Math.floor(Date.now() / 1_000);
  return entries.filter((entry) => {
    if (!entry || typeof entry !== 'object') throw new Error('Malformed safety entry');
    const targets = [entry.onionKey, entry.manifestHash].filter(Boolean);
    if (targets.length !== 1 || !/^[0-9a-f]{64}$/.test(targets[0]!))
      throw new Error('Safety entry must identify exactly one lowercase 32-byte target');
    if (!['warning', 'critical'].includes(entry.severity))
      throw new Error('Invalid safety severity');
    if (
      !/^[a-z0-9_-]{1,32}$/.test(entry.reasonCode) ||
      typeof entry.note !== 'string' ||
      entry.note.length > 200
    )
      throw new Error('Invalid safety reason or note');
    if (!Number.isSafeInteger(entry.expiresAt) || entry.expiresAt < 0)
      throw new Error('Invalid safety entry expiry');
    return entry.expiresAt > now;
  });
}
