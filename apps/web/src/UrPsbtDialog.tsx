import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Button } from '@ono/ui';
import { createUrPsbtEncoder, UrPsbtDecoder } from './urPsbt';

type Mode =
  | { kind: 'export'; psbt: Uint8Array }
  | { kind: 'import'; onDecoded: (psbt: Uint8Array) => Promise<void> };

export function UrPsbtDialog({
  role,
  mode,
  onClose,
}: {
  role: string;
  mode: Mode;
  onClose: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const decoder = useMemo(() => new UrPsbtDecoder(), []);
  const encoder = useMemo(
    () => (mode.kind === 'export' ? createUrPsbtEncoder(mode.psbt) : undefined),
    [mode],
  );
  const [frame, setFrame] = useState(() => encoder?.nextPart() ?? '');
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!encoder || paused) return;
    const timer = window.setInterval(() => setFrame(encoder.nextPart()), 200);
    return () => window.clearInterval(timer);
  }, [encoder, paused]);

  useEffect(() => {
    if (!canvas.current || !frame) return;
    void QRCode.toCanvas(canvas.current, frame.toUpperCase(), {
      errorCorrectionLevel: 'L',
      margin: 2,
      width: 340,
      color: { dark: '#080811', light: '#ffffff' },
    }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
  }, [frame]);

  async function receiveFrame() {
    setError('');
    try {
      const result = decoder.receive(frame);
      setProgress(result.progress);
      if (result.psbt && mode.kind === 'import') {
        setBusy(true);
        await mode.onDecoded(result.psbt);
        onClose();
      } else {
        setFrame('');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  function handleCopyFrame() {
    void navigator.clipboard.writeText(frame);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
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
        className="proof-dialog ur-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ur-title"
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose();
        }}
      >
        <header>
          <div>
            <p className="eyebrow">AIR-GAPPED WALLET TRANSPORT</p>
            <h2 id="ur-title">
              {mode.kind === 'export' ? 'Export' : 'Import'} {role} PSBT
            </h2>
          </div>
          <Button autoFocus onClick={onClose} aria-label="Close transport dialog">
            CLOSE ×
          </Button>
        </header>

        {mode.kind === 'export' ? (
          <div className="ur-export">
            <canvas ref={canvas} aria-label={`Animated crypto-psbt QR for ${role}`} />
            <p>
              <strong style={{ color: 'var(--cyan)' }}>UR:CRYPTO-PSBT</strong> · {encoder?.partCount ?? 0} source fragments · 5 FPS
            </p>
            <p className="muted">
              Keep the scanner aimed at this animated code. Fountain frames repeat with redundancy, so frame ordering
              and dropped camera frames do not disrupt reconstruction.
            </p>
            <div className="key-actions">
              <Button onClick={() => setPaused((value) => !value)}>
                {paused ? '▶ RESUME ANIMATION' : '⏸ PAUSE ANIMATION'}
              </Button>
              <Button onClick={handleCopyFrame}>
                {copied ? '✓ FRAME COPIED' : 'COPY CURRENT FRAME'}
              </Button>
            </div>
            <details style={{ marginTop: 12 }}>
              <summary style={{ cursor: 'pointer', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--muted)' }}>
                VIEW CURRENT FRAME TEXT
              </summary>
              <code>{frame}</code>
            </details>
          </div>
        ) : (
          <div className="ur-import">
            <p>
              Scan frames with an offline wallet companion or QR scanner, then paste each decoded{' '}
              <code>ur:crypto-psbt</code> frame here. No camera permission or network request is
              used.
            </p>
            <label>
              <span className="label">UR:CRYPTO-PSBT FRAME TEXT</span>
              <textarea
                value={frame}
                onChange={(event) => setFrame(event.target.value)}
                rows={5}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="ur:crypto-psbt/..."
              />
            </label>
            <progress max={1} value={progress} style={{ height: 8, marginTop: 8 }} />
            <small style={{ color: 'var(--cyan)', fontFamily: 'var(--font-mono)' }}>
              {Math.round(progress * 100)}% reconstructed
            </small>
            <Button
              disabled={busy || !frame.trim()}
              onClick={() => void receiveFrame()}
              style={{ marginTop: 14 }}
            >
              {busy ? 'VERIFYING SEMANTICS…' : 'SUBMIT FRAME'}
            </Button>
          </div>
        )}
        {error && (
          <div className="warning" role="alert">
            {error}
          </div>
        )}
      </section>
    </div>
  );
}
