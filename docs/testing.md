# Testing strategy

Tests are part of the protocol contract. Fixtures use generated Signet/regtest identities
and coins; never production onion addresses or secrets.

## Protocol tests

- Golden vectors for every payload field, signature domain, valid output script, onion v3
  derivation, canonical manifest, and delegation document.
- Boundary matrices at activation, every scope boundary, both slots, one block before/after,
  overlapping scopes, and future epochs.
- Negative vectors for every wrong length/value/network/version/flag/signature/epoch/slot,
  multiple recognized outputs, noncanonical CBOR, malformed scripts, overflow, and media
  limit.
- Ranking vectors cover repeated burns, ties at each key, creative selection, deduplication,
  unavailable manifests, and reorg removal.
- Property tests for parser totality, encode/decode round trips, ordering transitivity,
  checked sums, and arbitrary block/script bytes. Fuzz native parsers continuously.
- Cross-language test: Rust native and packaged WASM consume identical vectors and emit
  byte-identical normalized JSON/results.

## Chain/source tests

Use deterministic header/block fixtures plus regtest integration to cover difficulty and
linkage checks, bad Merkle roots, equivocating providers, timeout/oversize responses,
2-of-3 selection, quorum loss/recovery, checkpoint mismatch, deep/shallow reorgs, overlap
deduplication, cancellation, and atomic cache updates.

MSW simulates gateway/Esplora failures. No CI test depends on public endpoints.

## Transaction and wallet tests

- Golden PSBT v0 and finalized transactions for supported script types.
- Primary/replacement/cancel shared inputs, locktime, replaceability, fee deltas, dust,
  exact burn, output allowlists, and worst-case review totals.
- Mutation tests alter every reviewed field after signing and must be rejected.
- Mock wallet adapters cover absent/rejected/partial/corrupt responses and capability gaps.
- Bitcoin Core regtest validates mempool replacement and height locks. Scenario tests cover
  primary confirmation, replacement confirmation, cancel confirmation, missed window,
  reorg, restart, and conflicting external spend.

`pnpm test:regtest` runs the external-node scenarios against Bitcoin Core 30+. They fund an
ephemeral descriptor wallet, sign fee-ordered transactions sharing confirmed inputs, and prove
primary, BIP125 replacement, and height-locked cancel confirmations. They also restart bridge
state from SQLite, reject a stale burn after its exact trigger height, halt bundles after a
confirmed external shared-input spend, invalidate a confirming block, and exercise explicit reorg
recovery. CI installs the official Core 30.3 Linux archive only after checking its pinned SHA-256.
Local operators may put any Core 30+ `bitcoind` and `bitcoin-cli` on `PATH`; all node and wallet
state is confined to a temporary regtest directory and removed after the run.

## Bridge and infrastructure tests

Test loopback binding, origin pairing/revocation, CSRF, capability guessing, CORS preflight,
body limits, fixed Tor paths, redirect rejection, SSRF attempts, SQLite permissions,
restart-safe scheduling, duplicate broadcasts, and redacted logs. Gateway tests ensure no
ad-list endpoint or persistent advertisement state appears.

Native infrastructure tests additionally bind requested header/block hashes to parsed Core bytes,
check Merkle roots and exact CORS origins, exercise Core UTXO amount/confirmation conversion, and
verify traversal-safe content paths plus idempotent atomic persistence.

## UI tests

- Testing Library for behavior and accessible names, not implementation structure.
- Storybook stories for the state matrix in `design.md`, automated a11y checks, and local
  deterministic Playwright screenshots.
- End-to-end explorer cold scan, privacy/visual consent, reveal/verification, quorum loss,
  offline cache, reorg, and all advertiser flow branches.
- Keyboard-only, 200% zoom, narrow viewport, forced colors where practical, RTL fixture,
  and `prefers-reduced-motion`.
- First-class Firefox ESR/Tor Browser-compatible suite and Chromium suite.

## Performance budgets

On reference desktop hardware and an eight-block fixture: worker parsing/ranking should
finish within 2 seconds after bytes arrive, main-thread tasks remain below 50 ms, and scan
memory remains below 256 MiB. Initial compressed JS excluding WASM/fonts should target
250 KiB; WASM target 500 KiB. Budgets are regression gates after baseline measurement,
not reasons to weaken verification.

Gateway admission has a deterministic HTTP-boundary test that saturates the token bucket and
concurrency semaphore and asserts retryable `429`/`503` responses. For deployed load evidence,
run `pnpm test:gateway-load -- URL [REQUESTS=1000] [CONCURRENCY=32]` against a read endpoint.
The harness accepts successful and deliberately shed responses, fails on unexpected statuses or
transport errors above 1%, and enforces a 750 ms p95 response budget. Override the two operational
budgets with `ONO_LOAD_FAILURE_PERCENT` and `ONO_LOAD_P95_MS`; archive its JSON output with the
release evidence. Exercise the gateway through the deployment proxy as well as directly so proxy
and application limits are both covered.

## CI gates

Every change runs formatting, lint, typecheck, unit, native/WASM vectors, audit, and build.
PRs touching UI run browser/a11y/screenshots. Protocol, wallet, bridge, or source changes run
regtest/integration/fuzz-smoke jobs. Release candidates run the full matrix, dependency and
license scan, SBOM/provenance checks, reproducibility comparison, and signed-artifact smoke.

Mainnet creator release additionally requires the documented independent security review
with critical/high findings resolved and a continuous Signet soak with exercised recovery
paths. The soak duration and evidence are recorded in a release ADR; minimum target is 30
days and 100 complete bundles across all scopes.

The checked-in Playwright smoke suite runs the production build in Chromium and Firefox. It
asserts keyboard entry to main content, the advertiser route, PWA registration and manifest,
reduced-motion behavior, and absence of cookies while Bitcoin transports are deterministically
stubbed. Run it with `pnpm test:e2e` after installing both Playwright browsers.

The opt-in `ONO_LIVE_E2E=1 pnpm exec playwright test tests/e2e/live.spec.ts --project chromium`
smoke uses the shipped runtime configuration and confirms two public Signet sources establish
quorum without an advertisement index. It is intentionally excluded from deterministic CI and
must never be used as a substitute for local cryptographic verification tests.

The checked-in Storybook catalog covers scanning, verified-empty, frozen, reorganization, shared
button/status/warning states, empty advertiser Studio in both writing directions, sanitized and
rejected creative media, and animated PSBT QR transport. `pnpm storybook` opens the local catalog;
`pnpm build:storybook` performs the telemetry-disabled static compile used by CI. The a11y addon is
configured to treat violations as errors when component tests are run, while the production-shell
Playwright suite remains the automated axe gate in this repository.
