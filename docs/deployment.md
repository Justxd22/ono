# Deployment

ONO ships vendor-neutral static and OCI artifacts. The official clearnet and onion sites
serve the same immutable web bundle; only signed/same-origin runtime configuration differs.

## Components

1. Static PWA behind Caddy or nginx.
2. `ono gateway` connected read-only to Bitcoin Core 30+ for raw chain reads, with a narrowly
   authorized broadcast RPC path.
3. `ono content-store` for hash-addressed canonical manifests.
4. Tor onion service fronting the same static origin and optional infrastructure paths.
5. Optional user-local `ono bridge`; never deploy it as a public service.

The service worker caches only the same-origin application shell and static assets. It excludes
`ono-runtime.json` and every `/ono/v1/` infrastructure request, so policy, chain, content, and
broadcast responses are never silently served from its cache. Offline navigation may display the
last IndexedDB-verified board, visibly frozen until source quorum returns.

Docker Compose is the reference single-host deployment, but images cannot assume a cloud
vendor. Persist Core data and content separately. Run processes unprivileged, read-only
root filesystem where practical, capability drop, resource/body limits, and explicit
egress rules.

## Runtime config

`/ono-runtime.json` selects mainnet/Signet UI, official source/store endpoints, signed
registry keys, feature gates, and build identity. Cache it briefly; cache hash-addressed
assets immutably. Mainnet activation constants are compiled into protocol code and cannot
be overridden here.

Registry public keys and offline recovery keys must be added to `apps/web/src/policyKeys.ts`
in a reviewed release; runtime `keyIds` can only select from that compiled set. Sign the exact
canonical JSON bytes using current prehashed Minisign (algorithm `ED`) and publish the detached
`.minisig` separately. Never publish a legacy `Ed` policy signature. Increase `sequence` for
every change, keep validity windows short enough for incident response, overlap key rotations,
and test recovery signatures before deployment.

The advertiser mainnet creator flag defaults false. It may become true only in a signed
release after both security-review and Signet-soak evidence are linked from the release
notes. Observation may remain enabled at activation even if creation is disabled.

Once the configured network reaches activation, runtime config must include
`headerCheckpoint` with `height` equal to the compiled activation height, the exact
lowercase 80-byte `headerHex`, and the containing difficulty period's
`epochBoundaryHeight`/`epochBoundaryHeaderHex`. The browser first matches the checkpoint
against source quorum, then the Rust/WASM core verifies every subsequent header's linkage,
difficulty, target, and proof of work. Missing or mismatched checkpoint data freezes the
last verified view.

## Bitcoin Core

- Use Core 30+ and verify configured relay policy accepts v1 value-bearing OP_RETURN.
- Gateway credentials are local secrets with only required RPC permissions/network access.
- The gateway independently validates requested block hashes and outbound ONO transaction
  semantics. It does not expose generic RPC.
- Header and block bytes returned by Core are parsed and rebound to the requested hash; blocks
  must also have a valid Merkle root. Broadcast succeeds only when Core returns the locally
  computed transaction ID. CORS configuration accepts exact HTTPS or loopback origins only.
- Monitor aggregate availability/resource saturation without client identifiers, queried
  onion keys, manifest hashes, or raw request logging.

## Onion service

Keep onion keys outside images and backups encrypted. The application never sees them.
Use a dedicated service, restrictive filesystem permissions, and documented key backup/
rotation. Serve a strict CSP and identical content hashes to clearnet. Avoid redirects
between clearnet and onion because they create correlation and break explicit privacy choice.

## Content retention

PUT is gated by one-confirmed on-chain commitment and ad-key challenge. Store exact bytes
by lowercase SHA-256, verify on every ingest, and periodically scrub. Retain inactive blobs
for at least 90 days; publish capacity/eviction policy. Deletion from the store never alters
the observable proof and must return an ordinary not-found response without tracking.

The reference store uses a mode-0700 data directory, unpredictable create-new temporary names,
file synchronization, and atomic rename. Reads recheck both the filename hash and canonical CBOR
before returning immutable content with an ETag. Corruption fails closed instead of serving bytes.
At every startup it also scrubs all regular files in the content root. Exact hash-addressed,
canonical manifests remain in place; partial writes, unsafe filenames, hash mismatches, and
noncanonical blobs move into the mode-0700 `.quarantine` directory with collision-resistant names.
The startup report states the verified and quarantined counts and the recovery location. Scrubbing
does not delete quarantined material; operators inspect and remove it according to incident policy.

Capacity eviction is off by default. Operators may set `--max-bytes` on `ono content-store`; the
store then removes least-recently-read blobs only after `--minimum-retention-days` (default and
hard floor: 90 days) has elapsed. Successful GETs refresh the inactivity timestamp. Enforcement
runs after startup scrubbing, never touches `.quarantine`, and prints the exact blob/byte count plus
an explicit warning that removal is not recoverable from that store. Replication/backups remain the
operator's responsibility.

## Release procedure

1. Green full release matrix and resolved security gate.
2. Build twice in isolated environments and compare reproducible outputs.
3. Generate CycloneDX/SPDX SBOM, checksums, Minisign signatures, and cosign provenance.
4. Publish images by digest and static archive; never mutable-only tags.
5. Deploy Signet/canary, run smoke tests, then roll official endpoints.
6. Publish exact build hash, runtime-config sequence, checkpoint set, migrations, and rollback.

Rollback serves a previously signed compatible build/config. Never roll protocol semantics
back across activation. Database migrations require tested backups; static deployment
rollback cannot silently reuse an incompatible IndexedDB schema.

## Backups and disaster recovery

Back up onion service keys, signing keys (offline where applicable), content blobs/metadata,
and minimal infrastructure config. The gateway has no ad index to back up; Core can be
rebuilt. Quarterly restore drills verify content hashes and key access. Compromise response
follows `security-privacy.md` and uses an offline recovery signing key.
