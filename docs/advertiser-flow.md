# Advertiser flow

The studio is a resumable state machine. It persists public drafts locally but never a
wallet seed or onion identity secret.

## 1. Choose network and readiness

Default to Signet until the mainnet creator gate is open. Explain that burn is permanently
unspendable when confirmed, slot inclusion is not guaranteed, and public-chain activity
can correlate funding and service identity.

## 2. Create or import an ad key

Generate Ed25519 entropy locally using the OS CSPRNG. Offer an encrypted key-bundle export;
do not silently retain the secret in browser storage. Native bundle encryption uses
Argon2id (64 MiB, 3 passes, parallelism recorded in the bundle) to derive a key and
XChaCha20-Poly1305 with fresh random salt/nonce. Memory containing secrets is wrapped with
`secrecy` and zeroized where the platform permits.

## 3. Establish delegation

Generate canonical `delegation.cbor` authorizing up to three ad keys. The UI tells the
operator to serve it at `/.well-known/ono/v1/delegation.cbor`. Verification is an explicit
Tor fetch through the paired bridge by default. A separately labeled, user-triggered direct fetch
is available only as a fallback for onion-capable browsers. Never ask for the onion identity
secret. Without Tor verification, continue with a clearly labeled ownership-unverified ad.

## 4. Build creative

Collect fields within manifest limits, decode and re-encode permitted images to strip
metadata, preview in an isolated component, encode canonical CBOR, and show its SHA-256.
The advertiser keeps the exact bytes; any byte change creates a different commitment.

## 5. Select scope, epoch, and exact burn

Show all four upcoming epoch boundaries and both slots using verified chain height, not
wall-clock promises. The advertiser MUST type the exact satoshi amount; presets may fill
the field but cannot bypass explicit confirmation. Fiat estimates are informational,
timestamped, and never used in transaction semantics.

## 6. Fund safely

Automatic selection uses only confirmed UTXOs for a payment address the user supplied.
Public Esplora lookup is opt-in and warns that the address is disclosed. Private options
are the local bridge/Core or manual outpoints with amount and scriptPubKey.

The implemented private path calls Core's descriptor-restricted UTXO scan through the paired
loopback bridge. Wrong-network addresses, immature coinbase outputs, Taproot automatic selection,
duplicates, unconfirmed outputs, zero values, and oversized candidate/input sets are rejected.
Rust deterministically prefers the smallest sufficient single coin; only when none exists does it
use largest-first selection to minimize the number of linked inputs. Changing the burn, fees, or
funding address invalidates the selection.

Taproot inputs and inputs that may carry ordinals, inscriptions, runes, or other assets
are manual-only and require a danger acknowledgement. Coin selection MUST NOT assume such
assets are absent. Use deterministic selection, bounded fees, dust-aware change, and avoid
mixing unrelated clusters where possible.

## 7. Construct the slot bundle

Construct three mutually conflicting, independently signed transactions sharing the same
selected inputs:

1. **Primary:** ONO output and manifest commitment, `nLockTime = epoch_start`, fee `F1`,
   intended for `epoch_start + 1`.
2. **Replacement:** identical ONO semantics and burn, fee `F2 > F1` satisfying BIP125
   replacement policy, intended for `epoch_start + 2`.
3. **Cancel/refund:** no ONO output, return burn minus its fee to a reviewed refund/change
   script, `nLockTime = epoch_start + 2`, fee `F3 > F2`, intended after the valid window.

Inputs use replaceable sequences compatible with locktime. Fee deltas account for relay
incremental fee and transaction size. The UI presents full outputs and fees for all three.
This is strong mitigation, not a guarantee: miners can ignore intent, policy can differ,
and an already-confirmed primary cannot be undone.

## 8. External signing and validation

