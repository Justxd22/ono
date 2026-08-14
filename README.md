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

## Run it locally

The application is ready to test as a **Signet alpha**. Mainnet creation is deliberately
disabled, and the remaining roadmap items are operational/release evidence rather than missing
core application screens. You need Node.js 24+, Corepack, and the Rust toolchain pinned in
`rust-toolchain.toml`.

```sh
corepack enable
pnpm install
pnpm dev
```

Open the local URL printed by Vite (normally `http://localhost:5173`). The explorer immediately
contacts the configured public Signet sources and waits for verified source quorum. No Docker,
Bitcoin Core, Tor daemon, wallet, or native bridge is required to explore the UI.

To run the complete local quality gate:

```sh
pnpm check
pnpm exec playwright install chromium firefox
pnpm test:e2e
cargo clippy --workspace --all-targets -- -D warnings
```

The Playwright browser installation is needed only once. `pnpm test:e2e` uses deterministic
network fixtures; the optional live-source smoke is documented in
[docs/testing.md](docs/testing.md).

## Publish an advertisement

Advertisement creation is currently Signet-only and remains locked until verified chain quorum
provides an eligible epoch. In the web app:

1. Select **Advertise**, create or restore a local ad-signing key, and save its encrypted backup.
2. Enter the onion identity and creative, then host the generated delegation and creative bytes
   at the paths shown by Studio. ONO never requests the onion identity secret.
3. Choose hourly, daily, weekly, or monthly scope; enter the exact burn, funding input, fees,
   change script, and refund script.
4. Review the eligible heights and maximum possible loss, acknowledge them, and build the three
   PSBTs: primary, replacement, and cancel.
5. Sign with a supported browser wallet or export the PSBTs for offline signing. Import the signed
   results so ONO can verify that they exactly match the reviewed bundle.
6. Broadcast manually at the displayed heights, or pair the optional local bridge to schedule the
   bundle. After confirmation, publish or upload the exact creative bytes.

Burn is irreversible advertising spend, not evidence that an onion service is trustworthy or
safe. The detailed workflow and its safety constraints are in
[docs/advertiser-flow.md](docs/advertiser-flow.md).

## Architecture, briefly

The static React app obtains raw Signet blocks from multiple sources, requires source quorum, and
verifies chain data locally. The canonical Rust protocol runs in the browser through WASM to find,
validate, and rank advertisements; IndexedDB holds only versioned public/cache data. There is no
server-side advertisement index. A native loopback bridge is optional for private Bitcoin Core,
Tor verification, broadcasting, and scheduling. See [docs/architecture.md](docs/architecture.md)
for the full design.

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
