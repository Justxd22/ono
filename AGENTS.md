# Coding-agent contract

Read [docs/index.md](docs/index.md) and all documents it marks as normative before
changing protocol, security, wallet, source-verification, or advertiser-flow code.

## Non-negotiable rules

- `crates/ono-protocol` is the single source of truth for serialization, parsing,
  signatures, timing, validity, and ranking. TypeScript consumes its WASM bindings;
  it must not grow a second protocol implementation.
- Treat blockchain, gateways, stores, manifests, registries, onion services, wallets,
  and bridge clients as untrusted input. Use bounded parsing and fail closed.
- Never request, import, derive, transmit, or persist a Tor onion identity secret.
  Service control is observed only through the Tor-authenticated delegation document.
- Never describe burn as trust, safety, legitimacy, endorsement, or due diligence.
- Never silently fall back from verified data to a single unverified provider. Freeze
  the last verified view and show a warning when quorum cannot be established.
- No telemetry, remote scripts, remote fonts, third-party pixels, or automatic onion
  crawling. Network activity must be visible, bounded, and documented.
- Mainnet creator functionality stays behind the release gate until security review
  and Signet soak are recorded as complete.
- Do not introduce a server-side advertisement index. Official infrastructure may
  provide raw Bitcoin data, content by hash, broadcast, and signed endpoint metadata.
- Protocol v1 is immutable after activation. Changes require a new version and an
  explicit activation height documented by an ADR.

## Engineering conventions

- Planned toolchains: Rust 2024 and strict TypeScript in a pinned pnpm workspace.
- Format/lint with rustfmt, Clippy (`-D warnings`), ESLint, and Prettier.
- Add unit and negative tests with every parser or policy change. Add cross-language
  golden vectors whenever serialized bytes or ranking outcomes change.
- Prefer pure deterministic protocol functions. Keep I/O in adapters.
- Persist only documented schemas. Version IndexedDB, SQLite, runtime config, and
  signed registry formats.
- Accessibility is a release requirement: keyboard operation, meaningful text,
  non-color state, reduced motion, and Tor Browser/Firefox ESR support.
- Commit generated artifacts only when the relevant document explicitly requires it.

## Change workflow

1. Identify affected normative documents and ADRs.
2. Add or update tests/vectors before or with code.
3. Implement the smallest dependency-ordered work packet from the roadmap.
4. Run the checks listed in `docs/testing.md` for the affected layer.
5. Update documentation in the same change. Record architectural decisions as ADRs.
6. Report security/privacy impact and any unverified assumptions in the handoff.

Never place real onion addresses, private keys, wallet seeds, live credentials, or
unsafe-service links in fixtures. Use syntactically valid generated test identities.
