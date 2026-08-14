import { useEffect, useMemo, useState } from 'react';
import { Button, Panel, StatusDot } from '@ono/ui';
import { boardForScope, useScanner, type BoardEntry, type SafetyEntry } from './useScanner';
import { Studio } from './Studio';
import { ProofDialog } from './ProofDialog';
import { clearAllLocalData, loadPreference, savePreference } from './db';
import { ParityDialog } from './ParityDialog';

type Scope = 'Hourly' | 'Daily' | 'Weekly' | 'Monthly';
const scopes: Scope[] = ['Hourly', 'Daily', 'Weekly', 'Monthly'];
const scopeKeys = {
  Hourly: 'hourly',
  Daily: 'daily',
  Weekly: 'weekly',
  Monthly: 'monthly',
} as const;
const scopePeriods = { hourly: 6, daily: 144, weekly: 1_008, monthly: 4_320 } as const;

export function App() {
  const [scope, setScope] = useState<Scope>('Weekly');
  const [studio, setStudio] = useState(false);
  const [privacy, setPrivacy] = useState(true);
  const [selected, setSelected] = useState<BoardEntry>();
  const [identityFilter, setIdentityFilter] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [viewHistorical, setViewHistorical] = useState(false);
  const [showParity, setShowParity] = useState(false);
  const scanner = useScanner();
  const live =
    scanner.status === 'ready'
      ? scanner
      : scanner.status === 'frozen'
        ? scanner.previous
        : scanner.previous;
  const scopeKey = scopeKeys[scope];
  const currentBoard = useMemo(() => (live ? boardForScope(live, scopeKey) : []), [live, scopeKey]);
  const historical = scanner.historical;
  const historyMatches =
    historical.status === 'ready' && historical.scope === scopeKey && viewHistorical;
  const board = viewHistorical ? (historyMatches ? historical.board : []) : currentBoard;
  const filteredBoard = useMemo(() => {
    const query = identityFilter.trim().toLowerCase();
    return query ? board.filter((entry) => hex(entry.onion_key).includes(query)) : board;
  }, [board, identityFilter]);
  const visibleBoard = showAll ? filteredBoard : filteredBoard.slice(0, 50);
  const rows = visibleBoard.map((entry) =>
    presentEntry(entry, live?.snapshot.tip.height ?? 0, live?.safetyEntries ?? []),
  );
  const epoch = historyMatches ? historical.epoch : live?.snapshot.epochs[scopeKey];
  const evidenceSnapshot = historyMatches ? historical.snapshot : live?.snapshot;

  useEffect(() => {
    void loadPreference('creative-mode').then((value) => {
      if (value === 'visual') setPrivacy(false);
    });
  }, []);

  function togglePrivacy() {
    setPrivacy((current) => {
      const next = !current;
      void savePreference('creative-mode', next ? 'private' : 'visual');
      return next;
    });
  }

  async function clearLocalData() {
    if (
      !window.confirm(
        'Delete all ONO drafts, cached proofs, preferences, and rollback floors from this browser?',
      )
    )
      return;
    await clearAllLocalData();
    window.location.reload();
  }

  return (
    <div className="app-shell" id="top">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="ONO home">
          <span className="brand-mark" aria-hidden="true">
            ◖◉◗
          </span>
          <span>ONO</span>
        </a>
        <div className="network">
          <StatusDot
            state={
              scanner.status === 'frozen'
                ? 'warning'
                : scanner.status === 'ready'
                  ? 'verified'
                  : 'scanning'
            }
          />
          <span>{live?.snapshot.network.toUpperCase() ?? 'CONNECTING'}</span>
          <span className="muted">
            {scanner.status === 'ready'
              ? 'QUORUM VERIFIED'
              : scanner.status === 'frozen'
                ? 'QUORUM LOST'
                : 'SCANNING'}
          </span>
        </div>
        <nav aria-label="Primary">
          <Button className={!studio ? 'active' : ''} onClick={() => setStudio(false)}>
            OBSERVE
          </Button>
          <Button className={studio ? 'active' : ''} onClick={() => setStudio(true)}>
            ADVERTISE
          </Button>
        </nav>
      </header>

      <main id="main" tabIndex={-1}>
        {studio ? (
          <Studio epochs={live?.snapshot.epochs} contentStores={live?.contentStores ?? []} />
        ) : (
          <>
            <section className="hero">
              <p className="eyebrow">
                <span className="pulse" /> BITCOIN-BACKED ADVERTISING OBSERVATORY
              </p>
              <h1>
                The burn is
                <br />
                <span>the signal.</span>
              </h1>
              <p className="lede">
                No accounts. No curator. Your browser reconstructs the board from qualifying Bitcoin
                blocks.
              </p>
              <div className="warning">
                Burn ranks advertising spend. It does not prove safety, legality, legitimacy, or
                ownership.
              </div>
              {scanner.status === 'frozen' && (
                <div className="warning">
                  <strong>VERIFICATION FROZEN.</strong> {scanner.error}
                  {scanner.previous
                    ? ' Showing the last verified snapshot.'
                    : ' No board is displayed.'}
                </div>
              )}
              {scanner.status === 'ready' && scanner.chainTransition === 'reorg' && (
                <div className="warning">
                  <strong>CHAIN REORGANIZATION OBSERVED.</strong> Orphaned observations were removed
                  and every board was recomputed from the new verified slot blocks.
                </div>
              )}
            </section>

            <div className="scope-tabs" role="tablist" aria-label="Advertisement scope">
              {scopes.map((item) => (
                <button
                  role="tab"
                  aria-selected={scope === item}
                  key={item}
                  onClick={() => {
                    setScope(item);
                    setShowAll(false);
                    setViewHistorical(false);
                  }}
                >
                  {item}
                  <small>
                    {item === 'Hourly'
                      ? '6'
                      : item === 'Daily'
                        ? '144'
                        : item === 'Weekly'
                          ? '1,008'
                          : '4,320'}{' '}
                    blocks
                  </small>
                </button>
              ))}
            </div>

            <Panel className="scan-rail">
              <div>
                <span className="label">
                  {historyMatches ? 'HISTORICAL EPOCH' : 'CURRENT EPOCH'}
                </span>
                <strong>{epoch === undefined ? '—' : `#${epoch.toLocaleString()}`}</strong>
              </div>
              <div className="scan-track">
                <i />
                <span>
                  {scanner.status === 'loading'
                    ? scanner.phase.toUpperCase()
                    : `${live?.snapshot.blocks.length ?? 0} / ${live?.snapshot.requestedHeights.length ?? 0} SLOT BLOCKS VERIFIED`}
                </span>
              </div>
              <div>
                <span className="label">CHAIN TIP</span>
                <strong>{live ? `#${live.snapshot.tip.height.toLocaleString()}` : '—'}</strong>
              </div>
              <div>
                <span className="label">CREATIVE</span>
                <button className="text-button" onClick={togglePrivacy}>
                  {privacy ? 'PRIVACY MODE' : 'VISUAL MODE'}
                </button>
              </div>
              <div>
                <span className="label">VERIFIED</span>
                <strong>{live ? new Date(live.verifiedAt).toLocaleTimeString() : '—'}</strong>
              </div>
            </Panel>

            <section className="board-heading">
              <div>
                <p className="eyebrow">LIVE BOARD / {scope.toUpperCase()}</p>
                <h2>Observed burns</h2>
              </div>
              <div className="history-actions">
                <p>Sorted by exact sats burned in this epoch</p>
                {viewHistorical ? (
                  <Button onClick={() => setViewHistorical(false)}>RETURN TO CURRENT EPOCH</Button>
                ) : (
                  <Button
                    disabled={!live || scanner.historical.status === 'loading'}
                    onClick={() => {
                      if (!live) return;
                      const previous = live.snapshot.epochs[scopeKey] - scopePeriods[scopeKey];
                      setViewHistorical(true);
                      void scanner.scanPrevious(scopeKey, previous);
                    }}
                  >
                    {scanner.historical.status === 'loading'
                      ? 'VERIFYING PREVIOUS EPOCH…'
                      : 'LOAD PREVIOUS EPOCH'}
                  </Button>
                )}
              </div>
            </section>
            {viewHistorical && scanner.historical.status === 'loading' && (
              <div className="warning">
                Fetching and locally verifying the previous epoch slots.
              </div>
            )}
            {viewHistorical && scanner.historical.status === 'error' && (
              <div className="warning">
                <strong>HISTORICAL SCAN FAILED.</strong> {scanner.historical.error}
              </div>
            )}
            <div className="board-tools">
              <label>
                <span className="label">FILTER ONION IDENTITY KEY</span>
                <input
                  value={identityFilter}
                  onChange={(event) => setIdentityFilter(event.target.value)}
                  placeholder="lowercase hex prefix"
                  spellCheck={false}
                  inputMode="text"
                />
              </label>
              <span className="label">
                SHOWING {rows.length.toLocaleString()} OF {filteredBoard.length.toLocaleString()}
              </span>
            </div>
            <div className="podium">
              {rows.slice(0, 3).map((row, index) => (
                <Panel className={`rank-card rank-${index + 1}`} key={row.key}>
                  <span className="rank">0{index + 1}</span>
                  <div className="identicon">{privacy ? '▒' : '◉'}</div>
                  <h3>{row.key}</h3>
                  <p>
                    {row.burn.toLocaleString()} <small>SATS</small>
                  </p>
                  <span className={`badge ${row.status.toLowerCase()}`}>{row.status}</span>
                </Panel>
              ))}
            </div>
            <Panel className="table-panel">
              <div className="table-head">
                <span>RANK / SERVICE</span>
                <span>BURN</span>
                <span>EVIDENCE</span>
              </div>
              {rows.map((row, index) => (
                <article className="row" key={row.key}>
                  <span className="row-rank">{String(index + 1).padStart(2, '0')}</span>
                  <span className="mini-identicon">▒</span>
                  <div>
                    <strong>{row.key}</strong>
                    <small>IDENTITY {row.key}</small>
                  </div>
                  <div className="burn">
                    {row.burn.toLocaleString()}
                    <small>SATS</small>
                  </div>
                  <div className="evidence">
                    <span className={`badge ${row.status.toLowerCase()}`}>{row.status}</span>
                    {row.safety.length > 0 && <small>SAFETY LIST WARNING</small>}
                    <small>{row.confirmations} CONFIRMATIONS</small>
                  </div>
                  <button
                    className="proof"
                    aria-label={`View proof for ${row.key}`}
                    onClick={() => setSelected(visibleBoard[index])}
                  >
                    VIEW PROOF →
                  </button>
                </article>
              ))}
              {scanner.status === 'loading' && (
                <div className="board-state">
                  <span className="pulse" /> {scanner.phase}
                </div>
              )}
              {scanner.status !== 'loading' && rows.length === 0 && (
                <div className="board-state">
                  No valid ONO records were found in the {viewHistorical ? 'historical' : 'current'}{' '}
                  {scope.toLowerCase()} slots.
                </div>
              )}
              {!showAll && filteredBoard.length > 50 && (
                <div className="board-state">
                  <Button onClick={() => setShowAll(true)}>
                    SHOW ALL {filteredBoard.length.toLocaleString()} LOCALLY VERIFIED ROWS
                  </Button>
                </div>
              )}
            </Panel>
          </>
        )}
      </main>
      {selected && live && (
        <ProofDialog
          entry={selected}
          tip={evidenceSnapshot?.tip.height ?? live.snapshot.tip.height}
          stores={live.contentStores}
          allowCreative={
            !privacy &&
            !safetyForEntry(selected, live.safetyEntries).some(
              (item) => item.severity === 'critical',
            )
          }
          safety={safetyForEntry(selected, live.safetyEntries)}
          agreeingSources={
            evidenceSnapshot?.blocks.find(
              (block) => block.height === selected.latest_position.height,
            )?.agreeingSourceIds ?? []
          }
          onClose={() => setSelected(undefined)}
        />
      )}
      {showParity && <ParityDialog onClose={() => setShowParity(false)} />}
      <footer>
        <span>ONO / ONION NETWORK OBSERVATORY</span>
        <span>NO TELEMETRY · VERIFY, DON'T TRUST</span>
        <span>AGPL-3.0</span>
        <button className="text-button" onClick={() => setShowParity(true)}>
          RUN PROTOCOL SELF-TEST
        </button>
        <button className="text-button" onClick={() => void clearLocalData()}>
          CLEAR LOCAL DATA
        </button>
      </footer>
    </div>
  );
}

function presentEntry(entry: BoardEntry, tip: number, safetyEntries: SafetyEntry[]) {
  const fullKey = entry.onion_key.map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const confirmations = Math.max(1, tip - entry.latest_position.height + 1);
  return {
    key: `${fullKey.slice(0, 8)}…${fullKey.slice(-8)}`,
    burn: entry.total_burn_sats,
    confirmations,
    status: confirmations >= 6 ? 'FINAL' : 'PROVISIONAL',
    safety: safetyForEntry(entry, safetyEntries),
  };
}

function safetyForEntry(entry: BoardEntry, safetyEntries: SafetyEntry[]): SafetyEntry[] {
  const onionKey = entry.onion_key.map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const manifestHash = entry.manifest_hash
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return safetyEntries.filter(
    (item) => item.onionKey === onionKey || item.manifestHash === manifestHash,
  );
}

function hex(bytes: number[]): string {
  return bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
