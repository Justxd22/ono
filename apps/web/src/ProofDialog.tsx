import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '@ono/ui';
import {
  fetchVerifiedManifest,
  HttpHashContentStore,
  type ManifestValue,
} from '@ono/source-adapters';
import init, { encodeOnion, verifyDelegation, verifyManifest } from './ono-wasm/ono_wasm';
import { bridgeRpc, loadBridgeSession, type BridgeSession } from './bridgeClient';
import { loadDelegation, loadManifest, saveDelegation, saveManifest } from './db';
import { SafeCreativeImage } from './SafeCreativeImage';
import { Identicon } from './Identicon';
import type { BoardEntry } from './useScanner';
import type { SafetyEntry } from './useScanner';

let wasmReady: Promise<unknown> | undefined;

export function ProofDialog({
  entry,
  tip,
  stores,
  allowCreative,
  onClose,
  safety,
  agreeingSources,
}: {
  entry: BoardEntry;
  tip: number;
  stores: Array<{ id: string; url: string }>;
  allowCreative: boolean;
  onClose: () => void;
  safety: SafetyEntry[];
  agreeingSources: string[];
}) {
  const dialog = useRef<HTMLElement>(null);
  const [manifest, setManifest] = useState<ManifestValue>();
  const [contentState, setContentState] = useState<
    'private' | 'loading' | 'verified' | 'unavailable'
  >(allowCreative ? 'loading' : 'private');
  const [contentDetail, setContentDetail] = useState('');
  const [creativeAllowed, setCreativeAllowed] = useState(allowCreative);
  const [ownership, setOwnership] = useState<'unverified' | 'loading' | 'observed' | 'failed'>(
    'unverified',
  );
  const [ownershipDetail, setOwnershipDetail] = useState(
    'Requires an explicit Tor-authenticated delegation fetch',
  );
  const [bridgeSession] = useState<BridgeSession | undefined>(() => loadBridgeSession());
  const [copiedField, setCopiedField] = useState<string>();

  const hash = useMemo(() => hex(entry.manifest_hash), [entry.manifest_hash]);
  const onionKey = useMemo(() => hex(entry.onion_key), [entry.onion_key]);
  const adKey = useMemo(() => hex(entry.ad_key), [entry.ad_key]);
  const confirmations = Math.max(1, tip - entry.latest_position.height + 1);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.current?.querySelector<HTMLElement>('button:not([disabled])')?.focus();
    return () => {
      document.body.style.overflow = originalOverflow;
      previous?.focus();
    };
  }, []);

  function handleDialogKey(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== 'Tab' || !dialog.current) return;
    const focusable = [
      ...dialog.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ];
    if (focusable.length === 0) {
      event.preventDefault();
      dialog.current.focus();
      return;
    }
    const first = focusable[0]!;
    const last = focusable.at(-1)!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function handleCopy(text: string, label: string) {
    void navigator.clipboard.writeText(text);
    setCopiedField(label);
    setTimeout(() => setCopiedField((curr) => (curr === label ? undefined : curr)), 2000);
  }

  useEffect(() => {
    if (!creativeAllowed) return;
    const controller = new AbortController();
    const run = async () => {
      setContentState('loading');
      try {
        wasmReady ??= init();
        await wasmReady;
        const cached = await loadManifest(hash);
        if (cached) {
          try {
            setManifest(
              verifyManifest(hexBytes(hash), Uint8Array.from(cached.bytes)) as ManifestValue,
            );
            setContentDetail(
              `Hash reverified from local cache · originally via ${cached.storeId} · ${formatAge(cached.verifiedAt)}`,
            );
            setContentState('verified');
            return;
          } catch {
            // A corrupt or obsolete cache entry is never trusted; continue with a fresh fetch.
          }
        }
        const adapters = stores.map(
          ({ id, url }) =>
            new HttpHashContentStore(id, 'clearnet', new URL(url, window.location.origin).href),
        );
        const result = await fetchVerifiedManifest(
          hash,
          adapters,
          (expected, bytes) => verifyManifest(expected, bytes) as ManifestValue,
          controller.signal,
        );
        setManifest(result.manifest);
        await saveManifest({
          hash,
          bytes: result.bytes,
          verifiedAt: Date.now(),
          storeId: result.storeId,
        });
        setContentDetail(`Hash verified via ${result.storeId}`);
        setContentState('verified');
      } catch (error) {
        if (controller.signal.aborted) return;
        setContentDetail(error instanceof Error ? error.message : String(error));
        setContentState('unavailable');
      }
    };
    void run();
    return () => controller.abort();
  }, [creativeAllowed, hash, stores]);

  async function verifyServiceControl(path: 'bridge' | 'direct', force = false) {
    if (path === 'bridge' && !bridgeSession) {
      setOwnership('failed');
      setOwnershipDetail('Pair the local bridge in Advertiser Studio first');
      return;
    }
    setOwnership('loading');
    setOwnershipDetail(
      'Requesting the exact onion well-known document; no redirects or credentials',
    );
    try {
      wasmReady ??= init();
      await wasmReady;
      const hostname = encodeOnion(new Uint8Array(entry.onion_key));
      const observationKey = `${onionKey}:${adKey}`;
      if (!force) {
        const cached = await loadDelegation(observationKey);
        if (cached && Date.now() - cached.observedAt < 24 * 60 * 60 * 1000) {
          try {
            verifyDelegation(
              Uint8Array.from(cached.bytes),
              new Uint8Array(entry.onion_key),
              new Uint8Array(entry.ad_key),
              tip,
            );
            setOwnership('observed');
            setOwnershipDetail(
              `Locally reverified observation from ${formatAge(cached.observedAt)} · originally over ${cached.transport}`,
            );
            return;
          } catch {
            // Expired/revoked-at-this-height observations fall through to a live fetch.
          }
        }
      }
      const bytes =
        path === 'bridge'
          ? hexBytes(
              (
                await bridgeRpc<{ bytes_hex: string }>(
                  bridgeSession as BridgeSession,
                  'tor.fetchDelegation',
                  { hostname },
                )
              ).bytes_hex,
            )
          : await fetchDirectDelegation(hostname);
      verifyDelegation(bytes, new Uint8Array(entry.onion_key), new Uint8Array(entry.ad_key), tip);
      await saveDelegation({
        key: observationKey,
        bytes,
        observedAt: Date.now(),
        height: tip,
        transport: path,
      });
      setOwnership('observed');
      setOwnershipDetail(
        `Authorization observed from ${hostname} over ${path === 'bridge' ? 'the paired Tor bridge' : "this browser's direct network path"}`,
      );
    } catch (error) {
      setOwnership('failed');
      setOwnershipDetail(error instanceof Error ? error.message : String(error));
    }
  }

  async function fetchCreativeOverBridge() {
    if (!bridgeSession) return;
    setContentState('loading');
    setContentDetail('Requesting the exact committed content path over the paired Tor bridge');
    try {
      wasmReady ??= init();
      await wasmReady;
      const hostname = encodeOnion(new Uint8Array(entry.onion_key));
      const result = await bridgeRpc<{ bytes_hex: string }>(bridgeSession, 'tor.fetchContent', {
        hostname,
        hash,
      });
      const bytes = hexBytes(result.bytes_hex);
      setManifest(verifyManifest(hexBytes(hash), bytes) as ManifestValue);
      await saveManifest({
        hash,
        bytes,
        verifiedAt: Date.now(),
        storeId: 'paired Tor bridge',
      });
      setContentState('verified');
      setContentDetail('Hash verified via the paired Tor bridge');
    } catch (error) {
      setContentState('unavailable');
      setContentDetail(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialog}
        className="proof-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="proof-title"
        tabIndex={-1}
        onKeyDown={handleDialogKey}
      >
        <header>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <Identicon bytes={entry.onion_key} size={52} />
            <div>
              <p className="eyebrow">INDEPENDENT PROTOCOL EVIDENCE</p>
              <h2 id="proof-title">Burn proof dossier</h2>
            </div>
          </div>
          <Button onClick={onClose} aria-label="Close proof dialog">
            CLOSE ×
          </Button>
        </header>

        <div className="evidence-grid">
          <Evidence
            label="BLOCKCHAIN RECORD"
            state="VERIFIED"
            stateClass="verified"
            detail={`${entry.total_burn_sats.toLocaleString()} sats · ${confirmations} confirmations`}
          />
          <Evidence
            label="AD SIGNATURE"
            state="VERIFIED"
            stateClass="verified"
            detail={`Ed25519 ${short(adKey)}`}
          />
          <Evidence
            label="CREATIVE"
            state={contentState.toUpperCase()}
            stateClass={contentState === 'verified' ? 'verified' : contentState === 'unavailable' ? 'warning' : 'default'}
            detail={
              contentState === 'private' ? 'Privacy mode: no content request made' : contentDetail
            }
          />
          <Evidence
            label="SERVICE CONTROL"
            state={ownership.toUpperCase()}
            stateClass={ownership === 'observed' ? 'verified' : ownership === 'failed' ? 'warning' : 'default'}
            detail={ownershipDetail}
          />
        </div>

        {safety.map((item) => (
          <div
            className="warning"
            role="alert"
            key={`${item.reasonCode}:${item.onionKey ?? item.manifestHash}`}
          >
            <strong>
              {item.severity.toUpperCase()} SAFETY LIST · {item.reasonCode}
            </strong>{' '}
            — {item.note}
            <br />
            This policy warning does not remove or alter the blockchain proof or ranking.
          </div>
        ))}

        <div className="proof-actions">
          {!creativeAllowed && (
            <Button onClick={() => setCreativeAllowed(true)}>REVEAL HASH-VERIFIED CREATIVE</Button>
          )}
          <Button
            onClick={() => void verifyServiceControl('bridge')}
            disabled={ownership === 'loading' || !bridgeSession}
          >
            {ownership === 'loading' ? 'VERIFYING OVER TOR…' : 'VERIFY ONION DELEGATION'}
          </Button>
          {bridgeSession && ownership === 'observed' && (
            <Button onClick={() => void verifyServiceControl('bridge', true)}>
              REFRESH DELEGATION OVER TOR
            </Button>
          )}
          {bridgeSession && (
            <Button
              onClick={() => void fetchCreativeOverBridge()}
              disabled={contentState === 'loading'}
            >
              FETCH CREATIVE OVER TOR BRIDGE
            </Button>
          )}
          <Button
            onClick={() => void verifyServiceControl('direct')}
            disabled={ownership === 'loading'}
          >
            DIRECT ONION FETCH (EXPLICIT FALLBACK)
          </Button>
        </div>

        {!bridgeSession && (
          <div className="warning">
            No paired bridge is available in this tab. Pair one in Advertiser Studio, or use the
            explicit direct fallback only in an onion-capable browser.
          </div>
        )}

        {manifest && (
          <article className="manifest-preview">
            <p className="eyebrow">HASH-VERIFIED CREATIVE</p>
            {manifest.banner && <SafeCreativeImage bytes={manifest.banner} kind="banner" alt="" />}
            <div className="manifest-title">
              {manifest.icon && <SafeCreativeImage bytes={manifest.icon} kind="icon" alt="" />}
              <h3>{manifest.title}</h3>
            </div>
            <p>{manifest.summary}</p>
            {manifest.description && <p>{manifest.description}</p>}
            {hasBidiControls(manifest) && (
              <div className="warning">
                Creative text contains Unicode direction controls. Text is isolated as plaintext;
                compare the onion identity and proof bytes independently.
              </div>
            )}
            <div style={{ marginTop: 12 }}>
              {manifest.tags.map((tag) => (
                <span className="tag" key={tag}>
                  #{tag}
                </span>
              ))}
            </div>
          </article>
        )}

        <dl className="proof-bytes">
          <dt>Onion identity public key</dt>
          <dd>
            <code>{onionKey}</code>
            <button
              className="text-button"
              style={{ fontSize: 10, marginLeft: 8 }}
              onClick={() => handleCopy(onionKey, 'onion')}
            >
              {copiedField === 'onion' ? '✓ COPIED' : 'COPY'}
            </button>
          </dd>
          <dt>Manifest SHA-256</dt>
          <dd>
            <code>{hash}</code>
            <button
              className="text-button"
              style={{ fontSize: 10, marginLeft: 8 }}
              onClick={() => handleCopy(hash, 'hash')}
            >
              {copiedField === 'hash' ? '✓ COPIED' : 'COPY'}
            </button>
          </dd>
          <dt>Latest chain position</dt>
          <dd>
            height {entry.latest_position.height}, tx {entry.latest_position.tx_index}, output{' '}
            {entry.latest_position.output_index}
          </dd>
          <dt>Contributions</dt>
          <dd>{entry.contribution_count}</dd>
          <dt>Block-hash quorum</dt>
          <dd>
            {agreeingSources.length > 0
              ? agreeingSources.join(', ')
              : 'Source identities unavailable in cached snapshot'}
          </dd>
        </dl>

        <div className="warning">
          These facts prove a qualifying burn and ad-key signature. They do not prove safety,
          legality, operator identity, or content quality.
        </div>
      </section>
    </div>
  );
}

