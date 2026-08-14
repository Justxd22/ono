# Interface contracts

These logical interfaces are normative; concrete language syntax may adapt while keeping
semantics and error classes stable.

## Protocol core

```ts
type Network = 'mainnet' | 'signet' | 'regtest';
type Scope = 'hourly' | 'daily' | 'weekly' | 'monthly';
type ChainPosition = { height: number; txIndex: number; outputIndex: number };

interface OnoProtocol {
  currentSlots(network: Network, scope: Scope, tip: number): number[];
  parseBlock(network: Network, rawBlock: Uint8Array): ParseResult;
  rank(scope: Scope, epochStart: number, observations: Observation[]): Board;
  encodeManifest(input: ManifestInput): Uint8Array;
  verifyManifest(expectedHash: Bytes32, bytes: Uint8Array): Manifest;
  encodeRecord(unsigned: UnsignedRecord, adSecret: SecretHandle): Bytes196;
  verifyDelegation(onionKey: Bytes32, bytes: Uint8Array, atHeight: number): Delegation;
}
```

Errors are typed as `Malformed`, `Unsupported`, `InvalidSignature`, `WrongNetwork`,
`WrongEpoch`, `WrongSlot`, `ValueMismatch`, `BelowMinimum`, `NonCanonical`, `Overflow`,
or `ResourceLimit`. No parser panics or returns partially trusted objects.

## Bitcoin source

```ts
interface BitcoinSource {
  readonly id: string;
  readonly privacy: 'public' | 'local';
  capabilities(): Promise<{ rawBlock: boolean; headers: boolean; broadcast: boolean }>;
  tip(signal?: AbortSignal): Promise<{ height: number; hash: Hex32 }>;
  blockHash(height: number, signal?: AbortSignal): Promise<Hex32>;
  rawHeader(hash: Hex32, signal?: AbortSignal): Promise<Uint8Array>;
  rawBlock(hash: Hex32, signal?: AbortSignal): Promise<Uint8Array>;
  broadcast(rawTx: Uint8Array, signal?: AbortSignal): Promise<Txid>;
}
```

Adapters normalize official Core-backed gateway, mempool.space Esplora, Blockstream
Esplora, and loopback bridge responses. Each request has a timeout, byte ceiling,
content-type check, cancellation signal, and structured provider diagnostic.

The coordinator requires two independent configured sources to agree on each accepted
hash. Built-in production defaults contain three sources; user overrides are visibly
untrusted configuration. Agreement does not replace local header, proof-of-work,
difficulty-transition, linkage, raw-block hash, and Merkle-root verification.

## Official raw-chain gateway

Versioned prefix: `/ono/v1/bitcoin/{network}`.

| Method/path                  | Result                                              |
| ---------------------------- | --------------------------------------------------- |
| `GET /tip`                   | `{height, hash}`                                    |
| `GET /block-height/{height}` | plain canonical block hash                          |
| `GET /header/{hash}`         | raw 80-byte header                                  |
| `GET /block/{hash}`          | raw Bitcoin block                                   |
| `POST /tx`                   | txid after standardness and ONO-aware policy checks |

Responses use strict CORS for the official origins, immutable caching for hash-addressed
objects, short caching for tips/heights, bounded bodies, rate limits, and no user-level
analytics logs. `POST /tx` accepts only a raw signed transaction of bounded size. It
rejects a candidate ONO transaction whose encoded burn/output/timing semantics disagree;
it never signs or edits transactions. Admission is one global token bucket plus a global
in-flight cap, not a per-client identity table. Rate exhaustion returns `429`; concurrency
exhaustion returns `503`; both include `Retry-After`.

## Content endpoints

Onion origin:

```text
GET /.well-known/ono/content/{lowercase-sha256-hex}
GET /.well-known/ono/v1/delegation.cbor
```

Official clearnet store:

```text
GET  /ono/v1/content/{lowercase-sha256-hex}
PUT  /ono/v1/content/{lowercase-sha256-hex}
```

GET returns exact canonical bytes with `application/cbor`, `nosniff`, a byte limit, and
content-addressed immutable caching. PUT accepts exact bytes only after the store verifies
their hash and a one-confirmation ONO record committing to that hash. Upload authorization
is a signed challenge by the record's ad key; it prevents arbitrary quota theft but does
not change protocol validity. Inactive content is retained at least 90 days.

The upload signature is Ed25519 over
`SHA256("ONO content upload v1\\0" || manifest_hash || txid_internal_bytes)`. The store re-parses
the confirmed transaction, obtains the committed hash and ad key from its valid ONO record, and
verifies this signature before an atomic write. Clients never send the ad secret.

## Browser wallet boundary

