# ONO documentation map

ONO (Onion Network Observatory) is an explorer-first, decentralized onion advertisement
directory. The documents below are the implementation contract.

## Normative specifications

The words MUST, MUST NOT, SHOULD, SHOULD NOT, and MAY are normative in these documents.

1. [Product](product.md) — users, promises, boundaries, and acceptance criteria.
2. [Protocol v1](protocol-v1.md) — bytes, timing, validity, ranking, and reorg behavior.
3. [Interfaces](interfaces.md) — Rust/WASM, source, bridge, gateway, content, and config APIs.
4. [Security and privacy](security-privacy.md) — threat model and mandatory controls.
5. [Advertiser flow](advertiser-flow.md) — safe transaction and publication state machine.

If normative text conflicts, precedence is: `protocol-v1.md`,
`security-privacy.md`, `interfaces.md`, `advertiser-flow.md`, then `product.md`.

## Implementation guides

- [Architecture](architecture.md)
- [Stack](stack.md)
- [Design system](design.md)
- [Testing strategy](testing.md)
- [Deployment](deployment.md)
- [Implementation roadmap](implementation-roadmap.md)
- [Risk register](risk-register.md)

## Decision records

- [ADR-0001: Browser verification without an ad index](adr/0001-browser-verification.md)
- [ADR-0002: Fixed-size value-bearing OP_RETURN](adr/0002-op-return-record.md)
- [ADR-0003: Tor-authenticated delegated ad keys](adr/0003-onion-delegation.md)
- [ADR-0004: Source quorum and local chain verification](adr/0004-source-quorum.md)
- [ADR-0005: Rust protocol core and WASM](adr/0005-rust-wasm-core.md)
- [ADR-0006: Slot replacement and cancel bundles](adr/0006-slot-bundle.md)

## Shared vocabulary

- **Burn:** satoshis sent to the v1 `OP_RETURN` output. Fees never count.
- **Scope:** hourly, daily, weekly, or monthly board.
- **Epoch:** activation-relative interval for a scope.
- **Slot:** one of two eligible confirmation heights immediately after an epoch boundary.
- **Observation:** verified on-chain advertisement evidence; not an endorsement.
- **Delegation:** a document fetched from an onion service over Tor that authorizes ad keys.
- **Manifest:** canonical CBOR creative addressed by SHA-256.
- **Bridge:** optional loopback native process for private Bitcoin/Tor access and scheduling.
