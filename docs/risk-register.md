# Risk register

Likelihood/impact are pre-mitigation planning estimates: Low, Medium, High, Critical.

| ID  | Risk                                                            | Likelihood | Impact   | Primary mitigation                                                            | Residual / owner    |
| --- | --------------------------------------------------------------- | ---------- | -------- | ----------------------------------------------------------------------------- | ------------------- |
| R1  | Users interpret burn as legitimacy                              | High       | Critical | Persistent language, evidence labels, safety warnings, no trust badges        | Medium / Product    |
| R2  | Miner does not include target transaction in either slot        | High       | High     | Two-slot RBF bundle, monitoring, cancel transaction, candid UX                | Medium / Wallet     |
| R3  | Primary confirms after user expects cancellation                | Medium     | Critical | Shared-input state checks, exact locktimes, no guarantee language             | Medium / Wallet     |
| R4  | Asset-bearing UTXO is accidentally spent                        | Medium     | Critical | confirmed payment UTXOs only; Taproot/assets manual danger flow               | Medium / Wallet     |
| R5  | Provider lies/equivoquates about chain or block                 | Medium     | Critical | 2-of-3 hashes plus local header/PoW/Merkle verification                       | Low / Sources       |
| R6  | Two providers share hidden failure/control                      | Medium     | High     | diverse operators/backends, user pinning, freeze state                        | Medium / Operations |
| R7  | Header checkpoint/build supply chain compromised                | Low        | Critical | reviewed checkpoints, signed reproducible releases, offline recovery          | Medium / Release    |
| R8  | Reorg leaves false rank visible                                 | Medium     | High     | canonical-chain snapshots, atomic rollback, confirmation states               | Low / Protocol      |
| R9  | Malicious record/CBOR/image exhausts or exploits client         | High       | High     | strict bounded parser, worker isolation, decode/pixel limits, fuzzing         | Medium / Protocol   |
| R10 | Content fetch leaks browsing interests                          | High       | High     | privacy default in Tor, explicit consent/reveal, batch/no-referrer            | Medium / Privacy    |
| R11 | Public UTXO lookup links advertiser identity/address            | High       | High     | explicit opt-in warning, bridge/Core/manual options                           | Medium / Privacy    |
| R12 | Delegation is mistaken for cryptographic onion-key signature    | Medium     | High     | describe as Tor-authenticated observation; timestamp/expiry/revocation        | Low / Product       |
| R13 | Onion identity secret is exposed to tooling                     | Low        | Critical | architecture forbids handling it; well-known delegation only                  | Low / Security      |
| R14 | Local bridge is abused via CSRF/origin/SSRF                     | Medium     | Critical | loopback, pairing capability, exact origin, nonce, allowlists, tests          | Medium / Bridge     |
| R15 | Wallet returns altered transaction                              | Medium     | Critical | reparse and semantic comparison after signing                                 | Low / Wallet        |
| R16 | Ad key bundle is cracked or leaked                              | Medium     | High     | Argon2id/XChaCha20, no silent persistence, zeroization, backups               | Medium / CLI        |
| R17 | Safety list becomes censorship/control plane                    | Medium     | High     | optional/replaceable; warnings never remove proof/rank                        | Medium / Governance |
| R18 | Official gateway drifts into ad index                           | Medium     | High     | interface exclusion, statelessness tests, public architecture                 | Low / Gateway       |
| R19 | Core relay policy/miner policy rejects 196-byte output          | Medium     | Critical | Core 30+ validation, Signet soak, policy monitoring, no guarantee             | Medium / Protocol   |
| R20 | Static PWA/update cache serves incompatible semantics           | Medium     | High     | versioned schemas/assets, activation gates, signed runtime config             | Low / Web           |
| R21 | Ranking overflow or nondeterminism forks views                  | Low        | High     | checked u64, total ordering, cross-runtime golden vectors                     | Low / Protocol      |
| R22 | Abuse content creates legal/operator harm                       | High       | Critical | bounded inert content, warning lists, retention policy, counsel before launch | High / Operator     |
| R23 | Endpoint registry/release key compromise                        | Low        | Critical | expiry/sequence, offline recovery, key separation, incident gate              | Medium / Release    |
| R24 | Traffic or timing correlates onion operator and Bitcoin funding | High       | High     | disclosure, private Core/Tor paths, isolated circuits; no false anonymity     | High / Privacy      |
| R25 | Official infrastructure outage makes fresh board unavailable    | Medium     | Medium   | three sources, cache/offline proof, user endpoints, identical onion site      | Low / Ops           |

Review this register at every phase boundary. A critical residual risk blocks mainnet creator
release unless explicitly accepted in a dated release ADR with evidence and rollback plan.
