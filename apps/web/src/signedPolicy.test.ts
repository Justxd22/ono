import { describe, expect, it } from 'vitest';
import { canonicalJson, verifySignedPolicy, type SignedPolicy } from './signedPolicy';
import { blake2b } from '@noble/hashes/blake2.js';

describe('signed policy documents', () => {
  it('canonicalizes recursively and rejects non-integer numbers', () => {
    expect(canonicalJson({ z: [3, { b: true, a: null }], a: 'x' })).toBe(
      '{"a":"x","z":[3,{"a":null,"b":true}]}',
    );
    expect(() => canonicalJson({ amount: 1.5 })).toThrow('safe integers');
  });

  it('verifies Minisign packets and rejects rollback, expiry, mutation, and unknown keys', async () => {
    const now = 2_000_000_000;
    const document: SignedPolicy<{ sources: never[] }> = {
      v: 1,
      kind: 'endpoints',
      sequence: 7,
      issuedAt: now - 60,
      expiresAt: now + 3_600,
      payload: { sources: [] },
    };
    const fixture = await signFixture(document);
    await expect(
      verifySignedPolicy(document, fixture.signature, [fixture.key], 'endpoints', 7, now),
    ).resolves.toMatchObject({ keyId: fixture.key.id });
    await expect(
      verifySignedPolicy(document, fixture.signature, [fixture.key], 'endpoints', 8, now),
    ).rejects.toThrow('rollback');
    await expect(
      verifySignedPolicy(document, fixture.signature, [fixture.key], 'endpoints', 0, now + 4_000),
    ).rejects.toThrow('expired');
    await expect(
      verifySignedPolicy(
        { ...document, sequence: 8 },
        fixture.signature,
        [fixture.key],
        'endpoints',
        0,
        now,
      ),
    ).rejects.toThrow('Invalid policy signature');
    await expect(
      verifySignedPolicy(
        document,
        fixture.signature,
        [{ ...fixture.key, id: '00'.repeat(8) }],
        'endpoints',
        0,
        now,
      ),
    ).rejects.toThrow('unknown key');
  });
});

async function signFixture(document: SignedPolicy<unknown>) {
  const pair = (await crypto.subtle.generateKey('Ed25519', true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const publicBytes = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const keyIdBytes = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const keyId = hex(keyIdBytes);
  const publicPacket = concat(new TextEncoder().encode('Ed'), keyIdBytes, publicBytes);
  const message = blake2b(new TextEncoder().encode(canonicalJson(document)), { dkLen: 64 });
  const signatureBytes = new Uint8Array(
    await crypto.subtle.sign('Ed25519', pair.privateKey, Uint8Array.from(message).buffer),
  );
  const packet = concat(new TextEncoder().encode('ED'), keyIdBytes, signatureBytes);
  const trustedComment = 'timestamp:2000000000';
  const globalSignature = new Uint8Array(
    await crypto.subtle.sign(
      'Ed25519',
      pair.privateKey,
      Uint8Array.from(concat(signatureBytes, new TextEncoder().encode(trustedComment))).buffer,
    ),
  );
  return {
    key: { id: keyId, minisignPublicKey: `untrusted comment: test key\n${base64(publicPacket)}` },
    signature: `untrusted comment: signature\n${base64(packet)}\ntrusted comment: ${trustedComment}\n${base64(globalSignature)}`,
  };
}

function concat(...values: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(values.reduce((sum, value) => sum + value.length, 0));
  let offset = 0;
  for (const value of values) {
    result.set(value, offset);
    offset += value.length;
  }
  return result;
}
function base64(value: Uint8Array): string {
  return btoa(String.fromCharCode(...value));
}
function hex(value: Uint8Array): string {
  return [...value].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
