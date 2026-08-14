export type BundleRole = 'primary' | 'replacement' | 'cancel';
export type WalletNetwork = 'mainnet' | 'testnet' | 'signet';

export interface PsbtEnvelope {
  role: BundleRole;
  psbtV0: Uint8Array;
  signingAddress: string;
  inputIndexes: number[];
  network: WalletNetwork;
}

export interface WalletCapabilities {
  psbtV0: true;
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

export function psbtToBase64(psbt: Uint8Array): string {
  return bytesToBase64(requirePsbt(psbt));
}
export function psbtToHex(psbt: Uint8Array): string {
  return bytesHex(requirePsbt(psbt));
}
export function psbtFromBase64(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value.trim()))
    throw new WalletValidationError('Invalid PSBT Base64');
  return requirePsbt(base64ToBytes(value.trim()));
}
export function psbtFromHex(value: string): Uint8Array {
  if (!/^[0-9a-fA-F]+$/.test(value) || value.length % 2)
    throw new WalletValidationError('Invalid PSBT hex');
  return requirePsbt(
    Uint8Array.from(value.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16)),
  );
}

export class PortablePsbtAdapter implements WalletAdapter {
  readonly id = 'portable' as const;
  async detect(): Promise<WalletCapabilities> {
    return { psbtV0: true, multipleInputs: true, finalize: false };
  }
  async sign(): Promise<Uint8Array> {
    throw new WalletValidationError('Portable PSBT signing happens in an external wallet');
  }
}

interface RequestProvider {
  request(method: string, params: unknown): Promise<unknown>;
}
interface UnisatProvider {
  signPsbt(psbtHex: string, options: { autoFinalized: boolean }): Promise<unknown>;
}

export class XverseAdapter implements WalletAdapter {
  readonly id = 'xverse' as const;
  constructor(private readonly provider?: RequestProvider) {}
  async detect() {
    return this.provider ? capabilities() : null;
  }
  async sign(envelope: PsbtEnvelope, signal?: AbortSignal): Promise<Uint8Array> {
    requireActive(signal);
    if (!this.provider) throw new WalletValidationError('Xverse is not installed');
    const response = await this.provider.request('signPsbt', {
      psbt: psbtToBase64(envelope.psbtV0),
      signInputs: { [envelope.signingAddress]: envelope.inputIndexes },
      broadcast: false,
    });
    requireActive(signal);
    if (
      !isRecord(response) ||
      response.status !== 'success' ||
      !isRecord(response.result) ||
      typeof response.result.psbt !== 'string'
    )
      throw providerError('Xverse', response);
    return psbtFromBase64(response.result.psbt);
  }
}

export class LeatherAdapter implements WalletAdapter {
  readonly id = 'leather' as const;
  constructor(private readonly provider?: RequestProvider) {}
  async detect() {
    return this.provider ? capabilities() : null;
  }
  async sign(envelope: PsbtEnvelope, signal?: AbortSignal): Promise<Uint8Array> {
    requireActive(signal);
    if (!this.provider) throw new WalletValidationError('Leather is not installed');
    const response = await this.provider.request('signPsbt', {
      hex: psbtToHex(envelope.psbtV0),
      signAtIndex: envelope.inputIndexes,
      network: envelope.network,
      broadcast: false,
    });
    requireActive(signal);
    const hex =
      typeof response === 'string'
        ? response
        : isRecord(response) && typeof response.hex === 'string'
          ? response.hex
          : isRecord(response) &&
              isRecord(response.result) &&
              typeof response.result.hex === 'string'
            ? response.result.hex
            : undefined;
    if (!hex) throw providerError('Leather', response);
    return psbtFromHex(hex);
  }
}

export class UnisatAdapter implements WalletAdapter {
  readonly id = 'unisat' as const;
  constructor(private readonly provider?: UnisatProvider) {}
  async detect() {
    return this.provider ? capabilities() : null;
  }
  async sign(envelope: PsbtEnvelope, signal?: AbortSignal): Promise<Uint8Array> {
    requireActive(signal);
    if (!this.provider) throw new WalletValidationError('UniSat is not installed');
    const response = await this.provider.signPsbt(psbtToHex(envelope.psbtV0), {
      autoFinalized: true,
    });
    requireActive(signal);
    if (typeof response !== 'string') throw providerError('UniSat', response);
    return psbtFromHex(response);
  }
}

export function browserWalletAdapters(value: unknown = globalThis): WalletAdapter[] {
  const root = isRecord(value) ? value : {};
  const xverseRoot = isRecord(root.xverseProviders) ? root.xverseProviders : undefined;
  return [
    new XverseAdapter(
      asRequestProvider(root.BitcoinProvider) ?? asRequestProvider(xverseRoot?.BitcoinProvider),
    ),
    new LeatherAdapter(asRequestProvider(root.LeatherProvider)),
    new UnisatAdapter(asUnisatProvider(root.unisat)),
  ];
}

function capabilities(): WalletCapabilities {
  return { psbtV0: true, multipleInputs: true, finalize: true };
}
function requirePsbt(bytes: Uint8Array): Uint8Array {
  if (
    bytes.length < 6 ||
    bytes.length > 400_000 ||
    bytes[0] !== 0x70 ||
    bytes[1] !== 0x73 ||
    bytes[2] !== 0x62 ||
    bytes[3] !== 0x74 ||
    bytes[4] !== 0xff
  )
    throw new WalletValidationError('Value is not a bounded PSBT');
  return Uint8Array.from(bytes);
}
function requireActive(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Wallet request aborted', 'AbortError');
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}
function asRequestProvider(value: unknown): RequestProvider | undefined {
  return isRecord(value) && typeof value.request === 'function'
    ? (value as unknown as RequestProvider)
    : undefined;
}
function asUnisatProvider(value: unknown): UnisatProvider | undefined {
  return isRecord(value) && typeof value.signPsbt === 'function'
    ? (value as unknown as UnisatProvider)
    : undefined;
}
function providerError(name: string, value: unknown): WalletValidationError {
  const message =
    isRecord(value) && isRecord(value.error) && typeof value.error.message === 'string'
      ? `: ${value.error.message}`
      : '';
  return new WalletValidationError(`${name} did not return a signed PSBT${message}`);
}
function bytesHex(value: Uint8Array): string {
  return [...value].map((byte) => byte.toString(16).padStart(2, '0')).join('');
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
