import { describe, expect, it } from 'vitest';
import { psbtFromBase64, psbtToBase64, validateWalletResult, WalletValidationError } from './index';

const psbt = new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff, 0x00]);

describe('portable PSBT', () => {
  it('round trips with magic validation', () => {
    expect(psbtFromBase64(psbtToBase64(psbt))).toEqual(psbt);
    expect(() => psbtFromBase64('AAAA')).toThrow(/PSBT/);
  });
  it('wraps semantic validator failures as wallet substitution errors', () => {
    expect(() =>
      validateWalletResult(
        { role: 'primary', psbtV0: psbt, expectedUnsignedTxid: 'x' },
        new Uint8Array([1]),
        () => {
          throw new Error('output changed');
        },
      ),
    ).toThrow(WalletValidationError);
  });
});
