# ONO protocol v1

This document is normative. Integers are unsigned and big-endian. Byte offsets are
zero-based and half-open. Bitcoin transaction and block serialization follow Bitcoin
Core consensus encoding; only the ONO payload uses the encoding below.

## Networks and activation

| Network         | Network byte |          Activation height | Timing                   |
| --------------- | -----------: | -------------------------: | ------------------------ |
| Bitcoin mainnet |       `0x00` |                    980,640 | production periods       |
| Bitcoin Signet  |       `0x01` |                    324,000 | production periods       |
| Regtest         |       `0x02` | configured in test runtime | accelerated test periods |

Records below activation are invalid. A record's network byte MUST match the chain being
evaluated. Testnet is not supported by v1.

## Scopes, epochs, and eligible slots

| Scope   | Scope byte | Period (blocks) |
| ------- | ---------: | --------------: |
| Hourly  |     `0x00` |               6 |
| Daily   |     `0x01` |             144 |
| Weekly  |     `0x02` |           1,008 |
| Monthly |     `0x03` |           4,320 |

For activation height `A`, period `P`, and chain height `H >= A`:

```text
epoch_start(H) = A + floor((H - A) / P) * P
```

The two valid confirmation slots for that epoch are `epoch_start + 1` and
`epoch_start + 2`. The boundary block itself is not a slot. A record MUST contain the
computed `epoch_start` and MUST confirm in one of those two heights. Because all periods
divide 4,320, slots may overlap; clients fetch each distinct block once and test it
against every applicable scope.

Regtest replaces periods and activation via an explicitly marked test-only configuration.
No production build may override mainnet or Signet constants.

## Payload

Every v1 advertisement is exactly 196 bytes:

| Offset | Size | Field                     | Rule                                                |
| -----: | ---: | ------------------------- | --------------------------------------------------- |
|      0 |    4 | magic                     | ASCII `ONO` followed by `0x00`                      |
|      4 |    1 | version                   | `0x01`                                              |
|      5 |    1 | network                   | table above                                         |
|      6 |    1 | scope                     | table above                                         |
|      7 |    1 | flags                     | MUST be zero in v1                                  |
|      8 |    4 | epoch start               | eligible epoch boundary height                      |
|     12 |    8 | burn sats                 | exact value of the containing output                |
|     20 |   16 | nonce                     | advertiser-selected entropy; uniqueness recommended |
|     36 |   32 | onion identity public key | raw Ed25519 public key encoded by onion v3 address  |
|     68 |   32 | ad public key             | raw Ed25519 public key                              |
|    100 |   32 | manifest hash             | SHA-256 of canonical manifest bytes                 |
|    132 |   64 | signature                 | Ed25519 signature defined below                     |

The payload MUST be the single pushed data element in a standard, value-bearing
`OP_RETURN` output script. The transaction MUST contain exactly one recognized v1 ONO
output. Its value MUST equal `burn_sats` and be at least 1,000 sats. Transaction fees and
other provably unspendable outputs never count. This relies on Bitcoin Core 30+ relay
policy supporting the payload size; miners may still apply different policy.

Unknown versions and v1 records with nonzero flags are not v1 advertisements and MUST be
ignored, not partially interpreted. Malformed candidate scripts fail closed.

## Signature

The ad key signs a domain-separated digest of bytes `0..132`:

```text
digest = SHA-256("ONO ad record v1\0" || payload[0..132])
signature = Ed25519.sign(ad_secret_key, digest)
```

Verification uses `ad_public_key`. Implementations MUST use strict Ed25519 verification,
reject non-canonical encodings as enforced by the selected library, and compare byte
fields without Unicode transformations.

## Validity algorithm

A candidate contributes burn only if all conditions hold:

1. Its block header, proof of work/difficulty, block hash, and transaction Merkle inclusion
   are locally verified on the selected canonical header chain.
