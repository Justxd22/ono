import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OnoGatewaySource,
  SourceError,
  agreeingHash,
  scanCurrentSlots,
  scanEpochSlots,
  type BitcoinSource,
  type Hex32,
  type Txid,
} from './index';

afterEach(() => vi.unstubAllGlobals());

const hash = (value: string) => value as Hex32;

describe('agreeingHash', () => {
  it('requires two agreeing sources', () => {
    expect(
      agreeingHash([
        { sourceId: 'a', hash: hash('01') },
        { sourceId: 'b', hash: hash('01') },
        { sourceId: 'c', hash: hash('02') },
      ]),
    ).toBe('01');
  });
  it('fails closed without quorum', () => {
    expect(() =>
      agreeingHash([
        { sourceId: 'a', hash: hash('01') },
        { sourceId: 'b', hash: hash('02') },
      ]),
    ).toThrow(/quorum/i);
  });
});

async function displayedHeaderHash(rawBlock: Uint8Array): Promise<Hex32> {
  const first = await crypto.subtle.digest('SHA-256', rawBlock.slice(0, 80));
  const second = new Uint8Array(await crypto.subtle.digest('SHA-256', first));
  return [...second.reverse()].map((byte) => byte.toString(16).padStart(2, '0')).join('') as Hex32;
}

class MockSource implements BitcoinSource {
  readonly privacy = 'public' as const;
  constructor(
    readonly id: string,
    readonly height: number,
    readonly blockHashValue: Hex32,
    readonly block: Uint8Array,
  ) {}
  async capabilities() {
    return { rawBlock: true, headers: true, broadcast: false };
  }
  async tip() {
    return { height: this.height, hash: this.blockHashValue };
  }
  async blockHash() {
    return this.blockHashValue;
  }
  async rawHeader() {
    return this.block.slice(0, 80);
  }
  async rawBlock() {
    return this.block;
  }
  async broadcast(): Promise<Txid> {
    throw new SourceError(this.id, 'unsupported', 'broadcast');
  }
}

