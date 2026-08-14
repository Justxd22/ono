import { describe, expect, it, vi } from 'vitest';
import {
  browserWalletAdapters,
  LeatherAdapter,
  psbtFromBase64,
  psbtToBase64,
  UnisatAdapter,
  WalletValidationError,
  XverseAdapter,
  type PsbtEnvelope,
} from './index';

const psbt = new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff, 0x00]);
const envelope: PsbtEnvelope = {
  role: 'primary',
  psbtV0: psbt,
  signingAddress: 'tb1qfixture',
  inputIndexes: [0],
  network: 'signet',
};

describe('wallet adapters', () => {
  it('round trips bounded PSBT Base64', () => {
    expect(psbtFromBase64(psbtToBase64(psbt))).toEqual(psbt);
    expect(() => psbtFromBase64('AAAA')).toThrow(WalletValidationError);
  });

  it('normalizes Xverse success without broadcast', async () => {
    const request = vi
      .fn()
      .mockResolvedValue({ status: 'success', result: { psbt: psbtToBase64(psbt) } });
    await expect(new XverseAdapter({ request }).sign(envelope)).resolves.toEqual(psbt);
    expect(request).toHaveBeenCalledWith(
      'signPsbt',
      expect.objectContaining({ broadcast: false, signInputs: { tb1qfixture: [0] } }),
    );
  });

  it('normalizes Leather and UniSat signed PSBT hex', async () => {
    const hex = '70736274ff00';
    await expect(
      new LeatherAdapter({ request: vi.fn().mockResolvedValue({ result: { hex } }) }).sign(
        envelope,
      ),
    ).resolves.toEqual(psbt);
    const signPsbt = vi.fn().mockResolvedValue(hex);
    await expect(new UnisatAdapter({ signPsbt }).sign(envelope)).resolves.toEqual(psbt);
    expect(signPsbt).toHaveBeenCalledWith(hex, { autoFinalized: true });
  });

  it('rejects raw transaction substitution and detects isolated globals', async () => {
    const provider = {
      request: vi.fn().mockResolvedValue({ status: 'success', result: { psbt: 'AA==' } }),
    };
    await expect(new XverseAdapter(provider).sign(envelope)).rejects.toThrow('PSBT');
    const adapters = browserWalletAdapters({ BitcoinProvider: provider });
    expect(await adapters[0]!.detect()).not.toBeNull();
    expect(await adapters[1]!.detect()).toBeNull();
  });
});