2. It is exactly 196 bytes and passes all field, version, network, flags, and signature rules.
3. The output is the transaction's only recognized v1 ONO output.
4. Output value equals the encoded burn and is at least 1,000 sats.
5. Encoded epoch and confirmation height match the selected scope's current or explicitly
   requested epoch and one of its two slots.
6. The `(txid, output_index)` has not already been accepted. Duplicate provider results
   are deduplicated; if duplicate observations disagree, the earliest canonical chain
   position is retained and the source is marked faulty.

Delegation and manifest availability are intentionally not validity conditions for burn.
They are separately reported evidence states.

## Confirmation and reorganization state

- One confirmation: **provisional**.
- Six confirmations: **final** for presentation purposes, not mathematically irreversible.
- Zero confirmations never rank; mempool observations may only appear in advertiser status.
- On a reorg, discard observations whose block is no longer on the verified header chain,
  recompute affected boards, and label the transition. Never preserve an orphaned burn.

## Aggregation and deterministic ordering

Within one network, scope, and epoch, group valid records by the 32-byte onion identity
public key and sum `burn_sats` using checked `u64` arithmetic. Overflow invalidates the
group and emits a diagnostic; it MUST NOT wrap.

Sort groups by:

1. total valid burn descending;
2. earliest contributing chain position ascending, ordered `(block_height, tx_index,
output_index)`;
3. onion identity public-key bytes lexicographically ascending.

The creative record is the group's latest contributing record in canonical chain order;
its manifest hash and ad key drive presentation. Earlier burns remain in the sum. A
missing or unverifiable latest manifest does not cause fallback to older creative unless
the user explicitly inspects history.

## Current scan set

For a tip `T`, compute the current epoch for every scope and request both slot heights
that are `<= T`. Deduplicate overlaps. Therefore at most eight raw blocks are required.
If the second slot is in the future, request only the first; if both are in the future,
the board is empty. Previous epochs are computed only on demand.

## Manifest v1

The manifest is canonical CBOR (deterministic encoding, definite lengths, shortest integer
forms, map keys in canonical order). Its top-level map contains only:

| Key           | Type                | Limit                      |
| ------------- | ------------------- | -------------------------- |
| `v`           | integer             | MUST equal 1               |
| `title`       | UTF-8 text          | 1–80 Unicode scalar values |
| `summary`     | UTF-8 text          | 1–200 values               |
| `description` | UTF-8 text          | 0–2,000 values, plain text |
| `category`    | integer             | one category ID below      |
| `tags`        | text array          | 0–5; each 1–24 values      |
| `languages`   | text array          | 1–5 canonical BCP-47 tags  |
| `icon`        | byte string or null | PNG/WebP, max 32 KiB       |
| `banner`      | byte string or null | PNG/WebP, max 192 KiB      |

Encoded manifest size MUST NOT exceed 256 KiB. Unknown keys invalidate v1 canonicality.
Text MUST be valid UTF-8, normalized to NFC before encoding, contain no control characters
except LF in description, and be displayed as text—not HTML. Images MUST be fully decoded
under pixel/dimension limits defined in the security specification before display. SVG,
animation, external URLs, and embedded active metadata are forbidden.

Category IDs are: `0` Search & Directories, `1` News & Publishing, `2` Community,
`3` Communication, `4` Commerce, `5` Finance, `6` Hosting & Files, `7` Privacy &
Security, `8` Entertainment, `9` Other.

`manifest_hash = SHA-256(canonical_manifest_bytes)`.

## Onion identity derivation

For a v3 onion hostname, decode the 56-character lowercase Base32 label into
`pubkey[32] || checksum[2] || version[1]`. Version MUST be `0x03`, and checksum MUST equal
the first two bytes of `SHA3-256(".onion checksum" || pubkey || 0x03)`. The record stores
only `pubkey`. Presentation reconstructs the hostname from the same algorithm.

## Forward compatibility

V1 bytes and semantics are immutable after activation. A future format uses a new version
byte, its own exact length and signature domain, and explicit per-network activation
heights. Clients ignore unsupported versions while retaining raw diagnostic counts.
