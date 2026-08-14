export type Hex32 = string & { readonly __hex32: unique symbol };
export * from './content';
export type Txid = Hex32;

export interface BitcoinSource {
  readonly id: string;
  readonly privacy: 'public' | 'local';
  capabilities(signal?: AbortSignal): Promise<{
    rawBlock: boolean;
    headers: boolean;
    broadcast: boolean;
  }>;
  tip(signal?: AbortSignal): Promise<{ height: number; hash: Hex32 }>;
  blockHash(height: number, signal?: AbortSignal): Promise<Hex32>;
  rawHeader(hash: Hex32, signal?: AbortSignal): Promise<Uint8Array>;
  rawBlock(hash: Hex32, signal?: AbortSignal): Promise<Uint8Array>;
  broadcast(rawTx: Uint8Array, signal?: AbortSignal): Promise<Txid>;
}

export type OnoNetwork = 'mainnet' | 'signet' | 'regtest';
export type OnoScope = 'hourly' | 'daily' | 'weekly' | 'monthly';

export interface VerifiedSlotBlock {
  height: number;
  hash: Hex32;
  rawBlock: Uint8Array;
  agreeingSourceIds: string[];
}

export interface ScanSnapshot {
  network: OnoNetwork;
  tip: { height: number; hash: Hex32 };
  epochs: Record<OnoScope, number>;
  requestedHeights: number[];
  blocks: VerifiedSlotBlock[];
  sourceFailures: Array<{ sourceId: string; message: string }>;
  headerProof?: HeaderChainProof;
}

export interface HeaderCheckpoint {
  height: number;
  header: Uint8Array;
  epochBoundaryHeight: number;
  epochBoundaryHeader: Uint8Array;
}

export interface HeaderChainProof extends HeaderCheckpoint {
  headers: Uint8Array;
}

export interface RawBlockCache {
  load(hash: Hex32): Promise<Uint8Array | undefined>;
  save(hash: Hex32, height: number, bytes: Uint8Array): Promise<void>;
}

export class SourceError extends Error {
  constructor(
    readonly sourceId: string,
    readonly kind: 'network' | 'timeout' | 'oversize' | 'malformed' | 'unsupported',
    message: string,
  ) {
    super(message);
    this.name = 'SourceError';
  }
}

const MAX_BLOCK_BYTES = 4_500_000;
const MAX_HEADER_BYTES = 80;
const REQUEST_TIMEOUT_MS = 15_000;

export class EsploraBitcoinSource implements BitcoinSource {
  readonly privacy = 'public' as const;
  readonly #baseUrl: string;

  constructor(
    readonly id: string,
    baseUrl: string,
  ) {
    const parsed = new URL(baseUrl);
    if (
      parsed.protocol !== 'https:' &&
      parsed.hostname !== '127.0.0.1' &&
      parsed.hostname !== 'localhost'
    ) {
      throw new SourceError(id, 'unsupported', 'Esplora requires HTTPS except on loopback');
    }
    this.#baseUrl = parsed.href.replace(/\/$/, '');
  }

  async capabilities(): Promise<{ rawBlock: true; headers: true; broadcast: true }> {
    return { rawBlock: true, headers: true, broadcast: true };
  }

  async tip(signal?: AbortSignal): Promise<{ height: number; hash: Hex32 }> {
    const [heightText, hashText] = await Promise.all([
      this.#text('/blocks/tip/height', 16, signal),
      this.#text('/blocks/tip/hash', 64, signal),
    ]);
    const height = Number(heightText);
    if (!Number.isSafeInteger(height) || height < 0) {
      throw new SourceError(this.id, 'malformed', 'Invalid tip height');
    }
    return { height, hash: parseHash(hashText, this.id) };
  }

