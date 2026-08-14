/* tslint:disable */
/* eslint-disable */

/**
 * Derives the Ed25519 ad public key from a locally held 32-byte secret.
 *
 * # Errors
 *
 * Returns a JavaScript error when the secret is not exactly 32 bytes.
 */
export function adPublicKey(ad_secret: Uint8Array): Uint8Array;

/**
 * Builds the primary, RBF replacement, and post-window cancel PSBT v0 bundle.
 *
 * # Errors
 *
 * Returns a JavaScript error for malformed funding data, invalid scripts/records, unsafe fee
 * ordering, unsupported inputs, overflow, or insufficient funds.
 */
export function buildSlotBundle(record_bytes: Uint8Array, funding_value: any, change_script: Uint8Array, refund_script: Uint8Array, primary_fee: bigint, replacement_fee: bigint, cancel_fee: bigint): any;

/**
 * Computes elapsed slot heights for a network, scope, and tip.
 *
 * # Errors
 *
 * Returns a JavaScript error for unsupported enum values or serialization failure.
 */
export function currentSlots(network: number, scope: number, tip: number): any;

/**
 * Decodes and checksum-verifies a canonical onion v3 hostname.
 *
 * # Errors
 *
 * Returns a JavaScript error when the hostname, version, or checksum is invalid.
 */
export function decodeOnion(hostname: string): Uint8Array;

/**
 * Authenticates and decrypts a v1 ad-key backup.
 *
 * # Errors
 *
 * Returns a uniform JavaScript error for malformed bytes, wrong password, or mutation.
 */
export function decryptAdKeyBundle(bytes: Uint8Array, password: string): Uint8Array;

/**
 * Creates a canonical service-published delegation document.
 *
 * # Errors
 *
 * Returns a JavaScript error for invalid identity/key lengths, height bounds, duplicate keys,
 * excessive validity, or canonical encoding failure.
 */
export function encodeDelegation(onion_key: Uint8Array, valid_from: number, valid_until: number, ad_keys_value: any): Uint8Array;

/**
 * Validates and canonically encodes a v1 creative manifest.
 *
 * # Errors
 *
 * Returns a JavaScript error for invalid boundary data, text, categories, tags, languages,
 * images, canonical encoding, or total size.
 */
export function encodeManifest(value: any): any;

/**
 * Reconstructs a canonical onion v3 hostname from its identity public key.
 *
 * # Errors
 *
 * Returns a JavaScript error when the public key is not exactly 32 bytes.
 */
export function encodeOnion(onion_key: Uint8Array): string;

/**
 * Encrypts an ad secret for explicit backup using Argon2id and XChaCha20-Poly1305.
 * Salt and nonce must be generated with the browser CSPRNG.
 *
 * # Errors
 *
 * Returns a JavaScript error for wrong field lengths, password limits, or encryption failure.
 */
export function encryptAdKeyBundle(ad_secret: Uint8Array, password: string, salt: Uint8Array, nonce: Uint8Array): Uint8Array;

/**
 * Extracts a wallet-finalized PSBT and revalidates it against the reviewed PSBT.
 *
 * # Errors
 *
 * Returns a JavaScript error when the signed PSBT is malformed, not finalized, exceeds the
 * reviewed fee-rate safety limit, or changes any reviewed transaction field.
 */
export function extractFinalizedPsbt(reviewed_psbt: Uint8Array, signed_psbt: Uint8Array): Uint8Array;

/**
 * Reads the non-secret Ed25519 public key committed by an encrypted key bundle.
 *
 * # Errors
 *
 * Returns a JavaScript error for malformed or unsupported bundle bytes.
 */
export function keyBundlePublicKey(bytes: Uint8Array): Uint8Array;

/**
 * Verifies block integrity and returns all valid ONO observations at a chain height.
 *
 * # Errors
 *
 * Returns a JavaScript error for invalid networks, malformed blocks, invalid proof of work,
 * bad Merkle roots, or serialization failures.
 */
export function parseBlock(network: number, height: number, bytes: Uint8Array): any;

/**
 * Deterministically deduplicates, aggregates, and ranks verified observations.
 *
 * # Errors
 *
 * Returns a JavaScript error for malformed boundary data or checked arithmetic overflow.
 */
export function rankObservations(value: any): any;

/**
 * Selects a deterministic confirmed funding set without trusting JavaScript arithmetic.
 *
 * # Errors
 *
 * Returns a JavaScript error for malformed/duplicate/unconfirmed candidates, resource limits,
 * arithmetic overflow, or insufficient total value.
 */
