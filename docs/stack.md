# Technology stack

Versions MUST be pinned in lockfiles/toolchain files during scaffolding; use the latest
stable versions that satisfy this specification after compatibility and security review.

## Repository and build

- pnpm workspaces for TypeScript packages; Cargo workspace using Rust 2024 edition.
- Node.js and pnpm pinned with Corepack; Rust pinned with `rust-toolchain.toml`.
- Task orchestration through root pnpm scripts invoking Cargo where required; do not add a
  monorepo orchestrator until measured build complexity justifies it.
- Optional devcontainer and reproducible OCI builds. Conventional, small commits are
  encouraged; release tags are signed.

## Web application

- React + strict TypeScript + Vite; static PWA, no SSR requirement.
- TanStack Router for typed routes and TanStack Query for cancellable server-state work.
- Zustand for small UI/workflow state; Dexie for versioned IndexedDB.
- Tailwind CSS with project-owned semantic tokens; Radix primitives for accessible
  behavior; React Hook Form + Zod for forms and boundary validation.
- Motion for restrained transitions with reduced-motion support.
- i18next, English first, extraction-ready and RTL-safe from the first component.
- Pixelarticons plus custom project-owned ONO glyphs. No remote assets.
- Storybook for state/a11y development; Vitest, Testing Library, MSW, and Playwright.
- ESLint and Prettier. TypeScript uses `strict`, `noUncheckedIndexedAccess`, and
  `exactOptionalPropertyTypes`.

WASM parsing and ranking run in a dedicated Web Worker to keep raw-block parsing off the
main thread. The service worker caches only versioned static assets and explicitly safe
immutable content; it never invents network fallbacks for verification data.

## Protocol and native services

Core Rust crates:

- `bitcoin` for consensus structures, transactions, PSBT, headers, PoW, and Merkle logic;
- `ed25519-dalek`, `sha2`, and `sha3` for signatures and hashes;
- `minicbor` for strict canonical CBOR;
- `serde`/`serde-wasm-bindgen` and `wasm-bindgen` for browser boundaries.

Native-only crates:

- `tokio`, `axum`, `tower-http`, `reqwest` with rustls;
- `bitcoincore-rpc`, `rusqlite`, `tracing`, and `clap`;
- Arti for embedded Tor on demand, with isolated circuits; allow an explicit system SOCKS
  override for advanced operators;
- `argon2`, `chacha20poly1305`, `secrecy`, and `zeroize` for ad-key bundles.

Dependency features must be minimal. TLS backends, crypto providers, and WASM compatibility
are selected explicitly; duplicate cryptographic implementations require justification.

## Wallet integration

Portable PSBT v0 is the baseline. Browser adapters are capability-detected for Xverse,
Leather, and UniSat and isolated behind `packages/wallets`. No provider is assumed to
support all input types or multi-transaction flows. Base64, file, and animated Blockchain
Commons `ur:crypto-psbt` QR keep hardware/air-gapped workflows available. The browser uses
`@ngraveio/bc-ur` for the interoperable fountain codec, a minimal strict CBOR byte-string
boundary for the PSBT registry payload, and `qrcode` for local canvas rendering. Required Node
compatibility shims are explicitly scoped to the codec; no QR payload or signing data leaves the
browser.

## Infrastructure and releases

- Bitcoin Core 30+ for official gateway policy and validation.
- Caddy or nginx for static/onion fronting; Docker Compose and vendor-neutral OCI images.
- GitHub Actions for lint, test, reproducible build, browser tests, audit, SBOM, and release.
- Minisign for human-verifiable runtime registry/releases; Sigstore/cosign for OCI
  provenance and SBOM attestations.
- No hosted analytics, error trackers, CDN scripts, or external font services.

## Explicit exclusions

- Next.js/SSR: adds a trusted application server without helping client verification.
- IPFS: privacy, availability, and gateway complexity are not needed for v1.
- BIP158 discovery: compact filters cannot reliably select arbitrary OP_RETURN payloads.
- Server-side ad database/search index: contradicts the reconstruction goal.
- SVG and HTML creative: unnecessary active-content and parser surface.