  async blockHash(height: number, signal?: AbortSignal): Promise<Hex32> {
    if (!Number.isSafeInteger(height) || height < 0) {
      throw new SourceError(this.id, 'malformed', 'Invalid requested block height');
    }
    return parseHash(await this.#text(`/block-height/${height}`, 64, signal), this.id);
  }

  async rawHeader(hash: Hex32, signal?: AbortSignal): Promise<Uint8Array> {
    const text = await this.#text(`/block/${hash}/header`, 160, signal);
    const bytes = parseHex(text, this.id);
    if (bytes.length !== MAX_HEADER_BYTES) {
      throw new SourceError(this.id, 'malformed', 'A Bitcoin header must be 80 bytes');
    }
    return bytes;
  }

  rawBlock(hash: Hex32, signal?: AbortSignal): Promise<Uint8Array> {
    return this.#bytes(`/block/${hash}/raw`, MAX_BLOCK_BYTES, signal);
  }

  async broadcast(rawTx: Uint8Array, signal?: AbortSignal): Promise<Txid> {
    if (rawTx.length === 0 || rawTx.length > 400_000) {
      throw new SourceError(this.id, 'oversize', 'Invalid raw transaction size');
    }
    const response = await this.#fetch('/tx', {
      method: 'POST',
      body: bytesToHex(rawTx),
      signal: signal ?? null,
    });
    if (!response.ok) throw await this.#responseError(response);
    return parseHash((await boundedBody(response, 64, this.id, true)).trim(), this.id);
  }

  async #text(path: string, maxBytes: number, signal?: AbortSignal): Promise<string> {
    const response = await this.#fetch(path, { signal: signal ?? null });
    if (!response.ok) throw await this.#responseError(response);
    return (await boundedBody(response, maxBytes, this.id, true)).trim();
  }

  async #bytes(path: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
    const response = await this.#fetch(path, { signal: signal ?? null });
    if (!response.ok) throw await this.#responseError(response);
    return boundedBody(response, maxBytes, this.id, false);
  }

  async #fetch(path: string, init: RequestInit): Promise<Response> {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    try {
      return await fetch(`${this.#baseUrl}${path}`, {
        ...init,
        signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        ...(init.method === 'POST' ? { headers: { 'content-type': 'text/plain' } } : {}),
      });
    } catch (error) {
      const kind = signal.aborted ? 'timeout' : 'network';
      throw new SourceError(
        this.id,
        kind,
        error instanceof Error ? error.message : 'Source request failed',
      );
    }
  }

  async #responseError(response: Response): Promise<SourceError> {
    const detail = await boundedBody(response, 1_024, this.id, true).catch(() => '');
    return new SourceError(
      this.id,
      'network',
      `HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
    );
  }
}

export class CoreJsonRpcSource implements BitcoinSource {
  readonly privacy = 'public' as const;
  readonly #url: string;
  #requestId = 0;

  constructor(
    readonly id: string,
    url: string,
  ) {
    const parsed = new URL(url);
    if (
      parsed.protocol !== 'https:' &&
      parsed.hostname !== '127.0.0.1' &&
      parsed.hostname !== 'localhost'
    ) {
      throw new SourceError(
        id,
        'unsupported',
        'Bitcoin JSON-RPC requires HTTPS except on loopback',
      );
    }
    this.#url = parsed.href;
  }

  async capabilities(): Promise<{ rawBlock: true; headers: true; broadcast: true }> {
    return { rawBlock: true, headers: true, broadcast: true };
  }

  async tip(signal?: AbortSignal): Promise<{ height: number; hash: Hex32 }> {
    const height = await this.#rpc<number>('getblockcount', [], 128, signal);
    if (!Number.isSafeInteger(height) || height < 0)
      throw new SourceError(this.id, 'malformed', 'Invalid RPC tip height');
    return { height, hash: await this.blockHash(height, signal) };
  }

  async blockHash(height: number, signal?: AbortSignal): Promise<Hex32> {
    if (!Number.isSafeInteger(height) || height < 0)
      throw new SourceError(this.id, 'malformed', 'Invalid requested block height');
    return parseHash(await this.#rpc<string>('getblockhash', [height], 256, signal), this.id);
  }

  async rawHeader(hash: Hex32, signal?: AbortSignal): Promise<Uint8Array> {
    const bytes = parseHex(
      await this.#rpc<string>('getblockheader', [hash, false], 512, signal),
      this.id,
    );
    if (bytes.length !== MAX_HEADER_BYTES)
      throw new SourceError(this.id, 'malformed', 'A Bitcoin header must be 80 bytes');
    return bytes;
  }

  async rawBlock(hash: Hex32, signal?: AbortSignal): Promise<Uint8Array> {
    return parseHex(
      await this.#rpc<string>('getblock', [hash, 0], MAX_BLOCK_BYTES * 2 + 1_024, signal),
      this.id,
    );
  }

  async broadcast(rawTx: Uint8Array, signal?: AbortSignal): Promise<Txid> {
    if (rawTx.length === 0 || rawTx.length > 400_000)
      throw new SourceError(this.id, 'oversize', 'Invalid raw transaction size');
    return parseHash(
      await this.#rpc<string>('sendrawtransaction', [bytesToHex(rawTx)], 1_024, signal),
      this.id,
    );
  }

  async #rpc<T>(
    method: string,
    params: unknown[],
    maxBytes: number,
    requestedSignal?: AbortSignal,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = requestedSignal ? AbortSignal.any([requestedSignal, timeout]) : timeout;
    const id = `ono-${++this.#requestId}`;
    let response: Response;
    try {
      response = await fetch(this.#url, {
        method: 'POST',
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        headers: { 'content-type': 'application/json' },
        signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
      });
    } catch (error) {
      throw new SourceError(this.id, signal.aborted ? 'timeout' : 'network', errorMessage(error));
    }
    if (!response.ok)
      throw new SourceError(this.id, 'network', `RPC returned HTTP ${response.status}`);
    let payload: { id?: unknown; result?: unknown; error?: unknown };
    try {
      payload = JSON.parse(await boundedBody(response, maxBytes, this.id, true)) as typeof payload;
    } catch (error) {
      if (error instanceof SourceError) throw error;
      throw new SourceError(this.id, 'malformed', `Invalid RPC JSON: ${errorMessage(error)}`);
    }
    if (payload.id !== id || payload.error != null || !('result' in payload)) {
      throw new SourceError(this.id, 'malformed', 'Mismatched or failed Bitcoin RPC response');
    }
    return payload.result as T;
  }
}

