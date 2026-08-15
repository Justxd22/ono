import { useEffect, useState } from 'react';
import { Button } from '@ono/ui';
import init, { currentSlots, parseBlock, rankObservations } from './ono-wasm/ono_wasm';
import vectors from './parity-v1.json';
import blockVector from './block-parity-v1.json';
import { SafeCreativeImage } from './SafeCreativeImage';

interface SlotResult {
  epoch_start?: number;
  heights: number[];
}

export function ParityDialog({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<'running' | 'passed' | 'failed'>('running');
  const [detail, setDetail] = useState('Initializing the packaged Rust/WASM protocol core…');

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        await init();
        for (const vector of vectors) {
          const result = currentSlots(
            vector.networkByte,
            vector.scopeByte,
            vector.tip,
          ) as SlotResult;
          const epoch = result.epoch_start ?? null;
          if (epoch !== vector.epochStart || !equalNumbers(result.heights, vector.heights)) {
            throw new Error(`${vector.network}/${vector.scope} did not match the shared vector`);
          }
        }
        const observations = parseBlock(
          blockVector.networkByte,
          blockVector.height,
          hexBytes(blockVector.rawBlockHex),
        ) as unknown[];
        if (observations.length !== blockVector.expectedObservations)
          throw new Error('Signed raw-block observation count did not match the shared vector');
        const board = rankObservations(observations) as Array<{
          onion_key: ArrayLike<number>;
          total_burn_sats: bigint;
          earliest_position: { tx_index: number };
          latest_position: { tx_index: number };
          manifest_hash: ArrayLike<number>;
          ad_key: ArrayLike<number>;
          contribution_count: number;
        }>;
        if (board.length !== blockVector.expectedBoard.length)
          throw new Error('Signed raw-block ranking length did not match the shared vector');
        board.forEach((entry, index) => {
          const expected = blockVector.expectedBoard[index];
          if (!expected) throw new Error('Signed raw-block ranking has an unexpected row');
          const comparisons: Array<[string, boolean]> = [
            ['onion key', hex(entry.onion_key) === expected.onionKeyHex],
            ['burn total', entry.total_burn_sats === BigInt(expected.totalBurnSats)],
            ['earliest position', entry.earliest_position.tx_index === expected.earliestTxIndex],
            ['latest position', entry.latest_position.tx_index === expected.latestTxIndex],
            ['manifest hash', hex(entry.manifest_hash) === expected.manifestHashHex],
            ['ad key', hex(entry.ad_key) === expected.adKeyHex],
            ['contribution count', entry.contribution_count === expected.contributionCount],
          ];
          const mismatch = comparisons.find(([, matches]) => !matches);
          if (mismatch)
            throw new Error(`Signed raw-block ${mismatch[0]} did not match the native vector`);
        });
        if (active) {
          setState('passed');
          setDetail(
            `${vectors.length} timing vectors and 1 signed block/ranking vector matched native Rust exactly.`,
          );
        }
      } catch (cause) {
        if (active) {
          setState('failed');
          setDetail(cause instanceof Error ? cause.message : String(cause));
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="proof-dialog parity-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="parity-title"
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose();
        }}
      >
        <header>
          <div>
            <p className="eyebrow">LOCAL PROTOCOL DIAGNOSTIC</p>
            <h2 id="parity-title">Native/WASM parity</h2>
          </div>
          <Button autoFocus onClick={onClose} aria-label="Close diagnostic">
            CLOSE ×
          </Button>
        </header>

        <div
          className="evidence-card"
          style={{
            margin: '20px 0',
            borderColor: state === 'passed' ? 'var(--acid)' : state === 'failed' ? 'var(--crimson)' : 'var(--cyan)',
          }}
        >
          <span className="label">PACKAGED WASM CORE STATUS</span>
          <strong
            style={{
              color: state === 'passed' ? 'var(--acid)' : state === 'failed' ? 'var(--crimson)' : 'var(--cyan)',
            }}
          >
            {state === 'passed' ? '✓ VERIFIED PARITY' : state === 'failed' ? '✕ PARITY FAILED' : '● RUNNING SELF-TEST…'}
          </strong>
          <small>{detail}</small>
        </div>

        <div
          className="media-self-test"
          style={{
            background: 'var(--raised)',
            padding: '14px 18px',
            border: '1px solid var(--line)',
            clipPath: 'polygon(4px 0, 100% 0, 100% calc(100% - 4px), calc(100% - 4px) 100%, 0 100%, 0 4px)',
          }}
        >
          <SafeCreativeImage bytes={testPixel()} kind="icon" alt="Creative isolation test pixel" />
          <small style={{ color: 'var(--muted)', fontFamily: 'var(--font-mono)', fontSize: 11 }}>
            Creative isolation pipeline: Browser decode → bounded canvas (2048px / 16 MiB max) → metadata-free blob
          </small>
        </div>

        <p style={{ color: 'var(--muted)', fontSize: 13, lineHeight: 1.6, marginTop: 16 }}>
          This self-test performs no network requests beyond loading the same-origin WASM asset. It
          compares protocol timing and ranking output against deterministic vectors also executed by native Rust tests.
        </p>
      </section>
    </div>
  );
}

function equalNumbers(left: number[], right: number[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function hexBytes(value: string): Uint8Array {
  return Uint8Array.from(value.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16));
}

function hex(value: ArrayLike<number>): string {
  return Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function testPixel(): Uint8Array {
  const binary = atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  );
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
