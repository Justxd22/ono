# Product specification

## Purpose

ONO makes paid onion-service advertisements independently observable. An operator burns
Bitcoin in a precisely timed, signed transaction; anyone can reconstruct the current
boards from raw blocks and content-addressed manifests without trusting an advertisement
indexer.

The product is deliberately an **observatory**, not a trust directory. A higher position
means only that more valid sats were burned in the current scope.

## Audiences and jobs

### Explorer

An explorer wants to open a static application, scan the four current epochs, understand
verification progress, compare burns, reveal selected creative with an explicit privacy
choice, and independently verify the evidence behind any row.

### Advertiser

An onion operator wants to create a bounded manifest, prove that an ad signing key is
authorized by the service without exposing the onion identity secret, select scope and
exact burn, construct a safe three-transaction slot bundle, sign externally, publish the
content, and monitor confirmation.

### Operator

The official operator wants to serve identical static builds over clearnet and onion,
provide non-indexing raw-chain and content infrastructure, sign releases/configuration,
and run the service without behavioral telemetry.

## Product surfaces

### Observatory

- Four independent current-epoch tabs: hourly, daily, weekly, monthly.
- Scan progress, source quorum, verified tip, provisional/final state, and stale/reorg
  state are always visible.
- Each board sums valid current-epoch burns per onion identity, shows the top 50 initially,
  and permits showing all locally found rows.
- The top three receive stronger visual hierarchy, never an endorsement badge.
- A detail view exposes transaction IDs, heights, confirmation state, total sats, manifest
  hash, signature result, delegation observation, source agreement, and raw record bytes.
- Previous epochs load only on explicit request.

### Advertiser studio

- A guided state machine covers keys, delegation, manifest, funding, scope/slot, exact
  burn, review, external signing, publication, broadcast/scheduling, and monitoring.
- It supports direct wallets (Xverse, Leather, UniSat) where compatible and portable PSBT
  v0 via Base64, file, and animated `ur:psbt` QR.
- It never takes custody of wallet or onion identity keys.
- Every transaction review repeats the exact burn, fees, destination/change, timing,
  replacement relationship, and worst credible loss.

## Product policies

- No hosted advertisement index, search API, accounts, comments, votes, or analytics.
- One broad category and at most five tags are descriptive filters, not moderation labels.
- Protocol-valid records remain auditable. Optional signed safety lists may warn and
  collapse content but MUST NOT delete proof or alter ranking.
- The client asks once whether verified creative may be fetched. Tor Browser defaults to
  privacy mode. Privacy mode uses deterministic local identicons until individual reveal.
- Missing, unsafe, or unavailable creative does not remove an otherwise valid burn.
- ONO does not discover or promote alternative ONO deployments. Users may explicitly pin
  infrastructure; an official signed registry only rotates official/preset endpoints.

## Success criteria

The v1 launch is successful when:

1. A cold browser can reconstruct all current boards by fetching no more than eight
   distinct slot blocks plus the required header material.
2. The same deterministic fixture produces byte-identical parsing and ranking in native
   Rust and browser WASM.
3. A user can generate, sign externally, cancel if necessary, broadcast, and observe a
   Signet advertisement without surrendering a wallet or onion identity secret.
4. Loss of source quorum freezes the last verified board and produces an unmistakable,
   non-color-only warning.
5. Official builds make no unprompted onion, telemetry, remote-font, or remote-script
   requests.
6. Keyboard-only and reduced-motion journeys work in Tor Browser/Firefox ESR and Chromium.

## Explicit non-goals

- Judging legality, quality, uptime, ownership, honesty, or safety.
- Making Sybil attacks impossible; burn only prices repeated visibility.
- Guaranteed miner inclusion in a chosen slot.
- Real-time full-chain search, arbitrary historical analytics, or mempool ranking.
- Hosting arbitrary HTML, SVG, scripts, video, or external creative assets.
- Concealing the public relationship among on-chain records that reuse an onion identity.