export function selectFundingInputs(value: any, required_sats: bigint): any;

/**
 * Signs the content-store upload challenge without exposing the ad key.
 *
 * # Errors
 *
 * Returns a JavaScript error for wrong hash/key lengths or a malformed transaction ID.
 */
export function signContentUpload(secret: Uint8Array, manifest_hash: Uint8Array, txid: string): Uint8Array;

/**
 * Signs and serializes an exact ONO v1 record with a locally held ad key.
 *
 * # Errors
 *
 * Returns a JavaScript error for invalid enum values or incorrectly sized byte fields.
 */
export function signRecord(network: number, scope: number, epoch: number, burn_sats: bigint, nonce: Uint8Array, onion_key: Uint8Array, ad_secret: Uint8Array, manifest_hash: Uint8Array): Uint8Array;

/**
 * Revalidates a wallet-finalized transaction against the exact reviewed PSBT.
 *
 * # Errors
 *
 * Returns a JavaScript error for malformed bytes, missing unlocking data, or mutation of any
 * input, sequence, output, version, or locktime.
 */
export function validateFinalizedTransaction(psbt_bytes: Uint8Array, raw_transaction: Uint8Array): string;

/**
 * Parses and verifies a Tor-observed delegation authorization.
 *
 * # Errors
 *
 * Returns a JavaScript error for non-canonical documents, identity/key mismatch, revocation,
 * or a height outside the authorization window.
 */
export function verifyDelegation(bytes: Uint8Array, onion_key: Uint8Array, ad_key: Uint8Array, height: number): any;

/**
 * Verifies a contiguous sequence of 80-byte Bitcoin headers after a trusted checkpoint.
 *
 * # Errors
 *
 * Returns a JavaScript error for malformed serialization, linkage, difficulty, target, or
 * proof-of-work failure.
 */
export function verifyHeaderSegment(network: number, checkpoint_height: number, checkpoint_bytes: Uint8Array, epoch_boundary_height: number, epoch_boundary_bytes: Uint8Array, header_bytes: Uint8Array): void;

/**
 * Strictly verifies canonical manifest bytes against an expected SHA-256 commitment.
 *
 * # Errors
 *
 * Returns a JavaScript error for malformed/non-canonical manifests or hash mismatch.
 */
export function verifyManifest(expected_hash: Uint8Array, bytes: Uint8Array): any;

/**
 * Strictly parses and verifies a serialized ONO v1 record.
 *
 * # Errors
 *
 * Returns a JavaScript error when the record is malformed, unsupported, incorrectly
 * signed, or cannot be serialized across the WASM boundary.
 */
export function verifyRecord(bytes: Uint8Array): any;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly adPublicKey: (a: number, b: number) => [number, number, number, number];
    readonly buildSlotBundle: (a: number, b: number, c: any, d: number, e: number, f: number, g: number, h: bigint, i: bigint, j: bigint) => [number, number, number];
    readonly currentSlots: (a: number, b: number, c: number) => [number, number, number];
    readonly decodeOnion: (a: number, b: number) => [number, number, number, number];
    readonly decryptAdKeyBundle: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly encodeDelegation: (a: number, b: number, c: number, d: number, e: any) => [number, number, number, number];
    readonly encodeManifest: (a: any) => [number, number, number];
    readonly encodeOnion: (a: number, b: number) => [number, number, number, number];
    readonly encryptAdKeyBundle: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly extractFinalizedPsbt: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly keyBundlePublicKey: (a: number, b: number) => [number, number, number, number];
    readonly parseBlock: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly rankObservations: (a: any) => [number, number, number];
    readonly selectFundingInputs: (a: any, b: bigint) => [number, number, number];
    readonly signContentUpload: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly signRecord: (a: number, b: number, c: number, d: bigint, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => [number, number, number, number];
    readonly validateFinalizedTransaction: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly verifyDelegation: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number];
    readonly verifyHeaderSegment: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number];
    readonly verifyManifest: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly verifyRecord: (a: number, b: number) => [number, number, number];
    readonly rustsecp256k1_v0_10_0_context_create: (a: number) => number;
    readonly rustsecp256k1_v0_10_0_context_destroy: (a: number) => void;
    readonly rustsecp256k1_v0_10_0_default_error_callback_fn: (a: number, b: number) => void;
    readonly rustsecp256k1_v0_10_0_default_illegal_callback_fn: (a: number, b: number) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
