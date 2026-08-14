import { afterEach, describe, expect, it, vi } from 'vitest';
import { bridgeRpc, normalizeBridgeUrl, pairBridge, type BridgeSession } from './bridgeClient';

const token = 'a'.repeat(64);
const session: BridgeSession = {
  baseUrl: 'http://127.0.0.1:49152',
  capability: token,
  csrf: token,
};

afterEach(() => vi.unstubAllGlobals());

describe('bridge client', () => {
  it('accepts only exact loopback origins', () => {
    expect(normalizeBridgeUrl('http://127.0.0.1:49152')).toBe('http://127.0.0.1:49152');
    for (const value of [
      'https://127.0.0.1:9',
      'http://example.com:9',
      'http://localhost:9/path',
    ]) {
      expect(() => normalizeBridgeUrl(value)).toThrow();
    }
  });

  it('rejects malformed pairing responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ capability: 'x', csrf: 'y' }))),
    );
    await expect(pairBridge(session.baseUrl, 'b'.repeat(32))).rejects.toThrow('malformed');
  });

  it('sends capability and CSRF headers', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ result: { paired: true } })));
    vi.stubGlobal('fetch', fetchMock);
    await bridgeRpc(session, 'status');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:49152/rpc',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ authorization: `Bearer ${token}`, 'x-ono-csrf': token }),
      }),
    );
  });
});
