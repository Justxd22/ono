import { describe, expect, it } from 'vitest';
import { fetchVerifiedManifest, type ContentStore } from './content';

class Store implements ContentStore {
  readonly privacy = 'clearnet' as const;
  constructor(
    readonly id: string,
    readonly value: Uint8Array | Error,
  ) {}
  async manifest() {
    if (this.value instanceof Error) throw this.value;
    return this.value;
  }
}

describe('fetchVerifiedManifest', () => {
  it('tries stores in order and returns only verifier-approved bytes', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const result = await fetchVerifiedManifest(
      '00'.repeat(32),
      [new Store('bad', new Error('offline')), new Store('good', bytes)],
      (_hash, candidate) => {
        expect(candidate).toEqual(bytes);
        return {
          title: 'Verified',
          summary: 's',
          description: '',
          category: 9,
          tags: [],
          languages: ['en'],
          icon: null,
          banner: null,
        };
      },
    );
    expect(result.storeId).toBe('good');
  });

  it('does not return unverified bytes', async () => {
    await expect(
      fetchVerifiedManifest('00'.repeat(32), [new Store('bad', new Uint8Array([1]))], () => {
        throw new Error('hash mismatch');
      }),
    ).rejects.toThrow(/hash mismatch/);
  });
});