describe('scanCurrentSlots', () => {
  it('deduplicates overlapping scope slots and verifies raw block hashes', async () => {
    const block = new Uint8Array(81);
    block[0] = 1;
    const blockHash = await displayedHeaderHash(block);
    const sources = [
      new MockSource('one', 980_643, blockHash, block),
      new MockSource('two', 980_644, blockHash, block),
      new MockSource('faulty', 980_645, hash('f'.repeat(64)), block),
    ];
    const snapshot = await scanCurrentSlots('mainnet', sources, undefined, {
      height: 980_640,
      header: block.slice(0, 80),
      epochBoundaryHeight: 979_776,
      epochBoundaryHeader: block.slice(0, 80),
    });
    expect(snapshot.tip.height).toBe(980_643);
    expect(snapshot.requestedHeights).toEqual([980_641, 980_642]);
    expect(snapshot.blocks).toHaveLength(2);
    expect(snapshot.blocks[0]?.agreeingSourceIds).toEqual(['one', 'two']);
    expect(snapshot.headerProof?.headers).toHaveLength(3 * 80);
  });

  it('fails closed when no two sources agree', async () => {
    const block = new Uint8Array(81);
    const sources = [
      new MockSource('one', 980_643, hash('1'.repeat(64)), block),
      new MockSource('two', 980_643, hash('2'.repeat(64)), block),
      new MockSource('three', 980_643, hash('3'.repeat(64)), block),
    ];
    await expect(scanCurrentSlots('mainnet', sources)).rejects.toThrow(/quorum/i);
  });

  it('rechecks a cached block hash and avoids redundant raw-block downloads', async () => {
    const block = new Uint8Array(81);
    block[0] = 2;
    const blockHash = await displayedHeaderHash(block);
    const sources = [
      new MockSource('one', 980_642, blockHash, block),
      new MockSource('two', 980_642, blockHash, block),
    ];
    const rawBlockSpies = sources.map((source) => vi.spyOn(source, 'rawBlock'));
    const snapshot = await scanCurrentSlots(
      'mainnet',
      sources,
      undefined,
      {
        height: 980_640,
        header: block.slice(0, 80),
        epochBoundaryHeight: 979_776,
        epochBoundaryHeader: block.slice(0, 80),
      },
      { load: async () => block, save: vi.fn() },
    );
    expect(snapshot.blocks).toHaveLength(2);
    expect(rawBlockSpies.every((spy) => spy.mock.calls.length === 0)).toBe(true);
  });

  it('ignores corrupt cached bytes and saves a verified provider fallback', async () => {
    const block = new Uint8Array(81);
    block[0] = 3;
    const blockHash = await displayedHeaderHash(block);
    const sources = [
      new MockSource('one', 980_642, blockHash, block),
      new MockSource('two', 980_642, blockHash, block),
    ];
    const save = vi.fn();
    const snapshot = await scanCurrentSlots(
      'mainnet',
      sources,
      undefined,
      {
        height: 980_640,
        header: block.slice(0, 80),
        epochBoundaryHeight: 979_776,
        epochBoundaryHeader: block.slice(0, 80),
      },
      { load: async () => new Uint8Array([9, 9, 9]), save },
    );
    expect(snapshot.blocks).toHaveLength(2);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('records a malformed agreeing source and succeeds from the next provider', async () => {
    const block = new Uint8Array(81);
    block[0] = 4;
    const blockHash = await displayedHeaderHash(block);
    const sources = [
      new MockSource('malformed', 980_642, blockHash, new Uint8Array(81)),
      new MockSource('one', 980_642, blockHash, block),
      new MockSource('two', 980_642, blockHash, block),
    ];
    const snapshot = await scanCurrentSlots('mainnet', sources, undefined, {
      height: 980_640,
      header: block.slice(0, 80),
      epochBoundaryHeight: 979_776,
      epochBoundaryHeader: block.slice(0, 80),
    });
    expect(snapshot.blocks).toHaveLength(2);
    expect(snapshot.sourceFailures.some((failure) => failure.sourceId === 'malformed')).toBe(true);
  });

  it('fails closed when the activation checkpoint does not match quorum', async () => {
    const block = new Uint8Array(81);
    block[0] = 5;
    const blockHash = await displayedHeaderHash(block);
    const sources = [
      new MockSource('one', 980_642, blockHash, block),
      new MockSource('two', 980_642, blockHash, block),
    ];
    await expect(
      scanCurrentSlots('mainnet', sources, undefined, {
        height: 980_640,
        header: new Uint8Array(80),
        epochBoundaryHeight: 979_776,
        epochBoundaryHeader: new Uint8Array(80),
      }),
    ).rejects.toThrow(/checkpoint.*quorum/i);
  });
});

describe('scanEpochSlots', () => {
  it('fetches only the two slots of an aligned completed epoch', async () => {
    const block = new Uint8Array(81);
    block[0] = 1;
    const blockHash = await displayedHeaderHash(block);
    const sources = [
      new MockSource('one', 980_649, blockHash, block),
      new MockSource('two', 980_649, blockHash, block),
    ];
    const snapshot = await scanEpochSlots('mainnet', sources, 'hourly', 980_640, undefined, {
      height: 980_640,
      header: block.slice(0, 80),
      epochBoundaryHeight: 979_776,
      epochBoundaryHeader: block.slice(0, 80),
    });
    expect(snapshot.requestedHeights).toEqual([980_641, 980_642]);
    expect(snapshot.epochs.hourly).toBe(980_640);
    expect(snapshot.blocks.every((item) => item.agreeingSourceIds.length === 2)).toBe(true);
  });

  it('rejects current and misaligned epochs', async () => {
    const block = new Uint8Array(81);
    const blockHash = await displayedHeaderHash(block);
    const sources = [
      new MockSource('one', 980_649, blockHash, block),
      new MockSource('two', 980_649, blockHash, block),
    ];
    await expect(scanEpochSlots('mainnet', sources, 'hourly', 980_641)).rejects.toThrow(/aligned/);
    await expect(scanEpochSlots('mainnet', sources, 'hourly', 980_646)).rejects.toThrow(
      /completed/,
    );
  });
});

describe('OnoGatewaySource', () => {
  it('consumes binary headers and blocks from the stateless gateway', async () => {
    const blockHash = '1'.repeat(64);
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/tip'))
        return new Response(JSON.stringify({ height: 42, hash: blockHash }));
      if (url.endsWith('/block-height/42')) return new Response(blockHash);
      if (url.includes('/header/')) return new Response(new Uint8Array(80));
      if (url.includes('/block/')) return new Response(new Uint8Array(81));
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const source = new OnoGatewaySource(
      'official',
      'http://127.0.0.1:8082/ono/v1/bitcoin',
      'signet',
    );
    await expect(source.tip()).resolves.toEqual({ height: 42, hash: blockHash });
    await expect(source.blockHash(42)).resolves.toBe(blockHash);
    await expect(source.rawHeader(hash(blockHash))).resolves.toHaveLength(80);
    await expect(source.rawBlock(hash(blockHash))).resolves.toHaveLength(81);
  });

  it('rejects a non-TLS remote gateway', () => {
    expect(
      () => new OnoGatewaySource('bad', 'http://example.com/ono/v1/bitcoin', 'mainnet'),
    ).toThrow(/HTTPS/);
  });
});