/** Adapter for the stateless ONO raw-chain gateway. The gateway supplies no index. */
export class OnoGatewaySource implements BitcoinSource {
  readonly privacy = 'public' as const;
  readonly #baseUrl: string;

  constructor(
    readonly id: string,
    baseUrl: string,
    network: OnoNetwork,
  ) {
    const fallbackBase = typeof location === 'undefined' ? 'http://127.0.0.1/' : location.href;
    const parsed = new URL(baseUrl, fallbackBase);
    if (
      parsed.protocol !== 'https:' &&
      parsed.hostname !== '127.0.0.1' &&
      parsed.hostname !== 'localhost'
    ) {
      throw new SourceError(id, 'unsupported', 'ONO gateway requires HTTPS except on loopback');
    }
    this.#baseUrl = `${parsed.href.replace(/\/$/, '')}/${network}`;
  }

  async capabilities(): Promise<{ rawBlock: true; headers: true; broadcast: true }> {
    return { rawBlock: true, headers: true, broadcast: true };
  }

  async tip(signal?: AbortSignal): Promise<{ height: number; hash: Hex32 }> {
    const response = await this.#fetch('/tip', { signal: signal ?? null });
    const body = JSON.parse(await boundedBody(response, 256, this.id, true)) as {
      height?: unknown;
      hash?: unknown;
    };
    if (!Number.isSafeInteger(body.height) || Number(body.height) < 0) {
      throw new SourceError(this.id, 'malformed', 'Invalid gateway tip height');
    }
    return { height: Number(body.height), hash: parseHash(String(body.hash), this.id) };
  }

