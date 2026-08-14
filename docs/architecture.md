# Architecture

## System shape

```text
Bitcoin Core / Esplora providers
          │ raw headers + raw blocks
          ▼
 source adapters ── 2-of-3 agreement ── local header/PoW/Merkle verification
          │
          ▼
 Rust protocol core compiled to WASM in a Web Worker
          │ verified observations + deterministic rankings
          ▼
 React observatory ─── IndexedDB cache
          │                    │
          ├─ hash-only content stores (explicit creative consent)
          └─ optional loopback bridge (Core, Arti/SOCKS, scheduling, broadcast)
```

There is no advertisement-index service. The official gateway is stateless with respect
to advertisements: it exposes raw Bitcoin material and burn-aware broadcast validation,
not precomputed ONO rows.

## Workspace boundaries

- `crates/ono-protocol`: no network or UI I/O. Owns constants, CBOR, record parsing,
  onion derivation, delegation parsing, signature checks, validity, aggregation, ranking,
  and golden vectors.
- `crates/ono-wasm`: thin serialization-safe bindings, cancellation hooks, and browser
  worker entry points. No divergent business logic.
- `crates/ono-cli`: the `ono` native binary and infrastructure modes.
- `packages/source-adapters`: provider transport and normalization behind `BitcoinSource`.
- `packages/wallets`: capability-detected direct-wallet and portable-PSBT adapters.
- `packages/ui`: accessible primitives and ONO visual tokens.
- `apps/web`: routes, orchestration, consent, persistence, PWA shell, and runtime config.

Dependencies point inward: UI and adapters depend on protocol bindings/interfaces;
protocol code never imports browser, provider, wallet, or framework code.

## Browser data flow

1. Load signed/pinned runtime configuration and built-in activation checkpoints.
2. Query source tips and establish 2-of-3 block-hash agreement.
3. Extend the locally verified header chain from the activation checkpoint to quorum tip.
4. Compute up to eight current slot heights and fetch raw blocks from agreeing sources.
5. Verify block hashes and Merkle roots, then pass raw blocks to the WASM worker.
6. Parse, validate, aggregate, rank, and atomically commit a board snapshot to IndexedDB.
7. Render proofs first. Fetch manifests only according to the creative privacy choice.
8. Fetch onion delegations only on explicit detail/verification actions.

On cancellation, route change, source failure, or reorg, generation IDs prevent stale
worker results from overwriting newer state.

## Persistence

IndexedDB stores versioned public data: atomic board snapshots (including their verified
header proof), a 32-entry raw-block cache with oldest-first eviction, manifests by hash,
advertiser drafts, signed-policy rollback floors, content-consent choice, and delegation
observations with a 24-hour timestamp. Hash-addressed bytes are cryptographically reverified
when read. It stores no wallet secrets or onion secret keys. “Clear local data” deletes all
stores, Cache Storage entries, and service-worker registrations.

The bridge stores only paired origins, signed transaction bundles, public manifest blobs,
schedules, and redacted events in a mode-0600 SQLite database. Secret ad-key bundles are
separate encrypted files and are never accepted over bridge RPC.

## Trust boundaries

- Source data becomes trusted only after quorum plus local cryptographic/consensus checks.
- Content becomes displayable only after byte hash, canonical manifest, media, and limits
  validate locally.
- Onion service control is an observation only after a successful Tor-authenticated fetch
  of a valid delegation document; clearnet alone cannot establish it.
- Wallets sign only a reviewed PSBT/transaction bundle. Returned signatures are re-parsed
  and matched against the reviewed transaction semantics before use.
- Signed endpoint and safety registries are optional policy inputs, never protocol truth.

## Availability and degradation

Cached verified snapshots remain readable offline and are visibly timestamped. Without
source quorum, new rankings freeze. Without creative stores, proof rows still work. Without
the bridge, public sources, direct wallets, and manual PSBT/broadcast remain usable. Without
Tor, delegation is “ownership unverified,” never failed or implicitly trusted.
