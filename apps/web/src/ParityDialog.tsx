import { useEffect, useState } from 'react';
import { Button } from '@ono/ui';
import init, { currentSlots } from './ono-wasm/ono_wasm';
import vectors from './parity-v1.json';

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
        if (active) {
          setState('passed');
          setDetail(`${vectors.length} shared native/WASM vectors matched exactly.`);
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
          <Button autoFocus onClick={onClose}>
            CLOSE ×
          </Button>
        </header>
        <div className="evidence-card">
          <span className="label">PACKAGED WASM CORE</span>
          <strong>{state.toUpperCase()}</strong>
          <small>{detail}</small>
        </div>
        <p>
          This self-test performs no network requests beyond loading the same-origin WASM asset. It
          compares protocol timing output against vectors also executed by native Rust tests.
        </p>
      </section>
    </div>
  );
}

function equalNumbers(left: number[], right: number[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