  async blockHash(height: number, signal?: AbortSignal): Promise<Hex32> {
    if (!Number.isSafeInteger(height) || height < 0)
      throw new SourceError(this.id, 'malformed', 'Invalid requested block height');
    return parseHash(await this.#text(`/block-height/${height}`, 64, signal), this.id);
  }

  async rawHeader(hash: Hex32, signal?: AbortSignal): Promise<Uint8Array> {
    const bytes = await this.#bytes(`/header/${hash}`, MAX_HEADER_BYTES, signal);
    if (bytes.length !== MAX_HEADER_BYTES)
      throw new SourceError(this.id, 'malformed', 'A Bitcoin header must be 80 bytes');
    return bytes;
  }

  rawBlock(hash: Hex32, signal?: AbortSignal): Promise<Uint8Array> {
    return this.#bytes(`/block/${hash}`, MAX_BLOCK_BYTES, signal);
  }

  async broadcast(rawTx: Uint8Array, signal?: AbortSignal): Promise<Txid> {
    if (rawTx.length === 0 || rawTx.length > 400_000)
      throw new SourceError(this.id, 'oversize', 'Invalid raw transaction size');
    const body = new ArrayBuffer(rawTx.length);
    new Uint8Array(body).set(rawTx);
    const response = await this.#fetch('/tx', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/octet-stream' },
      signal: signal ?? null,
    });
    return parseHash((await boundedBody(response, 64, this.id, true)).trim(), this.id);
  }

  async #text(path: string, maxBytes: number, signal?: AbortSignal): Promise<string> {
    const response = await this.#fetch(path, { signal: signal ?? null });
    return (await boundedBody(response, maxBytes, this.id, true)).trim();
  }

  async #bytes(path: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
    const response = await this.#fetch(path, { signal: signal ?? null });
    return boundedBody(response, maxBytes, this.id, false);
  }

  async #fetch(path: string, init: RequestInit): Promise<Response> {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await fetch(`${this.#baseUrl}${path}`, {
        ...init,
        signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
      });
    } catch (error) {
      throw new SourceError(this.id, signal.aborted ? 'timeout' : 'network', errorMessage(error));
    }
    if (!response.ok)
      throw new SourceError(this.id, 'network', `Gateway returned HTTP ${response.status}`);
    return response;
  }
}

export function agreeingHash(results: ReadonlyArray<{ sourceId: string; hash: Hex32 }>): Hex32 {
  const counts = new Map<Hex32, number>();
  for (const { hash } of results) counts.set(hash, (counts.get(hash) ?? 0) + 1);
  const agreed = [...counts].find(([, count]) => count >= 2)?.[0];
  if (!agreed) throw new SourceError('quorum', 'malformed', 'No 2-of-3 block-hash quorum');
  return agreed;
}

const ACTIVATION_HEIGHTS: Readonly<Record<OnoNetwork, number>> = {
  mainnet: 980_640,
  signet: 324_000,
  regtest: 0,
};
const PERIODS: Readonly<Record<OnoScope, number>> = {
  hourly: 6,
  daily: 144,
  weekly: 1_008,
  monthly: 4_320,
};
const SCOPES: readonly OnoScope[] = ['hourly', 'daily', 'weekly', 'monthly'];

/**
 * Fetches the complete current ONO slot set without trusting an advertisement index.
 * Every accepted height has a 2-of-N hash quorum and its raw header is hashed locally.
 */
