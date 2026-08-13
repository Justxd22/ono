# ONO — Onion Network Observatory

> Burn is the signal.

ONO is a decentralized directory for onion services. Advertisers publish a signed,
content-addressed advertisement commitment in a value-bearing Bitcoin `OP_RETURN`
transaction. Explorer clients independently find qualifying transactions in a small,
deterministic set of blocks, verify them, and rank current advertisements by sats burned.

Burn is advertising spend and a costly signal. It is **not** proof that a service is
safe, honest, legal, available, or controlled by any particular person.

This repository contains the Signet-alpha implementation: canonical Rust/WASM protocol,
quorum scanner, checkpointed header verifier, observatory, advertiser Studio, PSBT bundle
engine, loopback scheduler/Tor bridge, raw-chain gateway, content store, and OCI deployment.
Begin at
[docs/index.md](docs/index.md).

## Workspace

```text
apps/web/                 static React explorer and advertiser studio
packages/ui/              shared UI and design-system components
packages/wallets/         wallet and PSBT adapters
packages/source-adapters/ Bitcoin data-source adapters
crates/ono-protocol/      canonical Rust protocol implementation
crates/ono-wasm/          browser bindings and worker API
crates/ono-cli/           key, content, bridge, gateway, and store commands
```

## Development

```sh
pnpm install
pnpm check
pnpm dev
```

The default runtime uses live Signet sources. Signet activation is intentionally in the
future; before activation the verified board is empty. At/after activation, deployment must
ship the exact activation header and its difficulty-boundary header in `ono-runtime.json` or
the scanner fails closed. Mainnet advertisement creation remains disabled until the
independent security review and Signet soak gates in
[docs/implementation-roadmap.md](docs/implementation-roadmap.md) pass.

Production containers can be built with `docker build --target web .` and
`docker build --target native .`; the reference topology is [deploy/compose.yaml](deploy/compose.yaml).

## License

AGPL-3.0-only. See [LICENSE](LICENSE).
