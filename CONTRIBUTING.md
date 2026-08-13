# Contributing

ONO welcomes focused, reviewable changes. Read [AGENTS.md](AGENTS.md), the
[documentation map](docs/index.md), and [security policy](SECURITY.md) first.

## Development shape

The implementation will be a pnpm workspace containing a Vite application and packages,
plus a Cargo workspace containing the canonical protocol, WASM bindings, and native CLI.
Exact dependencies and boundaries are in [docs/stack.md](docs/stack.md) and
[docs/architecture.md](docs/architecture.md).

## Pull requests

- Keep protocol changes separate from visual or refactoring changes.
- State which acceptance criteria and risk-register entries the change addresses.
- Include tests, docs, screenshots for UI changes, and deterministic fixtures.
- Identify network, privacy, persistence, or cryptographic behavior changes explicitly.
- Do not submit production onion links or sensitive blockchain/wallet data.

Protocol changes after activation require a new version, activation plan, migration
story, updated vectors, and an accepted ADR. Compatibility shortcuts are not accepted.

## Quality gates

Run the applicable commands eventually defined by the root workspace scripts:
`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:e2e`,
`cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`, and
`cargo test --workspace`. See [docs/testing.md](docs/testing.md).