Xverse, Leather, and UniSat adapters each implement their provider's `signPsbt` contract
rather than sharing an assumed response shape. Requests name reviewed input indexes, select
Signet where supported, and explicitly disable broadcast. Provider responses must decode as
bounded PSBT bytes. Rust extracts a transaction only when the PSBT contains final input
scripts/witnesses, then matches every transaction field against the exact reviewed PSBT. The
portable file path remains available when an extension cannot finalize the input type.

Portable QR transport uses multipart Blockchain Commons `ur:crypto-psbt` with a CBOR byte-string
payload and fountain coding. The browser bounds encoded PSBTs to 100,000 bytes, individual frame
text to 4,096 characters, and each decoder session to 4,096 submitted frames. Decoded signed PSBTs
enter the same native extraction and reviewed-transaction validation boundary as wallet results.

## Delegation document

Canonical CBOR top-level map:

```text
{ v: 1, onion_key: bstr(32), valid_from: uint,
  valid_until: uint, ad_keys: [bstr(32), ...] }
```

There are one to three distinct ad keys. `valid_until > valid_from` and the span is at
most 12,960 blocks; 4,320 blocks is recommended. The onion key must equal the hostname's
derived key. The document is authoritative because it is fetched from the onion origin
over an isolated Tor circuit, not because it carries an onion-key signature. Observation
records include fetch time, chain height, endpoint, document hash, and status. Removal or
key omission on a later fetch marks the earlier authorization revoked from that observation
forward; historical on-chain signatures remain valid.

## Loopback bridge RPC

The bridge listens on random loopback port(s), never `0.0.0.0`, and uses an explicit
pairing ceremony. Each paired origin receives a revocable random capability stored by the
browser; every mutation requires that capability, exact allowed `Origin`, JSON content
type, and anti-CSRF nonce. Methods are allowlisted:

- `status`, `bitcoin.tip`, `bitcoin.blockHash`, `bitcoin.header`, `bitcoin.block`;
- `bitcoin.utxos` for explicitly supplied payment addresses;
- `tor.fetchDelegation`, `tor.fetchContent` with `.onion` and fixed-path restrictions;
- `bundle.schedule`, `bundle.list`, `bundle.cancel`, `bundle.broadcastNow`, `bundle.recover`;
- `events.tail` with redacted structured events.

It never exposes arbitrary HTTP proxying, filesystem paths, shell execution, wallet RPC,
private keys, or arbitrary Bitcoin Core methods. `bundle.schedule` accepts the reviewed PSBT
and its fully signed raw transaction. The bridge independently revalidates every field before
persistence; an identical retry returns the existing schedule.

On confirmation the scheduler persists Core's confirming block hash. It periodically checks that
header's canonical-chain confirmation count even after the transaction has reached the
Confirmed state. A non-positive count atomically moves the schedule to Reorged, clears the stale
block hash, and appends a redacted audit event. Conflicting schedules remain halted pending an
explicit operator review; they are never all released automatically after a reorganization.
`bundle.recover` accepts exactly one Halted or Reorged schedule ID. It asks Core whether that
transaction is confirmed or in the mempool and restores the corresponding monitor state. If Core
does not know it, recovery returns it to Scheduled only after every shared input is still unspent
on the canonical chain. Any conflicted or canonically spent transaction fails closed.

## Runtime configuration and registries

The static application loads same-origin `/ono-runtime.json`, containing network, feature
gates, bootstrap endpoints, and public signing-key IDs. Public keys themselves are pinned in
release source; mutable runtime configuration can only select known IDs. Production builds
reject mainnet activation overrides.

Optional endpoint and safety references contain `documentUrl`, `signatureUrl`, and `keyIds`.
The referenced canonical JSON has exactly `{v, kind, sequence, issuedAt, expiresAt, payload}`;
times are Unix seconds and all numbers are safe non-negative integers. Object keys are sorted
recursively with no insignificant whitespace before signing. Detached signatures use modern
Minisign `ED` packets: Ed25519 over BLAKE2b-512 of the canonical bytes, plus verification of
the trusted-comment signature. Legacy `Ed` data signatures are rejected. Clients enforce
HTTPS/same-origin transport, byte limits, expiry, a five-minute future-time tolerance, known
key IDs, and the highest accepted sequence persisted in IndexedDB. A configured registry
failure freezes the board; it never silently falls back to bootstrap endpoints.

Endpoint payloads contain two to eight typed Bitcoin sources and up to eight content stores.
IDs are unique lowercase tokens and URLs are HTTPS or same-origin without credentials or
fragments. User-pinned endpoints are kept separate and never represented as official.

Safety entries identify onion public key or manifest hash, severity, reason code, short
plain-text note, and expiry. Exactly one lowercase 32-byte target is required and expired
entries are ignored. They can warn/collapse creative only; the raw proof and rank remain.
