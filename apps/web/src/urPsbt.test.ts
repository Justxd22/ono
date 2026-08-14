import { describe, expect, it } from 'vitest';
import { createUrPsbtEncoder, MAX_UR_PSBT_BYTES, UrPsbtDecoder } from './urPsbt';

describe('crypto-psbt UR transport', () => {
  it('round trips a multipart payload with duplicate and out-of-order fountain frames', () => {
    const source = Uint8Array.from({ length: 2_000 }, (_, index) => index % 251);
    const encoder = createUrPsbtEncoder(source);
    expect(encoder.partCount).toBeGreaterThan(1);
    const frames = Array.from({ length: encoder.partCount * 2 }, () => encoder.nextPart());
    const decoder = new UrPsbtDecoder();
    let result;
    for (const frame of [frames[1]!, frames[1]!, frames[0]!, ...frames.slice(2)]) {
      result = decoder.receive(frame);
      if (result.complete) break;
    }
    expect(result?.complete).toBe(true);
    expect(result?.psbt).toEqual(source);
  });

  it('rejects another UR registry type before decoding', () => {
    expect(() => new UrPsbtDecoder().receive('ur:bytes/abcd')).toThrow('ur:crypto-psbt');
  });

  it('bounds the animated payload', () => {
    expect(() => createUrPsbtEncoder(new Uint8Array(MAX_UR_PSBT_BYTES + 1))).toThrow('1–100,000');
  });
});
