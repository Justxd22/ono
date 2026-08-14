# Security and privacy

## Security claims

ONO can establish that a syntactically valid record committed sats in a qualifying block,
was signed by an ad key, and—when separately observed over Tor—that the onion service
published a delegation authorizing that key. It cannot establish operator identity,
legality, safety, content quality, availability, or intent.

## Threat actors

- malicious advertisers and creative authors;
- compromised or equivocating Bitcoin/content endpoints;
- malicious wallets, extensions, local sites, or bridge clients;
- network observers correlating Bitcoin, clearnet, and Tor requests;
- supply-chain attackers and compromised release/config signing keys;
- miners censoring, delaying, or unexpectedly including replacements;
- users accidentally spending asset-bearing UTXOs or misunderstanding irreversibility.

## Mandatory controls

### Bitcoin verification

- Require 2-of-3 provider hash agreement and locally verify headers from pinned activation
  checkpoints: linkage, encoded target, proof of work, and network difficulty rules.
- Verify raw block hash and Merkle root locally. Bound header gaps, response sizes, parse
  work, retries, and concurrent requests.
- Freeze on lost quorum. Never select “fastest source wins.” Persist the last verified
  chain atomically and handle reorgs before displaying new rank.
- Ship checkpoint hashes through reviewed build updates. A checkpoint is an explicit trust
  anchor; document and test its rotation.

### Untrusted record/content parsing

- Exact lengths, definite canonical CBOR, no unknown v1 manifest keys, checked arithmetic,
  and no lossy decoding before signature/hash validation.
- Decode PNG/WebP in an isolated worker or browser primitive, reject animation, malformed
  chunks, dimensions above 2048×2048, decoded pixel memory above 16 MiB, and encoded limits.
- Re-encode uploaded images to strip metadata. Serve all content with `nosniff`, restrictive
  CSP, no inline execution, and never insert creative as HTML.
- Normalize authored text to NFC. Display bidi-control and confusable warnings; use
  `unicode-bidi: plaintext`/isolation so creative cannot spoof surrounding UI.

### Browser isolation

Recommended CSP: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'
blob: data:; connect-src 'self'` plus only the explicitly configured source/store/loopback
origins; `object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'self';
frame-ancestors 'none'; worker-src 'self' blob:`. Production must avoid `unsafe-eval` and
remote code. Use Trusted Types where supported.

Provider/store requests carry no referrer, credentials, or user identifiers. Batch slot
requests consistently to reduce rank-interest leakage. No automatic onion fetches.

### Transaction safety

- Exact typed burn acknowledgement and semantic revalidation after wallet signing.
- Confirmed ordinary UTXOs only for automatic selection. Taproot/possible asset-bearing
  inputs are manual with explicit risk acknowledgement.
- Enforce fee-rate and absolute-fee caps, output allowlists, dust rules, correct network,
  locktime/sequences, and shared-input conflict relationships.
- Cancellation is best effort. UI must not imply a refund is guaranteed.

### Onion and key safety

- Never handle the onion identity secret. Fetch delegation only from the exact v3 hostname
  and fixed path through an isolated Tor circuit, with no redirects, cookies, auth, or
  cross-origin subrequests.
- Delegation cache expires after 24 hours. Removal/key omission marks revoked for current
  presentation but does not rewrite historical blockchain evidence.
- Encrypt exported ad-key bundles with Argon2id 64 MiB/3 passes and XChaCha20-Poly1305,
  authenticated versioned metadata, unique salt/nonce, secret memory handling, and a user-
  verified backup. Do not place plaintext keys in logs, URL state, clipboard by default,
  IndexedDB, SQLite, crash dumps, or QR screenshots.

### Bridge

- Loopback only, random port, strong explicit pairing, exact-origin allowlist, per-request
  authorization and anti-CSRF, small JSON/body limits, and method/path allowlists.
- Reject DNS names resolving outside intended boundaries where relevant; Tor methods accept
  only validated `.onion` hostnames. Disable redirects.
- SQLite and configuration files mode 0600; redacted structured logging, bounded retention,
  no raw manifests/transactions in routine logs.

### Signed policy and releases

- Registry/safety documents use prehashed Minisign with compiled key pins, sequence, expiry,
  trusted-comment verification, rollback protection, and offline recovery keys. Safety policy
  only warns/collapses; registry failure freezes rather than silently falling back.
- Release artifacts include SBOM and checksums, Minisign signatures, and cosign provenance.
  Protect CI permissions, pin third-party actions by commit, and use reproducible builds.

## Privacy modes

Privacy mode makes no creative-store or onion-service requests. It still contacts chosen
Bitcoin sources, so it does not provide network anonymity. Visual mode may reveal the set
of current manifest hashes to stores. Individual onion verification reveals interest to
the onion service through Tor and to the local Tor client. The UI states these facts before
each class of request.

Public UTXO lookup links the entered address to the chosen Esplora provider and client IP.
The bridge/Core path is recommended for sensitive creation. Bitcoin transactions remain
globally public and can link funding history, change, timing, and repeated onion keys.

## Abuse and safety lists

A valid burn may advertise harmful or illegal material. Official signed lists can attach
reason-coded warnings and default-collapse creative. Users can disable or replace lists.
Rows retain rank, amount, and inspectable proof. The interface provides no clickable onion
navigation until creative is explicitly revealed, and always shows the destination in full
before copy/open.

## Incident posture

On consensus/parser, transaction-loss, signing-key, or update-chain compromise: disable
affected creation/broadcast paths through a signed feature gate, preserve read-only local
verification where safe, publish an advisory and hashes, rotate only documented keys, and
never silently rewrite protocol evidence.
