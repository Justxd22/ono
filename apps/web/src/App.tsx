import { useEffect, useMemo, useState } from 'react';
import { Button, Panel, StatusDot } from '@ono/ui';
import { boardForScope, useScanner, type BoardEntry, type SafetyEntry } from './useScanner';
import { Studio } from './Studio';
import { ProofDialog } from './ProofDialog';
import { clearAllLocalData, loadPreference, savePreference } from './db';
import { ParityDialog } from './ParityDialog';
import { useTranslation } from 'react-i18next';
import { isAppLocale, type AppLocale } from './i18n';
import { Identicon } from './Identicon';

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
  const { t, i18n } = useTranslation();
  const [scope, setScope] = useState<Scope>('Weekly');
  const [studio, setStudio] = useState(false);
  const [privacy, setPrivacy] = useState(true);
  const [selected, setSelected] = useState<BoardEntry>();
  const [identityFilter, setIdentityFilter] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [viewHistorical, setViewHistorical] = useState(false);
  const [showParity, setShowParity] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string>();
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
    void loadPreference('locale').then((value) => {
      if (isAppLocale(value)) void i18n.changeLanguage(value);
    });
  }, []);

  useEffect(() => {
    const locale: AppLocale = i18n.language === 'ar' ? 'ar' : 'en';
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
    const skip = document.querySelector<HTMLElement>('.skip-link');
    if (skip) skip.textContent = t('skip');
  }, [i18n.language, t]);

  function changeLocale(locale: AppLocale) {
    void savePreference('locale', locale);
    void i18n.changeLanguage(locale);
  }

  function togglePrivacy() {
    setPrivacy((current) => {
      const next = !current;
      void savePreference('creative-mode', next ? 'private' : 'visual');
      return next;
    });
  }

  async function clearLocalData() {
    if (!window.confirm(t('clearConfirm'))) return;
    await clearAllLocalData();
    window.location.reload();
  }

  function handleCopy(text: string) {
    void navigator.clipboard.writeText(text);
    setCopiedKey(text);
    setTimeout(() => setCopiedKey((curr) => (curr === text ? undefined : curr)), 2000);
  }

  return (
    <div className="app-shell" id="top">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="ONO home">
          <img className="brand-mark" src="/brand/ono-mark-64.png" alt="ONO Logo" />
          <span className="brand-wordmark">ONO</span>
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
          <span>{live?.snapshot.network.toUpperCase() ?? t('connecting')}</span>
          <span className="muted">
            {scanner.status === 'ready'
              ? t('quorumVerified')
              : scanner.status === 'frozen'
                ? t('quorumLost')
                : t('scanning')}
          </span>
        </div>
        <label className="locale-picker">
          <span className="label">{t('locale')}</span>
          <select
            value={i18n.language === 'ar' ? 'ar' : 'en'}
            onChange={(event) => changeLocale(event.target.value as AppLocale)}
            aria-label={t('locale')}
          >
            <option value="en">EN</option>
            <option value="ar">العربية</option>
          </select>
        </label>
        <nav aria-label={t('primary')}>
          <Button className={!studio ? 'active' : ''} onClick={() => setStudio(false)}>
            {t('observe')}
          </Button>
          <Button className={studio ? 'active' : ''} onClick={() => setStudio(true)}>
            {t('advertise')}
          </Button>
        </nav>
      </header>

      <main id="main" tabIndex={-1}>
        {studio ? (
          <Studio
            epochs={scanner.status === 'ready' ? scanner.snapshot.epochs : undefined}
            contentStores={live?.contentStores ?? []}
          />
        ) : (
          <>
            <section className="hero">
              <div className="hero-content">
                <p className="eyebrow">
                  <span className="pulse" /> {t('heroEyebrow')}
                </p>
                <h1>
                  {t('heroLine1')}
                  <br />
                  <span>{t('heroLine2')}</span>
                </h1>
                <p className="lede">{t('heroLede')}</p>
                <div className="hero-badges">
                  <span className="hero-badge">
                    <span className="status-dot status-dot--verified" /> 2-OF-3 QUORUM
                  </span>
                  <span className="hero-badge">BOUNDED 8-SLOT SCAN</span>
                  <span className="hero-badge">ZERO AD INDEXERS</span>
                </div>
                <div className="warning">{t('burnWarning')}</div>
                {scanner.status === 'frozen' && (
                  <div className="warning">
                    <strong>{t('verificationFrozen')}</strong> {scanner.error}
                    {scanner.previous ? ` ${t('lastSnapshot')}` : ` ${t('noBoard')}`}
                  </div>
                )}
                {scanner.status === 'ready' && scanner.chainTransition === 'reorg' && (
                  <div className="warning">
                    <strong>{t('reorgObserved')}</strong> {t('reorgDetail')}
                  </div>
                )}
              </div>
              <aside className="hero-telemetry-visual" aria-hidden="true">
                <div className="hero-visual-frame">
                  <img
                    className="hero-radar-img"
                    src="/brand/hero-signal.jpg"
                    alt=""
                    width={340}
                    height={340}
                  />
                  <div className="hero-visual-overlay">
                    <div className="radar-header">
                      <span className="label" style={{ color: 'var(--cyan)' }}>RADAR // ACTIVE</span>
                      <span className="status-dot status-dot--scanning" />
                    </div>
                    <div className="radar-footer">
                      <span className="code" style={{ fontSize: 10, color: 'var(--muted)' }}>
                        SLOT: MAX 8 BLKS
                      </span>
                      <span className="code" style={{ fontSize: 10, color: 'var(--ember)' }}>
                        SIGNAL: OPTIMAL
                      </span>
                    </div>
                  </div>
                </div>
              </aside>
            </section>

            <div className="scope-tabs" role="tablist" aria-label={t('scopeLabel')}>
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
                  {t(scopeKeys[item])}
                  <small>
                    {item === 'Hourly'
                      ? '6'
                      : item === 'Daily'
                        ? '144'
                        : item === 'Weekly'
                          ? '1,008'
                          : '4,320'}{' '}
                    {t('blocks')}
                  </small>
                </button>
              ))}
            </div>

            <Panel className="scan-rail">
              <div>
                <span className="label">
                  {historyMatches ? t('historicalEpoch') : t('currentEpoch')}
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
                <span className="label">{t('chainTip')}</span>
                <strong>{live ? `#${live.snapshot.tip.height.toLocaleString()}` : '—'}</strong>
              </div>
              <div>
                <span className="label">{t('creative')}</span>
                <button className="text-button" onClick={togglePrivacy}>
                  {privacy ? t('privacyMode') : t('visualMode')}
                </button>
              </div>
              <div>
                <span className="label">{t('verified')}</span>
                <strong>{live ? new Date(live.verifiedAt).toLocaleTimeString() : '—'}</strong>
              </div>
            </Panel>

            <section className="board-heading">
              <div>
                <p className="eyebrow">
                  {t('liveBoard')} / {t(scopeKey)}
                </p>
                <h2>{t('observedBurns')}</h2>
              </div>
              <div className="history-actions">
                <p>{t('sortedBurns')}</p>
                {viewHistorical ? (
                  <Button onClick={() => setViewHistorical(false)}>{t('returnCurrent')}</Button>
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
                      ? t('verifyPrevious')
                      : t('loadPrevious')}
                  </Button>
                )}
              </div>
            </section>

            {viewHistorical && scanner.historical.status === 'loading' && (
              <div className="warning">{t('fetchingPrevious')}</div>
            )}
            {viewHistorical && scanner.historical.status === 'error' && (
              <div className="warning">
                <strong>{t('historicalFailed')}</strong> {scanner.historical.error}
              </div>
            )}

            <div className="board-tools">
              <label>
                <span className="label">{t('filterIdentity')}</span>
                <input
                  value={identityFilter}
                  onChange={(event) => setIdentityFilter(event.target.value)}
                  placeholder={t('filterPlaceholder')}
                  spellCheck={false}
                  inputMode="text"
                />
              </label>
              <span className="label">
                {t('showing', {
                  shown: rows.length.toLocaleString(),
                  total: filteredBoard.length.toLocaleString(),
                })}
              </span>
            </div>

            <div className="podium">
              {rows.slice(0, 3).map((row, index) => (
                <Panel className={`rank-card rank-${index + 1}`} key={row.fullKey}>
                  <span className="rank">0{index + 1}</span>
                  <div className="identicon">
                    <Identicon bytes={row.rawKey} size={48} />
                  </div>
                  <h3>{row.key}</h3>
                  <p>
                    {row.burn.toLocaleString()} <small>{t('sats')}</small>
                  </p>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 'auto' }}>
                    <span className={`badge ${row.status.toLowerCase()}`}>{row.status}</span>
                    <button
                      className="text-button"
                      style={{ fontSize: 11, marginLeft: 'auto' }}
                      onClick={() => handleCopy(row.fullKey)}
                    >
                      {copiedKey === row.fullKey ? '✓ COPIED' : 'COPY KEY'}
                    </button>
                  </div>
                </Panel>
              ))}
            </div>

            <Panel className="table-panel">
              <div className="table-head">
                <span>{t('rankService')}</span>
                <span>{t('burn')}</span>
                <span>{t('evidence')}</span>
              </div>
              {rows.map((row, index) => (
                <article className="row" key={row.fullKey}>
                  <span className="row-rank">{String(index + 1).padStart(2, '0')}</span>
                  <Identicon bytes={row.rawKey} size={32} />
                  <div>
                    <strong>{row.key}</strong>
                    <small>
                      {t('identity')} {row.key}{' '}
                      <button
                        className="text-button"
                        style={{ fontSize: 10, display: 'inline', marginLeft: 6 }}
                        onClick={() => handleCopy(row.fullKey)}
                      >
                        {copiedKey === row.fullKey ? '✓' : 'copy'}
                      </button>
                    </small>
                  </div>
                  <div className="burn">
                    {row.burn.toLocaleString()}
                    <small>{t('sats')}</small>
                  </div>
                  <div className="evidence">
                    <span className={`badge ${row.status.toLowerCase()}`}>
                      {t(row.status.toLowerCase())}
                    </span>
                    {row.safety.length > 0 && <small>{t('safetyWarning')}</small>}
                    <small>{t('confirmations', { count: row.confirmations })}</small>
                  </div>
                  <button
                    className="proof"
                    aria-label={t('viewProof', { key: row.key })}
                    onClick={() => setSelected(visibleBoard[index])}
                  >
                    {t('viewProofAction')}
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
                  {t('emptyBoard', {
                    period: t(viewHistorical ? 'historical' : 'current'),
                    scope: t(scopeKey),
                  })}
                </div>
              )}
              {!showAll && filteredBoard.length > 50 && (
                <div className="board-state">
                  <Button onClick={() => setShowAll(true)}>
                    {t('showAll', { count: filteredBoard.length.toLocaleString() })}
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
        <span>{t('noTelemetry')}</span>
        <span>AGPL-3.0</span>
        <button className="text-button" onClick={() => setShowParity(true)}>
          {t('selfTest')}
        </button>
        <button className="text-button" onClick={() => void clearLocalData()}>
          {t('clearData')}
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
    fullKey,
    rawKey: entry.onion_key,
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