export async function scanCurrentSlots(
  network: OnoNetwork,
  sources: readonly BitcoinSource[],
  signal?: AbortSignal,
  checkpoint?: HeaderCheckpoint,
  cache?: RawBlockCache,
): Promise<ScanSnapshot> {
  if (sources.length < 2) {
    throw new SourceError('quorum', 'unsupported', 'At least two independent sources are required');
  }
  const sourceFailures: Array<{ sourceId: string; message: string }> = [];
  const tips = await settledFromSources(sources, (source) => source.tip(signal), sourceFailures);
  if (tips.length < 2)
    throw new SourceError('quorum', 'network', 'Fewer than two tip sources responded');

  // Providers often differ by one fresh block. Quorum the lowest reported height rather
  // than treating ordinary propagation latency as an outage.
  const commonHeight = Math.min(...tips.map(({ value }) => value.height));
  const tipQuorum = await hashQuorumAtHeight(sources, commonHeight, signal, sourceFailures);
  const activation = ACTIVATION_HEIGHTS[network];
  const headerProof =
    commonHeight >= activation
      ? await fetchHeaderProof(
          sources,
          commonHeight,
          activation,
          checkpoint,
          signal,
          sourceFailures,
        )
      : undefined;

  const epochs = Object.fromEntries(
    SCOPES.map((scope) => [
      scope,
      commonHeight < activation
        ? activation
        : activation + Math.floor((commonHeight - activation) / PERIODS[scope]) * PERIODS[scope],
    ]),
  ) as Record<OnoScope, number>;
  const requestedHeights = [
    ...new Set(
      SCOPES.flatMap((scope) => [epochs[scope] + 1, epochs[scope] + 2]).filter(
        (height) => height <= commonHeight,
      ),
    ),
  ].sort((left, right) => left - right);

  const blocks: VerifiedSlotBlock[] = [];
  for (const height of requestedHeights) {
    if (signal?.aborted) throw signal.reason;
    const quorum = await hashQuorumAtHeight(sources, height, signal, sourceFailures);
    let verified = await loadVerifiedCachedBlock(cache, quorum.hash);
    if (!verified) {
      for (const source of quorum.sources) {
        try {
          const candidate = await source.rawBlock(quorum.hash, signal);
          if (!(await rawBlockMatchesHash(candidate, quorum.hash))) {
            throw new SourceError(
              source.id,
              'malformed',
              'Raw block header does not match quorum hash',
            );
          }
          verified = candidate;
          await saveCachedBlock(cache, quorum.hash, height, candidate);
          break;
        } catch (error) {
          recordFailure(sourceFailures, source.id, error);
        }
      }
    }
    if (!verified) {
      throw new SourceError('quorum', 'malformed', `No agreeing source supplied block ${height}`);
    }
    blocks.push({
      height,
      hash: quorum.hash,
      rawBlock: verified,
      agreeingSourceIds: quorum.sources.map(({ id }) => id),
    });
  }
  return {
    network,
    tip: { height: commonHeight, hash: tipQuorum.hash },
    epochs,
    requestedHeights,
    blocks,
    sourceFailures,
    ...(headerProof ? { headerProof } : {}),
  };
}

/**
 * Fetches one explicitly requested, completed epoch for a single scope. Historical scans
 * use the same source quorum, block-hash checks, and canonical header proof as live scans.
 */