function Evidence({
  label,
  state,
  detail,
  stateClass = 'default',
}: {
  label: string;
  state: string;
  detail: string;
  stateClass?: 'verified' | 'warning' | 'default';
}) {
  return (
    <div className="evidence-card">
      <span className="label">{label}</span>
      <strong
        style={{
          color:
            stateClass === 'verified'
              ? 'var(--acid)'
              : stateClass === 'warning'
                ? 'var(--crimson)'
                : 'var(--cyan)',
        }}
      >
        {state}
      </strong>
      <small>{detail}</small>
    </div>
  );
}

function hex(bytes: number[]): string {
  return bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
function short(value: string): string {
  return `${value.slice(0, 10)}…${value.slice(-10)}`;
}
function hexBytes(value: string): Uint8Array {
  if (value.length % 2 || !/^[0-9a-f]+$/.test(value))
    throw new Error('Bridge returned invalid hex');
  return Uint8Array.from(value.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16));
}
async function fetchDirectDelegation(hostname: string): Promise<Uint8Array> {
  const response = await fetch(`http://${hostname}/.well-known/ono/v1/delegation.cbor`, {
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    headers: { accept: 'application/cbor' },
  });
  if (!response.ok) throw new Error(`Onion service returned HTTP ${response.status}`);
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > 1_024) throw new Error('Delegation exceeds 1 KiB');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > 1_024) throw new Error('Delegation exceeds 1 KiB');
  return bytes;
}

function formatAge(timestamp: number): string {
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function hasBidiControls(manifest: ManifestValue): boolean {
  const text = [manifest.title, manifest.summary, manifest.description, ...manifest.tags].join('');
  return /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(text);
}
