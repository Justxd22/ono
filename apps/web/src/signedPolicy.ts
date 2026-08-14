import { blake2b } from '@noble/hashes/blake2.js';

export type PolicyKind = 'endpoints' | 'safety';

export interface SignedPolicy<T = unknown> {
  v: 1;
  kind: PolicyKind;
  sequence: number;
  issuedAt: number;
  expiresAt: number;
  payload: T;
}

export interface PolicySigningKey {
  id: string;
  minisignPublicKey: string;
}

export interface VerifiedPolicy<T> {
  document: SignedPolicy<T>;
  keyId: string;
}

export async function fetchVerifiedPolicy<T>(
  documentUrl: string,
  signatureUrl: string,
  keys: PolicySigningKey[],
  expectedKind: PolicyKind,
  minimumSequence: number,
  signal?: AbortSignal,
): Promise<VerifiedPolicy<T>> {
  const [documentResponse, signatureResponse] = await Promise.all([
    policyFetch(documentUrl, 'application/json', signal),
    policyFetch(signatureUrl, 'text/plain', signal),
  ]);
  const documentText = await boundedText(documentResponse, 256 * 1_024);
  const signatureText = await boundedText(signatureResponse, 4 * 1_024);
  let value: unknown;
  try {
    value = JSON.parse(documentText) as unknown;
  } catch {
    throw new Error('Policy document is not valid JSON');
  }
  if (documentText !== canonicalJson(value))
    throw new Error('Policy document is not canonical JSON');
  return verifySignedPolicy<T>(value, signatureText, keys, expectedKind, minimumSequence);
}

const commentPrefix = 'untrusted comment: ';
const trustedPrefix = 'trusted comment: ';

export async function verifySignedPolicy<T>(
  value: unknown,
  signatureText: string,
  keys: PolicySigningKey[],
  expectedKind: PolicyKind,
  minimumSequence: number,
  nowSeconds = Math.floor(Date.now() / 1_000),
): Promise<VerifiedPolicy<T>> {
  const document = parsePolicy<T>(value, expectedKind);
  if (document.sequence < minimumSequence) throw new Error('Policy rollback rejected');
  if (document.issuedAt > nowSeconds + 300) throw new Error('Policy issue time is in the future');
  if (document.expiresAt <= nowSeconds) throw new Error('Policy document is expired');
  if (document.expiresAt <= document.issuedAt) throw new Error('Policy expiry precedes issue time');

  const signature = parseMinisignSignature(signatureText);
  const key = keys.find((candidate) => candidate.id.toLowerCase() === signature.keyId);
  if (!key) throw new Error('Policy was signed by an unknown key');
  const publicKey = parseMinisignPublicKey(key.minisignPublicKey);
  if (publicKey.keyId !== signature.keyId) throw new Error('Configured policy key ID mismatch');
  const imported = await crypto.subtle.importKey('raw', buffer(publicKey.key), 'Ed25519', false, [
    'verify',
  ]);
  const message = blake2b(new TextEncoder().encode(canonicalJson(document)), { dkLen: 64 });
  if (
    !(await crypto.subtle.verify('Ed25519', imported, buffer(signature.signature), buffer(message)))
  ) {
    throw new Error('Invalid policy signature');
  }
  const globalMessage = concat(
    signature.signature,
    new TextEncoder().encode(signature.trustedComment),
  );
  if (
    !(await crypto.subtle.verify(
      'Ed25519',
      imported,
      buffer(signature.globalSignature),
      buffer(globalMessage),
    ))
  ) {
    throw new Error('Invalid Minisign trusted-comment signature');
  }
  return { document, keyId: signature.keyId };
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value))
      throw new Error('Canonical policy numbers must be safe integers');
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    if (keys.some((key) => record[key] === undefined)) throw new Error('Undefined policy value');
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
  }
  throw new Error('Unsupported canonical policy value');
}

function parsePolicy<T>(value: unknown, expectedKind: PolicyKind): SignedPolicy<T> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Malformed policy document');
  const record = value as Record<string, unknown>;
  const allowed = ['v', 'kind', 'sequence', 'issuedAt', 'expiresAt', 'payload'];
  if (
    Object.keys(record).some((key) => !allowed.includes(key)) ||
    Object.keys(record).length !== allowed.length
  )
    throw new Error('Policy document has unknown or missing fields');
  if (record.v !== 1 || record.kind !== expectedKind)
    throw new Error('Wrong policy version or kind');
  for (const field of ['sequence', 'issuedAt', 'expiresAt'] as const) {
    if (!Number.isSafeInteger(record[field]) || (record[field] as number) < 0)
      throw new Error(`Invalid policy ${field}`);
  }
  canonicalJson(record.payload);
  return record as unknown as SignedPolicy<T>;
}

function parseMinisignPublicKey(value: string): { keyId: string; key: Uint8Array } {
  const lines = value.trim().split(/\r?\n/);
  const encoded = lines.at(-1) ?? '';
  const packet = decodeBase64(encoded);
  if (packet.length !== 42 || text(packet.subarray(0, 2)) !== 'Ed')
    throw new Error('Invalid Minisign public key');
  return { keyId: bytesHex(packet.subarray(2, 10)), key: packet.subarray(10) };
}

function parseMinisignSignature(value: string) {
  const lines = value.trim().split(/\r?\n/);
  if (
    lines.length !== 4 ||
    !lines[0]!.startsWith(commentPrefix) ||
    !lines[2]!.startsWith(trustedPrefix)
  )
    throw new Error('Malformed Minisign signature');
  const packet = decodeBase64(lines[1]!);
  const globalSignature = decodeBase64(lines[3]!);
  if (packet.length !== 74 || globalSignature.length !== 64 || text(packet.subarray(0, 2)) !== 'ED')
    throw new Error('Malformed Minisign signature packet');
  return {
    packet,
    keyId: bytesHex(packet.subarray(2, 10)),
    signature: packet.subarray(10),
    trustedComment: lines[2]!.slice(trustedPrefix.length),
    globalSignature,
  };
}

function decodeBase64(value: string): Uint8Array {
  try {
    const binary = atob(value);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    throw new Error('Invalid Minisign base64');
  }
}
function text(value: Uint8Array): string {
  return new TextDecoder().decode(value);
}
function bytesHex(value: Uint8Array): string {
  return [...value].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
function concat(left: Uint8Array, right: Uint8Array): Uint8Array {
  const value = new Uint8Array(left.length + right.length);
  value.set(left);
  value.set(right, left.length);
  return value;
}
function buffer(value: Uint8Array): ArrayBuffer {
  return Uint8Array.from(value).buffer;
}

async function policyFetch(url: string, accept: string, signal?: AbortSignal): Promise<Response> {
  const parsed = new URL(url, window.location.origin);
  if (parsed.protocol !== 'https:' && parsed.origin !== window.location.origin)
    throw new Error('Policy resources require HTTPS or same origin');
  const response = await fetch(parsed.href, {
    credentials: parsed.origin === window.location.origin ? 'same-origin' : 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    headers: { accept },
    signal: signal ?? null,
  });
  if (!response.ok) throw new Error(`Policy resource returned HTTP ${response.status}`);
  return response;
}

async function boundedText(response: Response, limit: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit)
    throw new Error('Policy resource exceeds limit');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > limit) throw new Error('Policy resource exceeds limit');
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