export async function scanEpochSlots(
  network: OnoNetwork,
  sources: readonly BitcoinSource[],
  scope: OnoScope,
  epochStart: number,
  signal?: AbortSignal,
  checkpoint?: HeaderCheckpoint,
  cache?: RawBlockCache,
): Promise<ScanSnapshot> {
  if (sources.length < 2)
    throw new SourceError('quorum', 'unsupported', 'At least two independent sources are required');
  const activation = ACTIVATION_HEIGHTS[network];
  const period = PERIODS[scope];
  if (
    !Number.isSafeInteger(epochStart) ||
    epochStart < activation ||
    (epochStart - activation) % period !== 0
  ) {
    throw new SourceError('history', 'malformed', 'Requested height is not an aligned epoch');
  }

  const sourceFailures: Array<{ sourceId: string; message: string }> = [];
  const tips = await settledFromSources(sources, (source) => source.tip(signal), sourceFailures);
  if (tips.length < 2)
    throw new SourceError('quorum', 'network', 'Fewer than two tip sources responded');
  const commonHeight = Math.min(...tips.map(({ value }) => value.height));
  const tipQuorum = await hashQuorumAtHeight(sources, commonHeight, signal, sourceFailures);
  const currentEpoch =
    commonHeight < activation
      ? activation
      : activation + Math.floor((commonHeight - activation) / period) * period;
  if (epochStart >= currentEpoch)
    throw new SourceError('history', 'malformed', 'Historical scan requires a completed epoch');

  const requestedHeights = [epochStart + 1, epochStart + 2];
  const blocks: VerifiedSlotBlock[] = [];
  for (const height of requestedHeights) {
    if (signal?.aborted) throw signal.reason;
    const quorum = await hashQuorumAtHeight(sources, height, signal, sourceFailures);
    let verified = await loadVerifiedCachedBlock(cache, quorum.hash);
    if (!verified) {
      for (const source of quorum.sources) {
        try {
          const candidate = await source.rawBlock(quorum.hash, signal);
          if (!(await rawBlockMatchesHash(candidate, quorum.hash)))
            throw new SourceError(
              source.id,
              'malformed',
              'Raw block header does not match quorum hash',
            );
          verified = candidate;
          await saveCachedBlock(cache, quorum.hash, height, candidate);
          break;
        } catch (error) {
          recordFailure(sourceFailures, source.id, error);
        }
      }
    }
    if (!verified)
      throw new SourceError('quorum', 'malformed', `No agreeing source supplied block ${height}`);
    blocks.push({
      height,
      hash: quorum.hash,
      rawBlock: verified,
      agreeingSourceIds: quorum.sources.map(({ id }) => id),
    });
  }

  const epochs = Object.fromEntries(
    SCOPES.map((item) => [
      item,
      item === scope
        ? epochStart
        : activation + Math.floor((commonHeight - activation) / PERIODS[item]) * PERIODS[item],
    ]),
  ) as Record<OnoScope, number>;
  const headerProof = await fetchHeaderProof(
    sources,
    commonHeight,
    activation,
    checkpoint,
    signal,
    sourceFailures,
  );
  return {
    network,
    tip: { height: commonHeight, hash: tipQuorum.hash },
    epochs,
    requestedHeights,
    blocks,
    sourceFailures,
    headerProof,
  };
}

async function fetchHeaderProof(
  sources: readonly BitcoinSource[],
  tipHeight: number,
  activation: number,
  checkpoint: HeaderCheckpoint | undefined,
  signal: AbortSignal | undefined,
  failures: Array<{ sourceId: string; message: string }>,
): Promise<HeaderChainProof> {
  if (!checkpoint || checkpoint.height !== activation) {
    throw new SourceError(
      'checkpoint',
      'unsupported',
      'An exact activation-height checkpoint is required after protocol activation',
    );
  }
  if (checkpoint.header.length !== 80 || checkpoint.epochBoundaryHeader.length !== 80) {
    throw new SourceError('checkpoint', 'malformed', 'Checkpoint headers must be 80 bytes');
  }
  const checkpointHash = await rawHeaderHash(checkpoint.header);
  const quorum = await hashQuorumAtHeight(sources, checkpoint.height, signal, failures);
  if (quorum.hash !== checkpointHash) {
    throw new SourceError('checkpoint', 'malformed', 'Activation checkpoint does not match quorum');
  }
  const count = tipHeight - checkpoint.height;
  const headers = new Uint8Array(count * 80);
  for (let height = checkpoint.height + 1; height <= tipHeight; height += 1) {
    if (signal?.aborted) throw signal.reason;
    const current = await hashQuorumAtHeight(sources, height, signal, failures);
    let verified: Uint8Array | undefined;
    for (const source of current.sources) {
      try {
        const candidate = await source.rawHeader(current.hash, signal);
        if ((await rawHeaderHash(candidate)) !== current.hash)
          throw new SourceError(source.id, 'malformed', 'Raw header does not match quorum hash');
        verified = candidate;
        break;
      } catch (error) {
        recordFailure(failures, source.id, error);
      }
    }
    if (!verified)
      throw new SourceError('quorum', 'malformed', `No agreeing source supplied header ${height}`);
    headers.set(verified, (height - checkpoint.height - 1) * 80);
  }
  return { ...checkpoint, headers };
}

async function hashQuorumAtHeight(
  sources: readonly BitcoinSource[],
  height: number,
  signal: AbortSignal | undefined,
  failures: Array<{ sourceId: string; message: string }>,
): Promise<{ hash: Hex32; sources: BitcoinSource[] }> {
  const results = await settledFromSources(
    sources,
    (source) => source.blockHash(height, signal),
    failures,
  );
  const hash = agreeingHash(
    results.map(({ source, value }) => ({ sourceId: source.id, hash: value })),
  );
  return {
    hash,
    sources: results.filter(({ value }) => value === hash).map(({ source }) => source),
  };
}

