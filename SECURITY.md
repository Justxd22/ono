# Security policy

ONO handles adversarial blockchain records, web content, wallet transactions, Tor
traffic, and local bridge requests. Please report vulnerabilities privately rather than
opening a public issue. Until a dedicated address is published, contact the repository
owner through the private contact method on their hosting profile and include “ONO
security” in the subject. Do not include live secrets in the first message.

## In scope

- protocol parsing, signature or ranking bypasses;
- transaction-construction errors that can lose more funds than explicitly authorized;
- wallet/PSBT substitution, bridge origin or CSRF bypasses;
- content hash, sanitization, or browser isolation failures;
- header, proof-of-work, Merkle, quorum, reorg, or source-verification failures;
- key-bundle cryptography and secret lifecycle;
- privacy leaks, automatic onion access, or unexpected third-party requests;
- release-signing and update-chain compromise.

## Safety baseline

Do not test with money you cannot lose, production onion keys, or services you do not
control. Mainnet creator features are pre-release until the gates in the roadmap pass.
The complete threat model is in [docs/security-privacy.md](docs/security-privacy.md).
