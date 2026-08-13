import { useEffect, useMemo, useState } from 'react';
import { Button } from '@ono/ui';
import {
  fetchVerifiedManifest,
  HttpHashContentStore,
  type ManifestValue,
} from '@ono/source-adapters';
import init, { encodeOnion, verifyDelegation, verifyManifest } from './ono-wasm/ono_wasm';
import type { BoardEntry } from './useScanner';

let wasmReady: Promise<unknown> | undefined;

export function ProofDialog({
  entry,
  tip,
  stores,
  allowCreative,
  onClose,
}: {
  entry: BoardEntry;
  tip: number;
  stores: Array<{ id: string; url: string }>;
  allowCreative: boolean;
  onClose: () => void;
}) {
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
  const hash = useMemo(() => hex(entry.manifest_hash), [entry.manifest_hash]);
  const onionKey = useMemo(() => hex(entry.onion_key), [entry.onion_key]);
  const adKey = useMemo(() => hex(entry.ad_key), [entry.ad_key]);
  const confirmations = Math.max(1, tip - entry.latest_position.height + 1);

  useEffect(() => {
    if (!creativeAllowed) return;
    const controller = new AbortController();
    const run = async () => {
      setContentState('loading');
      try {
        wasmReady ??= init();
        await wasmReady;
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

  async function verifyServiceControl() {
    setOwnership('loading');
    setOwnershipDetail(
      'Requesting the exact onion well-known document; no redirects or credentials',
    );
    try {
      wasmReady ??= init();
      await wasmReady;
      const hostname = encodeOnion(new Uint8Array(entry.onion_key));
      const response = await fetch(`http://${hostname}/.well-known/ono/v1/delegation.cbor`, {
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        headers: { accept: 'application/cbor' },
      });
      if (!response.ok) throw new Error(`Onion service returned HTTP ${response.status}`);
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > 1_024)
        throw new Error('Delegation exceeds 1 KiB');
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > 1_024) throw new Error('Delegation exceeds 1 KiB');
      verifyDelegation(
        bytes,
        new Uint8Array(entry.onion_key),
        new Uint8Array(entry.ad_key),
        entry.latest_position.height,
      );
      setOwnership('observed');
      setOwnershipDetail(
        `Authorization observed from ${hostname} over this browser's network path`,
      );
    } catch (error) {
      setOwnership('failed');
      setOwnershipDetail(error instanceof Error ? error.message : String(error));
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
        className="proof-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="proof-title"
      >
        <header>
          <div>
            <p className="eyebrow">INDEPENDENT EVIDENCE</p>
            <h2 id="proof-title">Burn proof</h2>
          </div>
          <Button onClick={onClose}>CLOSE ×</Button>
        </header>
        <div className="evidence-grid">
          <Evidence
            label="BLOCKCHAIN RECORD"
            state="VERIFIED"
            detail={`${entry.total_burn_sats.toLocaleString()} sats · ${confirmations} confirmations`}
          />
          <Evidence label="AD SIGNATURE" state="VERIFIED" detail={`Ed25519 ${short(adKey)}`} />
          <Evidence
            label="CREATIVE"
            state={contentState.toUpperCase()}
            detail={
              contentState === 'private' ? 'Privacy mode: no content request made' : contentDetail
            }
          />
          <Evidence
            label="SERVICE CONTROL"
            state={ownership.toUpperCase()}
            detail={ownershipDetail}
          />
        </div>
        <div className="proof-actions">
          {!creativeAllowed && (
            <Button onClick={() => setCreativeAllowed(true)}>REVEAL HASH-VERIFIED CREATIVE</Button>
          )}
          <Button onClick={() => void verifyServiceControl()} disabled={ownership === 'loading'}>
            {ownership === 'loading' ? 'VERIFYING OVER TOR…' : 'VERIFY ONION DELEGATION'}
          </Button>
        </div>
        {manifest && (
          <article className="manifest-preview">
            <p className="eyebrow">HASH-VERIFIED CREATIVE</p>
            <h3>{manifest.title}</h3>
            <p>{manifest.summary}</p>
            <p>{manifest.description}</p>
            <div>
              {manifest.tags.map((tag) => (
                <span className="tag" key={tag}>
                  {tag}
                </span>
              ))}
            </div>
          </article>
        )}
        <dl className="proof-bytes">
          <dt>Onion identity public key</dt>
          <dd>{onionKey}</dd>
          <dt>Manifest SHA-256</dt>
          <dd>{hash}</dd>
          <dt>Latest chain position</dt>
          <dd>
            height {entry.latest_position.height}, tx {entry.latest_position.tx_index}, output{' '}
            {entry.latest_position.output_index}
          </dd>
          <dt>Contributions</dt>
          <dd>{entry.contribution_count}</dd>
        </dl>
        <div className="warning">
          These facts prove a qualifying burn and ad-key signature. They do not prove safety,
          legality, operator identity, or content quality.
        </div>
      </section>
    </div>
  );
}

function Evidence({ label, state, detail }: { label: string; state: string; detail: string }) {
  return (
    <div className="evidence-card">
      <span className="label">{label}</span>
      <strong>{state}</strong>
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
