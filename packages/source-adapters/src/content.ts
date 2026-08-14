export interface ManifestValue {
  title: string;
  summary: string;
  description: string;
  category: number;
  tags: string[];
  languages: string[];
  icon: number[] | Uint8Array | null;
  banner: number[] | Uint8Array | null;
}

export type ManifestVerifier = (expectedHash: Uint8Array, bytes: Uint8Array) => ManifestValue;

export interface ContentStore {
  readonly id: string;
  readonly privacy: 'clearnet' | 'onion';
  manifest(hashHex: string, signal?: AbortSignal): Promise<Uint8Array>;
}

export class HttpHashContentStore implements ContentStore {
  readonly #baseUrl: string;

  constructor(
    readonly id: string,
    readonly privacy: 'clearnet' | 'onion',
    baseUrl: string,
  ) {
    const url = new URL(baseUrl);
    if (privacy === 'onion') {
      if (url.protocol !== 'http:' || !url.hostname.endsWith('.onion'))
        throw new Error('Onion content stores require an exact HTTP onion origin');
    } else if (
      url.protocol !== 'https:' &&
      url.hostname !== 'localhost' &&
      url.hostname !== '127.0.0.1'
    ) {
      throw new Error('Clearnet content stores require HTTPS except on loopback');
    }
    this.#baseUrl = url.href.replace(/\/$/, '');
  }

  async manifest(hashHex: string, requestedSignal?: AbortSignal): Promise<Uint8Array> {
    if (!/^[0-9a-f]{64}$/.test(hashHex)) throw new Error('Invalid lowercase manifest hash');
    const timeout = AbortSignal.timeout(15_000);
    const signal = requestedSignal ? AbortSignal.any([requestedSignal, timeout]) : timeout;
    const response = await fetch(`${this.#baseUrl}/${hashHex}`, {
      signal,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { accept: 'application/cbor' },
    });
    if (!response.ok) throw new Error(`${this.id} returned HTTP ${response.status}`);
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > 256 * 1024)
      throw new Error('Manifest exceeds 256 KiB');
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > 256 * 1024) throw new Error('Manifest exceeds 256 KiB');
    return bytes;
  }
}

export async function fetchVerifiedManifest(
  hashHex: string,
  stores: readonly ContentStore[],
  verify: ManifestVerifier,
  signal?: AbortSignal,
): Promise<{ manifest: ManifestValue; bytes: Uint8Array; storeId: string }> {
  const expected = hexBytes(hashHex);
  const failures: string[] = [];
  for (const store of stores) {
    try {
      const bytes = await store.manifest(hashHex, signal);
      return { manifest: verify(expected, bytes), bytes, storeId: store.id };
    } catch (error) {
      failures.push(`${store.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`No store supplied the committed manifest (${failures.join('; ')})`);
}

function hexBytes(value: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(value)) throw new Error('Invalid lowercase manifest hash');
  return Uint8Array.from(value.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16));
}