async function settledFromSources<T>(
  sources: readonly BitcoinSource[],
  operation: (source: BitcoinSource) => Promise<T>,
  failures: Array<{ sourceId: string; message: string }>,
): Promise<Array<{ source: BitcoinSource; value: T }>> {
  const settled = await Promise.allSettled(
    sources.map(async (source) => ({ source, value: await operation(source) })),
  );
  const successes: Array<{ source: BitcoinSource; value: T }> = [];
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') successes.push(result.value);
    else recordFailure(failures, sources[index]?.id ?? 'unknown', result.reason);
  });
  return successes;
}

function recordFailure(
  failures: Array<{ sourceId: string; message: string }>,
  sourceId: string,
  error: unknown,
): void {
  if (failures.length < 100) failures.push({ sourceId, message: errorMessage(error) });
}

async function rawBlockMatchesHash(rawBlock: Uint8Array, expected: Hex32): Promise<boolean> {
  if (rawBlock.length < 81) return false;
  const first = await crypto.subtle.digest('SHA-256', rawBlock.slice(0, 80));
  const second = new Uint8Array(await crypto.subtle.digest('SHA-256', first));
  const displayed = bytesToHex(second.reverse());
  return displayed === expected;
}

async function loadVerifiedCachedBlock(
  cache: RawBlockCache | undefined,
  hash: Hex32,
): Promise<Uint8Array | undefined> {
  if (!cache) return undefined;
  try {
    const bytes = await cache.load(hash);
    return bytes && (await rawBlockMatchesHash(bytes, hash)) ? bytes : undefined;
  } catch {
    return undefined;
  }
}

async function saveCachedBlock(
  cache: RawBlockCache | undefined,
  hash: Hex32,
  height: number,
  bytes: Uint8Array,
): Promise<void> {
  if (!cache) return;
  try {
    await cache.save(hash, height, bytes);
  } catch {
    // Persistence is an availability optimization and never changes verification outcome.
  }
}

async function rawHeaderHash(rawHeader: Uint8Array): Promise<Hex32> {
  if (rawHeader.length !== 80)
    throw new SourceError('header', 'malformed', 'A Bitcoin header must be 80 bytes');
  const first = await crypto.subtle.digest('SHA-256', Uint8Array.from(rawHeader).buffer);
  const second = new Uint8Array(await crypto.subtle.digest('SHA-256', first));
  return bytesToHex(second.reverse()) as Hex32;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseHash(value: string, sourceId: string): Hex32 {
  if (!/^[0-9a-f]{64}$/.test(value))
    throw new SourceError(sourceId, 'malformed', 'Invalid 32-byte hash');
  return value as Hex32;
}

function parseHex(value: string, sourceId: string): Uint8Array {
  if (value.length % 2 !== 0 || !/^[0-9a-f]*$/.test(value))
    throw new SourceError(sourceId, 'malformed', 'Invalid lowercase hex');
  return Uint8Array.from(value.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16));
}

function bytesToHex(value: Uint8Array): string {
  return [...value].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function boundedBody(
  response: Response,
  maxBytes: number,
  sourceId: string,
  text: true,
): Promise<string>;
async function boundedBody(
  response: Response,
  maxBytes: number,
  sourceId: string,
  text: false,
): Promise<Uint8Array>;
async function boundedBody(
  response: Response,
  maxBytes: number,
  sourceId: string,
  text: boolean,
): Promise<string | Uint8Array> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes)
    throw new SourceError(sourceId, 'oversize', 'Response exceeds byte limit');
  const reader = response.body?.getReader();
  if (!reader) throw new SourceError(sourceId, 'malformed', 'Response has no body');
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new SourceError(sourceId, 'oversize', 'Response exceeds byte limit');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return text ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : bytes;
}
