export interface BridgeSession {
  baseUrl: string;
  capability: string;
  csrf: string;
}

export type BridgeMethod =
  | 'status'
  | 'bitcoin.tip'
  | 'bitcoin.utxos'
  | 'bundle.schedule'
  | 'bundle.list'
  | 'bundle.cancel'
  | 'bundle.broadcastNow'
  | 'bundle.recover'
  | 'events.tail'
  | 'tor.fetchDelegation'
  | 'tor.fetchContent';

const tokenPattern = /^[0-9a-f]{64}$/;
const sessionKey = 'ono.bridge-session.v1';

export function normalizeBridgeUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error('Enter the loopback URL printed by ono bridge');
  }
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    !url.port ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error('Bridge URL must be an exact http://127.0.0.1:PORT loopback origin');
  }
  return url.origin;
}

export async function pairBridge(baseUrl: string, code: string): Promise<BridgeSession> {
  const normalized = normalizeBridgeUrl(baseUrl);
  if (!/^[0-9a-f]{32}$/.test(code.trim()))
    throw new Error('Pairing code must be 32 lowercase hex characters');
  const response = await timedFetch(`${normalized}/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: code.trim() }),
  });
  const value = (await readJson(response, 2_048)) as Partial<BridgeSession>;
  if (!tokenPattern.test(value.capability ?? '') || !tokenPattern.test(value.csrf ?? '')) {
    throw new Error('Bridge returned malformed authorization tokens');
  }
  return { baseUrl: normalized, capability: value.capability!, csrf: value.csrf! };
}

export async function bridgeRpc<T>(
  session: BridgeSession,
  method: BridgeMethod,
  params: unknown = {},
): Promise<T> {
  const sessionValue = validateSession(session);
  const response = await timedFetch(`${sessionValue.baseUrl}/rpc`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${sessionValue.capability}`,
      'content-type': 'application/json',
      'x-ono-csrf': sessionValue.csrf,
    },
    body: JSON.stringify({ method, params }),
  });
  const value = (await readJson(response, 512 * 1_024)) as { result?: T };
  if (!('result' in value)) throw new Error('Bridge response has no result');
  return value.result as T;
}

export function saveBridgeSession(session: BridgeSession, storage: Storage = sessionStorage): void {
  storage.setItem(sessionKey, JSON.stringify(validateSession(session)));
}

export function loadBridgeSession(storage: Storage = sessionStorage): BridgeSession | undefined {
  const raw = storage.getItem(sessionKey);
  if (!raw) return undefined;
  try {
    return validateSession(JSON.parse(raw) as BridgeSession);
  } catch {
    storage.removeItem(sessionKey);
    return undefined;
  }
}

export function clearBridgeSession(storage: Storage = sessionStorage): void {
  storage.removeItem(sessionKey);
}

function validateSession(session: BridgeSession): BridgeSession {
  const baseUrl = normalizeBridgeUrl(session.baseUrl);
  if (!tokenPattern.test(session.capability) || !tokenPattern.test(session.csrf)) {
    throw new Error('Invalid bridge session');
  }
  return { baseUrl, capability: session.capability, csrf: session.csrf };
}

async function timedFetch(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 512).trim();
      throw new Error(detail || `Bridge request failed with HTTP ${response.status}`);
    }
    return response;
  } finally {
    clearTimeout(timeout);
  }
}

async function readJson(response: Response, limit: number): Promise<unknown> {
  const text = await response.text();
  if (new TextEncoder().encode(text).byteLength > limit)
    throw new Error('Bridge response is too large');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error('Bridge returned invalid JSON');
  }
}
