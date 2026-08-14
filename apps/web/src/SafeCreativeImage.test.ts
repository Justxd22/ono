import { describe, expect, it } from 'vitest';
import { containsAnimation, creativeImageMime } from './SafeCreativeImage';

describe('creative image isolation', () => {
  it('accepts only exact PNG and WebP signatures', () => {
    expect(creativeImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]))).toBe(
      'image/png',
    );
    expect(creativeImageMime(new TextEncoder().encode('RIFF0000WEBP'))).toBe('image/webp');
    expect(creativeImageMime(new TextEncoder().encode('<svg></svg>'))).toBeUndefined();
  });

  it('rejects PNG and WebP animation chunks before browser decoding', () => {
    expect(containsAnimation(new TextEncoder().encode('headeracTLpayload'), 'image/png')).toBe(
      true,
    );
    expect(containsAnimation(new TextEncoder().encode('RIFF0000WEBPANMF'), 'image/webp')).toBe(
      true,
    );
    expect(containsAnimation(new TextEncoder().encode('RIFF0000WEBPVP8 '), 'image/webp')).toBe(
      false,
    );
  });
});