Export PSBT v0 through a compatible direct-wallet adapter, Base64, file, or animated
Blockchain Commons `ur:crypto-psbt` QR. Each export is labeled Primary, Replacement, or Cancel.
After import, finalize and re-parse the resulting transaction. Reject it unless inputs,
outputs, ONO bytes/value, locktime, sequences, fee bounds, change/refund scripts, and
conflict relationship match the approved bundle. Never trust a wallet success response
without semantic revalidation.

The browser adapters support current Xverse WBIP `signPsbt`, Leather `signPsbt`, and UniSat
`signPsbt` contracts. Every request explicitly disables broadcast. Provider-specific results are
accepted only as bounded PSBT bytes; a raw transaction substituted where a PSBT is expected is
rejected. Rust/WASM extracts only finalized PSBTs and then applies the same full semantic match as
the portable file flow.

Animated exports use 200-byte fountain fragments at 5 FPS and cap PSBT payloads at 100,000
bytes. Frame order and duplicates are tolerated. The import path accepts bounded decoded frame
text from an offline scanner instead of requesting camera access; a completed signed PSBT is
extracted and passed through the same Rust/WASM match against the reviewed role. Raw transaction
and finalized PSBT files remain supported up to the broader 400,000-byte file boundary.

## 9. Publish creative

Serve the canonical bytes from the onion content path. Optionally upload to the official
hash store after a one-confirmation commitment exists, using the store challenge. Failure
to mirror content does not invalidate the burn.

Studio retains the exact canonical bytes only for the current reviewed bundle. After a primary
or replacement transaction is finalized and confirmed, an explicit upload action signs the
domain-separated `(manifest hash, txid)` challenge in Rust/WASM and sends the signature, txid, and
exact CBOR to the selected configured store. The secret ad key is never sent. Changing any
construction field or restoring another ad key invalidates all derived PSBTs and finalized bytes.

## 10. Broadcast or schedule

Manual mode gives exact height-triggered instructions and signed raw transactions. Bridge
mode schedules primary at `epoch_start`, replacement at `epoch_start + 1`, and the
locktime-valid cancel at `epoch_start + 2`. Before every broadcast it refreshes chain state
and checks for a conflict confirmation. Because all three spend the same inputs, a confirmed
member halts the rest; mempool replacement remains subject to node policy. Both the reviewed
PSBT and signed transaction are independently matched by the bridge before persistence.
If the bridge first observes a primary or replacement after its exact trigger height, it marks
that burn transaction Missed and never broadcasts it. A cancel remains eligible after its
locktime because it contains no ONO burn.

## 11. Monitor

Statuses are Draft, Awaiting signatures, Scheduled, Primary broadcast, Replacement
broadcast, Provisional, Final, Cancel broadcast, Refunded, Missed, Reorged, or Error.
The paired Studio polls the bridge's bounded redacted event stream and restart-safe schedule
list. The bridge records schedule, broadcast, confirmation, cancellation, error, and
shared-input halt transitions without placing raw transactions, input outpoints, addresses,
or transaction identifiers in event messages. Transaction identifiers remain visible only
in the explicit schedule list needed to audit the signed bundle.
Confirmed schedules retain the confirming block hash and remain under canonical-chain
observation. If Core reports that block outside the active chain, the schedule becomes Reorged,
an audit event is persisted, and automatic broadcasting stays stopped until the operator reviews
the bundle again. Studio exposes recovery for exactly one reviewed Halted or Reorged transaction;
the bridge reconciles it with Core and refuses recovery when a shared input is canonically spent.
Existing bridge databases are migrated in place without dropping schedules.
The user sees txids, heights, source agreement, and actionable recovery instructions.

## Mandatory final confirmation

Immediately before signing/export, require an unchecked acknowledgement containing:

- exact burn sats and informational fiat value/time;
- maximum combined miner fee exposure for the one transaction that can confirm;
- selected scope and eligible heights;
- refund script and amount range;
- statement that confirmed burn is irreversible and does not guarantee placement, safety,
  content availability, or ownership verification.
