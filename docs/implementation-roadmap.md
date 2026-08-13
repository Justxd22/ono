# Implementation roadmap

Work packets are dependency ordered. A coding agent takes one packet, reads its referenced
documents, implements acceptance criteria, and leaves the workspace green. Parallel work
is permitted only where dependencies no longer overlap.

## Phase 0 — contracts and repository

### P0.1 Documentation baseline — complete

Deliver repository contracts, normative specifications, design, risks, and ADRs. Cross-link
constants and ensure no unresolved product choice blocks scaffolding.

### P0.2 Workspace scaffold

Create pinned pnpm/Cargo workspaces, root scripts, formatter/linter configs, devcontainer,
CI skeleton, license full text, dependency policy, and placeholder packages. Acceptance:
clean install; hello-world native/WASM/web builds; all root quality commands execute.

## Phase 1 — canonical protocol

### P1.1 Primitive formats

Implement network/scope constants, activation-relative epochs/slots, onion v3 encoding,
record encode/strict parse/signature, manifest/delegation canonical CBOR, typed errors, and
golden/negative/property tests in `ono-protocol`.

### P1.2 Block validity and ranking

Parse raw blocks, bind output value, validate positions, deduplicate, aggregate, order,
select creative, and handle checked overflow/reorg snapshots. Acceptance: full protocol
vectors and fuzz-smoke pass without panics.

### P1.3 WASM worker

Expose thin bindings, structured clone-safe types, cancellation/generation handling, and
native/WASM parity runner. Acceptance: byte-identical vector results in supported browsers.

## Phase 2 — independent explorer

### P2.1 Sources and header chain

Implement official/Esplora adapters, 2-of-3 coordinator, pinned checkpoints, header PoW/
difficulty/linkage, raw-block/Merkle checks, aborts/limits, and fault diagnostics.

### P2.2 Persistence and scan engine

Version Dexie schemas, compute/deduplicate eight-slot set, atomic snapshots, bounded caches,
offline/frozen state, reorg rollback, and previous-epoch on-demand scan.

### P2.3 Observatory UI

Implement tokens, fonts, logo, routes, board/detail/proof views, source/privacy controls,
top three, filters, responsive cards, accessibility, i18n shell, and state stories.

### P2.4 Creative and delegation

Implement explicit privacy consent, hash fetch/validation, media isolation, identicons,
on-demand bridge/Tor delegation verification, 24-hour observations, and safety warnings.

## Phase 3 — advertiser tooling

### P3.1 Native key/content CLI

Implement `ono key`, `manifest`, `well-known`, and `verify`; encrypted bundle format and
secret handling; deterministic files suitable for onion hosting.

### P3.2 Transaction engine

Implement UTXO model, safe selection, exact burn record, three-conflict bundle, PSBT v0,
semantic review/finalization validation, fee caps, and regtest replacement scenarios.

### P3.3 Wallet adapters and studio

Build portable exports/imports and capability-isolated Xverse/Leather/UniSat adapters,
then the full resumable studio and mandatory acknowledgements.

### P3.4 Bridge and scheduler

Implement pairing, narrow RPC, Core/Tor transports, mode-0600 SQLite, restart-safe height
scheduler, conflict monitoring, and redacted event UI.

## Phase 4 — official infrastructure

### P4.1 Raw-chain gateway

Implement bounded Core-backed endpoints, burn-aware broadcast, caching/CORS/rate limits,
and statelessness tests proving no ad list/index exists.

### P4.2 Content store and signed policy

Implement one-confirmation/challenge upload, hash store/retention, signed endpoint registry,
safety-list warning model, sequence/expiry/rollback protection, and recovery keys.

### P4.3 Packaging and operations

OCI/static builds, Compose, Caddy/nginx examples, onion deployment, SBOM, signatures,
provenance, reproducibility, backups, restore and incident runbooks.

## Phase 5 — release gates

### P5.1 Signet alpha and soak

Operate end-to-end on Signet, exercise every scope and failure/recovery path, collect only
aggregate/manual evidence, and meet minimum 30 days/100 complete bundles unless a release
ADR strengthens the threshold.

### P5.2 Independent security review

Review protocol, Core/header verification, WASM boundary, transaction loss scenarios,
wallet adapters, bridge, Tor, content, supply chain, and deployment. Resolve all critical/
high findings and publish an appropriate report/advisory summary.

### P5.3 Mainnet observation and creator release

Enable observation at activation when safe. Enable mainnet creation only after P5.1 and
P5.2, with signed release evidence, user warnings, checkpoint validation, and rollback drill.

## Definition of done for every packet

- Normative behavior and threat assumptions understood; no duplicate protocol logic.
- Tests and fixtures cover success, boundary, malformed, cancellation, and degraded states.
- Relevant lint/type/build/integration jobs pass reproducibly.
- UI work includes accessibility and reduced-motion states.
- Docs, schemas, interfaces, and risk mitigations are updated in the same change.
- No telemetry, hidden network call, secret persistence, or mainnet-gate bypass introduced.
