import { UR, URDecoder, UREncoder } from '@ngraveio/bc-ur';
import { Buffer } from 'buffer';

export const MAX_UR_PSBT_BYTES = 100_000;
export const MAX_UR_FRAME_CHARS = 4_096;
export const MAX_UR_FRAMES_RECEIVED = 4_096;
export const UR_FRAGMENT_LENGTH = 200;

export interface UrPsbtEncoder {
  readonly partCount: number;
  nextPart(): string;
}

export function createUrPsbtEncoder(psbt: Uint8Array): UrPsbtEncoder {
  assertPsbtSize(psbt);
  const ur = new UR(Buffer.from(encodeCborByteString(psbt)), 'crypto-psbt');
  const encoder = new UREncoder(ur, UR_FRAGMENT_LENGTH);
  if (encoder.fragmentsLength > MAX_UR_FRAMES_RECEIVED)
    throw new Error('PSBT requires too many animated UR fragments');
  return {
    partCount: encoder.fragmentsLength,
    nextPart: () => encoder.nextPart(),
  };
}

export class UrPsbtDecoder {
  readonly #decoder = new URDecoder();
  #received = 0;

  receive(frame: string): { complete: boolean; progress: number; psbt?: Uint8Array } {
    const normalized = frame.trim();
    if (!normalized || normalized.length > MAX_UR_FRAME_CHARS)
      throw new Error('UR frame is empty or too large');
    if (!normalized.toLowerCase().startsWith('ur:crypto-psbt/'))
      throw new Error('Expected a ur:crypto-psbt frame');
    if (++this.#received > MAX_UR_FRAMES_RECEIVED) throw new Error('Too many UR frames received');

    const accepted = this.#decoder.receivePart(normalized);
    if (!accepted) throw new Error('UR frame was invalid or belongs to another sequence');
    if (this.#decoder.isError()) throw new Error(this.#decoder.resultError() || 'UR decode failed');
    if (!this.#decoder.isComplete()) {
      return {
        complete: false,
        progress: Math.min(0.99, this.#decoder.estimatedPercentComplete()),
      };
    }

    const result = this.#decoder.resultUR();
    if (result.type !== 'crypto-psbt') throw new Error('Decoded UR is not a PSBT');
    const psbt = decodeCborByteString(Uint8Array.from(result.cbor));
    assertPsbtSize(psbt);
    return { complete: true, progress: 1, psbt };
  }
}

function encodeCborByteString(bytes: Uint8Array): Uint8Array {
  const length = bytes.length;
  const header =
    length < 24
      ? Uint8Array.of(0x40 + length)
      : length <= 0xff
        ? Uint8Array.of(0x58, length)
        : length <= 0xffff
          ? Uint8Array.of(0x59, length >>> 8, length & 0xff)
          : Uint8Array.of(0x5a, length >>> 24, length >>> 16, length >>> 8, length);
  const encoded = new Uint8Array(header.length + length);
  encoded.set(header);
  encoded.set(bytes, header.length);
  return encoded;
}

function decodeCborByteString(cbor: Uint8Array): Uint8Array {
  if (cbor.length === 0 || (cbor[0]! & 0xe0) !== 0x40)
    throw new Error('crypto-psbt payload is not a CBOR byte string');
  const additional = cbor[0]! & 0x1f;
  let offset = 1;
  let length: number;
  if (additional < 24) length = additional;
  else if (additional === 24 && cbor.length >= 2) length = cbor[1]!;
  else if (additional === 25 && cbor.length >= 3) {
    offset = 3;
    length = cbor[1]! * 0x100 + cbor[2]!;
  } else if (additional === 26 && cbor.length >= 5) {
    offset = 5;
    length = cbor[1]! * 0x1000000 + cbor[2]! * 0x10000 + cbor[3]! * 0x100 + cbor[4]!;
  } else throw new Error('crypto-psbt payload uses an unsupported CBOR length');
  if (additional === 24) offset = 2;
  if (length > MAX_UR_PSBT_BYTES || offset + length !== cbor.length)
    throw new Error('crypto-psbt CBOR length is invalid');
  return cbor.slice(offset);
}

function assertPsbtSize(psbt: Uint8Array) {
  if (psbt.length === 0 || psbt.length > MAX_UR_PSBT_BYTES)
    throw new Error(
      `Animated UR PSBT must be 1–${MAX_UR_PSBT_BYTES.toLocaleString()} bytes (received ${psbt.length.toLocaleString()})`,
    );
}
