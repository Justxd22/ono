import { useEffect, useRef, useState } from 'react';
import {
  EsploraBitcoinSource,
  CoreJsonRpcSource,
  OnoGatewaySource,
  scanCurrentSlots,
  type OnoNetwork,
  type OnoScope,
  type ScanSnapshot,
  type HeaderCheckpoint,
} from '@ono/source-adapters';
import { loadCachedSnapshot, saveCachedSnapshot } from './db';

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
  headerCheckpoint?: {
    height: number;
    headerHex: string;
    epochBoundaryHeight: number;
    epochBoundaryHeaderHex: string;
  };
}

export type ScannerState =
  | {
      status: 'loading';
      phase: string;
      previous?: Extract<ScannerState, { status: 'ready' }>;
    }
  | {
      status: 'ready';
      snapshot: ScanSnapshot;
      boards: Record<string, BoardEntry[]>;
      observations: number;
      contentStores: Array<{ id: string; url: string }>;
      chainTransition?: 'reorg';
    }
  | { status: 'frozen'; error: string; previous?: Extract<ScannerState, { status: 'ready' }> };

export function useScanner(): ScannerState {
  const [state, setState] = useState<ScannerState>({
    status: 'loading',
    phase: 'Loading source configuration',
  });
  const lastReady = useRef<Extract<ScannerState, { status: 'ready' }> | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    const worker = new Worker(new URL('./scanner.worker.ts', import.meta.url), { type: 'module' });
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
        const cached = await loadCachedSnapshot(config.network);
        if (cached) {
          lastReady.current = {
            status: 'ready',
            snapshot: cached.snapshot,
            boards: cached.boards,
            observations: cached.observations,
            contentStores: config.contentStores ?? [],
          };
        }
        setState({
          status: 'loading',
          phase: 'Establishing Bitcoin source quorum',
          ...(lastReady.current ? { previous: lastReady.current } : {}),
        });
        const sources = config.sources.map(({ id, kind, url }) => {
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
        const snapshot = await scanCurrentSlots(
          config.network,
          sources,
          controller.signal,
          checkpoint,
        );
        setState({
          status: 'loading',
          phase: `Verifying ${snapshot.blocks.length} qualifying blocks`,
          ...(lastReady.current ? { previous: lastReady.current } : {}),
        });
        const parsed = await parseInWorker(worker, config.network, snapshot, controller.signal);
        const reorg = lastReady.current
          ? snapshot.tip.height < lastReady.current.snapshot.tip.height ||
            snapshot.blocks.some((block) =>
              lastReady.current?.snapshot.blocks.some(
                (previous) => previous.height === block.height && previous.hash !== block.hash,
              ),
            )
          : false;
        const ready: Extract<ScannerState, { status: 'ready' }> = {
          status: 'ready',
          snapshot,
          ...parsed,
          contentStores: config.contentStores ?? [],
          ...(reorg ? { chainTransition: 'reorg' as const } : {}),
        };
        lastReady.current = ready;
        setState(ready);
        await saveCachedSnapshot({
          network: config.network,
          verifiedAt: Date.now(),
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
      worker.terminate();
    };
  }, []);
  return state;
}

function strictHex(value: string, bytes: number, field: string): Uint8Array {
  if (value.length !== bytes * 2 || !/^[0-9a-f]+$/.test(value))
    throw new Error(`${field} must be exactly ${bytes} lowercase hex bytes`);
  return Uint8Array.from(value.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16));
}

function parseInWorker(
  worker: Worker,
  network: OnoNetwork,
  snapshot: ScanSnapshot,
  signal: AbortSignal,
): Promise<{ boards: Record<string, BoardEntry[]>; observations: number }> {
  return new Promise((resolve, reject) => {
    const id = crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
    const onAbort = () => reject(signal.reason);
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
      signal.removeEventListener('abort', onAbort);
      if (!event.data.ok || !event.data.boards || event.data.observations === undefined)
        reject(new Error(event.data.error ?? 'Protocol worker failed'));
      else resolve({ boards: event.data.boards, observations: event.data.observations });
    };
    const blocks = snapshot.blocks.map(({ height, rawBlock }) => ({ height, rawBlock }));
    worker.postMessage(
      { id, network, blocks, headerProof: snapshot.headerProof },
      blocks.map(({ rawBlock }) => rawBlock.buffer),
    );
  });
}

export function boardForScope(
  state: Extract<ScannerState, { status: 'ready' }>,
  scope: OnoScope,
): BoardEntry[] {
  return state.boards[`${scope}:${state.snapshot.epochs[scope]}`] ?? [];
}
