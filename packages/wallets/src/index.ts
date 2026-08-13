export type BundleRole = 'primary' | 'replacement' | 'cancel';

export interface PsbtEnvelope {
  role: BundleRole;
  psbtV0: Uint8Array;
  expectedUnsignedTxid: string;
}

export interface WalletCapabilities {
  psbtV0: boolean;
  multipleInputs: boolean;
  finalize: boolean;
}

export interface WalletAdapter {
  readonly id: 'xverse' | 'leather' | 'unisat' | 'portable';
  detect(): Promise<WalletCapabilities | null>;
  sign(envelope: PsbtEnvelope, signal?: AbortSignal): Promise<Uint8Array>;
}

export class WalletValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WalletValidationError';
  }
}

export type FinalizedTransactionValidator = (
  reviewedPsbt: Uint8Array,
  rawTransaction: Uint8Array,
) => string;

export function psbtToBase64(psbt: Uint8Array): string {
  return bytesToBase64(psbt);
}

export function psbtFromBase64(value: string): Uint8Array {
  const normalized = value.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized))
    throw new WalletValidationError('Invalid PSBT Base64');
  const bytes = base64ToBytes(normalized);
  if (!hasPsbtMagic(bytes)) throw new WalletValidationError('File is not PSBT v0');
  return bytes;
}

export function validateWalletResult(
  envelope: PsbtEnvelope,
  rawTransaction: Uint8Array,
  validate: FinalizedTransactionValidator,
): { txid: string; rawTransaction: Uint8Array } {
  if (!hasPsbtMagic(envelope.psbtV0))
    throw new WalletValidationError('Reviewed envelope is not PSBT v0');
  try {
    return { txid: validate(envelope.psbtV0, rawTransaction), rawTransaction };
  } catch (error) {
    throw new WalletValidationError(
      `Wallet returned a transaction that does not match the reviewed ${envelope.role}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export class PortablePsbtAdapter implements WalletAdapter {
  readonly id = 'portable' as const;
  async detect(): Promise<WalletCapabilities> {
    return { psbtV0: true, multipleInputs: true, finalize: false };
  }
  async sign(): Promise<Uint8Array> {
    throw new WalletValidationError(
      'Portable PSBT signing happens in an external wallet; import its finalized transaction',
    );
  }
}

interface BrowserPsbtProvider {
  request(method: string, params: unknown): Promise<unknown>;
}

export class BrowserExtensionAdapter implements WalletAdapter {
  constructor(
    readonly id: 'xverse' | 'leather' | 'unisat',
    private readonly provider: BrowserPsbtProvider | undefined,
  ) {}
  async detect(): Promise<WalletCapabilities | null> {
    return this.provider ? { psbtV0: true, multipleInputs: true, finalize: true } : null;
  }
  async sign(envelope: PsbtEnvelope): Promise<Uint8Array> {
    if (!this.provider) throw new WalletValidationError(`${this.id} is not installed`);
    // Adapters intentionally share only a narrow request boundary. Each provider integration
    // supplies the exact method in its host shim; the returned value remains untrusted.
    const result = await this.provider.request('signPsbt', {
      psbt: psbtToBase64(envelope.psbtV0),
      broadcast: false,
      finalize: true,
    });
    if (typeof result !== 'string' || !/^[0-9a-fA-F]+$/.test(result) || result.length % 2)
      throw new WalletValidationError(`${this.id} returned malformed transaction hex`);
    return Uint8Array.from(result.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16));
  }
}

function hasPsbtMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x70 &&
    bytes[1] === 0x73 &&
    bytes[2] === 0x62 &&
    bytes[3] === 0x74 &&
    bytes[4] === 0xff
  );
}
function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function base64ToBytes(value: string): Uint8Array {
  try {
    return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
  } catch {
    throw new WalletValidationError('Invalid PSBT Base64');
  }
}
