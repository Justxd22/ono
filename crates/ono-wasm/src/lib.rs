use bitcoin::{Amount, OutPoint, ScriptBuf, TxOut, Txid};
use ed25519_dalek::SigningKey;
use ono_protocol::{
    DelegationV1, EncryptedAdKeyBundleV1, FundingCandidate, FundingInput, ManifestV1, Network,
    Observation, RecordV1, Scope, SignedRecordV1, SlotBundleFees, build_slot_bundle,
    decode_onion_v3, decrypt_ad_key_bundle, encode_onion_v3, encrypt_ad_key_bundle, epoch_start,
    extract_finalized_psbt as extract_finalized_psbt_core, parse_block_observations,
    rank_observations, select_funding_inputs, sign_content_upload, slots_for_epoch,
    validate_finalized_transaction, verify_header_segment,
};
use serde::{Deserialize, Serialize};
use std::str::FromStr;
use wasm_bindgen::prelude::*;

#[derive(Serialize)]
struct Slots {
    epoch_start: Option<u32>,
    heights: Vec<u32>,
}

#[wasm_bindgen(js_name = currentSlots)]
/// Computes elapsed slot heights for a network, scope, and tip.
///
/// # Errors
///
/// Returns a JavaScript error for unsupported enum values or serialization failure.
pub fn current_slots(network: u8, scope: u8, tip: u32) -> Result<JsValue, JsValue> {
    let network = Network::try_from(network).map_err(js_error)?;
    let scope = Scope::try_from(scope).map_err(js_error)?;
    let start = epoch_start(network, scope, tip);
    let heights = start
        .and_then(slots_for_epoch)
        .map(|slots| slots.into_iter().filter(|height| *height <= tip).collect())
        .unwrap_or_default();
    serde_wasm_bindgen::to_value(&Slots {
        epoch_start: start,
        heights,
    })
    .map_err(|error| JsValue::from_str(&error.to_string()))
}

#[wasm_bindgen(js_name = verifyRecord)]
/// Strictly parses and verifies a serialized ONO v1 record.
///
/// # Errors
///
/// Returns a JavaScript error when the record is malformed, unsupported, incorrectly
/// signed, or cannot be serialized across the WASM boundary.
pub fn verify_record(bytes: &[u8]) -> Result<JsValue, JsValue> {
    let parsed = SignedRecordV1::parse(bytes).map_err(js_error)?;
    serde_wasm_bindgen::to_value(&parsed).map_err(|error| JsValue::from_str(&error.to_string()))
}

/// Verifies block integrity and returns all valid ONO observations at a chain height.
///
/// # Errors
///
/// Returns a JavaScript error for invalid networks, malformed blocks, invalid proof of work,
/// bad Merkle roots, or serialization failures.
#[wasm_bindgen(js_name = parseBlock)]
pub fn parse_block(network: u8, height: u32, bytes: &[u8]) -> Result<JsValue, JsValue> {
    let network = Network::try_from(network).map_err(js_error)?;
    let observations = parse_block_observations(network, height, bytes).map_err(js_error)?;
    serde_wasm_bindgen::to_value(&observations)
        .map_err(|error| JsValue::from_str(&error.to_string()))
}

/// Verifies a contiguous sequence of 80-byte Bitcoin headers after a trusted checkpoint.
///
/// # Errors
///
/// Returns a JavaScript error for malformed serialization, linkage, difficulty, target, or
/// proof-of-work failure.
#[wasm_bindgen(js_name = verifyHeaderSegment)]
pub fn verify_header_segment_value(
    network: u8,
    checkpoint_height: u32,
    checkpoint_bytes: &[u8],
    epoch_boundary_height: u32,
    epoch_boundary_bytes: &[u8],
    header_bytes: &[u8],
) -> Result<(), JsValue> {
    if checkpoint_bytes.len() != 80
        || epoch_boundary_bytes.len() != 80
        || header_bytes.len() % 80 != 0
    {
        return Err(JsValue::from_str(
            "Bitcoin headers must be exact 80-byte records",
        ));
    }
    let checkpoint = bitcoin::consensus::deserialize(checkpoint_bytes)
        .map_err(|_| JsValue::from_str("malformed checkpoint header"))?;
    let epoch_boundary = bitcoin::consensus::deserialize(epoch_boundary_bytes)
        .map_err(|_| JsValue::from_str("malformed difficulty-boundary header"))?;
    let headers = header_bytes
        .chunks_exact(80)
        .map(|bytes| {
            bitcoin::consensus::deserialize(bytes)
                .map_err(|_| JsValue::from_str("malformed Bitcoin header"))
        })
        .collect::<Result<Vec<_>, _>>()?;
    verify_header_segment(
        Network::try_from(network).map_err(js_error)?,
        checkpoint_height,
        checkpoint,
        epoch_boundary_height,
        epoch_boundary,
        &headers,
    )
    .map_err(js_error)
}

/// Deterministically deduplicates, aggregates, and ranks verified observations.
///
/// # Errors
///
/// Returns a JavaScript error for malformed boundary data or checked arithmetic overflow.
#[wasm_bindgen(js_name = rankObservations)]
pub fn rank_observation_values(value: JsValue) -> Result<JsValue, JsValue> {
    let observations: Vec<Observation> = serde_wasm_bindgen::from_value(value)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    let board = rank_observations(&observations).map_err(js_error)?;
    serde_wasm_bindgen::to_value(&board).map_err(|error| JsValue::from_str(&error.to_string()))
}

/// Signs and serializes an exact ONO v1 record with a locally held ad key.
///
/// # Errors
///
/// Returns a JavaScript error for invalid enum values or incorrectly sized byte fields.
#[wasm_bindgen(js_name = signRecord)]
#[allow(clippy::too_many_arguments)]
pub fn sign_record(
    network: u8,
    scope: u8,
    epoch: u32,
    burn_sats: u64,
    nonce: &[u8],
    onion_key: &[u8],
    ad_secret: &[u8],
    manifest_hash: &[u8],
) -> Result<Vec<u8>, JsValue> {
    let signing_key = SigningKey::from_bytes(&array(ad_secret, "ad secret")?);
    let record = RecordV1 {
        network: Network::try_from(network).map_err(js_error)?,
        scope: Scope::try_from(scope).map_err(js_error)?,
        epoch_start: epoch,
        burn_sats,
        nonce: array(nonce, "nonce")?,
        onion_key: array(onion_key, "onion key")?,
        ad_key: signing_key.verifying_key().to_bytes(),
        manifest_hash: array(manifest_hash, "manifest hash")?,
    };
    Ok(record.sign(&signing_key).encode().to_vec())
}

/// Decodes and checksum-verifies a canonical onion v3 hostname.
///
/// # Errors
///
/// Returns a JavaScript error when the hostname, version, or checksum is invalid.
#[wasm_bindgen(js_name = decodeOnion)]
pub fn decode_onion(hostname: &str) -> Result<Vec<u8>, JsValue> {
    decode_onion_v3(hostname)
        .map(|key| key.to_vec())
        .map_err(js_error)
}

/// Reconstructs a canonical onion v3 hostname from its identity public key.
///
/// # Errors
///
/// Returns a JavaScript error when the public key is not exactly 32 bytes.
#[wasm_bindgen(js_name = encodeOnion)]
pub fn encode_onion(onion_key: &[u8]) -> Result<String, JsValue> {
    Ok(encode_onion_v3(&array(onion_key, "onion key")?))
}

/// Derives the Ed25519 ad public key from a locally held 32-byte secret.
///
/// # Errors
///
/// Returns a JavaScript error when the secret is not exactly 32 bytes.
#[wasm_bindgen(js_name = adPublicKey)]
pub fn ad_public_key(ad_secret: &[u8]) -> Result<Vec<u8>, JsValue> {
    Ok(SigningKey::from_bytes(&array(ad_secret, "ad secret")?)
        .verifying_key()
        .to_bytes()
        .to_vec())
}

/// Encrypts an ad secret for explicit backup using Argon2id and XChaCha20-Poly1305.
/// Salt and nonce must be generated with the browser CSPRNG.
///
/// # Errors
///
/// Returns a JavaScript error for wrong field lengths, password limits, or encryption failure.
#[wasm_bindgen(js_name = encryptAdKeyBundle)]
pub fn encrypt_ad_key_bundle_value(
    ad_secret: &[u8],
    password: &str,
    salt: &[u8],
    nonce: &[u8],
) -> Result<Vec<u8>, JsValue> {
    let bundle = encrypt_ad_key_bundle(
        &array(ad_secret, "ad secret")?,
        password.as_bytes(),
        array(salt, "key-bundle salt")?,
        array(nonce, "key-bundle nonce")?,
    )
    .map_err(js_error)?;
    Ok(bundle.encode().to_vec())
}

/// Authenticates and decrypts a v1 ad-key backup.
///
/// # Errors
///
/// Returns a uniform JavaScript error for malformed bytes, wrong password, or mutation.
#[wasm_bindgen(js_name = decryptAdKeyBundle)]
pub fn decrypt_ad_key_bundle_value(bytes: &[u8], password: &str) -> Result<Vec<u8>, JsValue> {
    let bundle = EncryptedAdKeyBundleV1::parse(bytes).map_err(js_error)?;
    let secret = decrypt_ad_key_bundle(&bundle, password.as_bytes()).map_err(js_error)?;
    Ok(secret.to_vec())
}

/// Reads the non-secret Ed25519 public key committed by an encrypted key bundle.
///
/// # Errors
///
/// Returns a JavaScript error for malformed or unsupported bundle bytes.
#[wasm_bindgen(js_name = keyBundlePublicKey)]
pub fn key_bundle_public_key(bytes: &[u8]) -> Result<Vec<u8>, JsValue> {
    Ok(EncryptedAdKeyBundleV1::parse(bytes)
        .map_err(js_error)?
        .public_key
        .to_vec())
}

#[derive(Serialize)]
struct EncodedManifestValue {
    bytes: Vec<u8>,
    hash: [u8; 32],
}

/// Validates and canonically encodes a v1 creative manifest.
///
/// # Errors
///
/// Returns a JavaScript error for invalid boundary data, text, categories, tags, languages,
/// images, canonical encoding, or total size.
#[wasm_bindgen(js_name = encodeManifest)]
pub fn encode_manifest_value(value: JsValue) -> Result<JsValue, JsValue> {
    let manifest: ManifestV1 = serde_wasm_bindgen::from_value(value)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    let bytes = manifest.encode_canonical().map_err(js_error)?;
    let hash = manifest.hash().map_err(js_error)?;
    serde_wasm_bindgen::to_value(&EncodedManifestValue { bytes, hash })
        .map_err(|error| JsValue::from_str(&error.to_string()))
}

/// Strictly verifies canonical manifest bytes against an expected SHA-256 commitment.
///
/// # Errors
///
/// Returns a JavaScript error for malformed/non-canonical manifests or hash mismatch.
#[wasm_bindgen(js_name = verifyManifest)]
pub fn verify_manifest_value(expected_hash: &[u8], bytes: &[u8]) -> Result<JsValue, JsValue> {
    let expected: [u8; 32] = array(expected_hash, "manifest hash")?;
    let manifest = ManifestV1::parse_canonical(bytes).map_err(js_error)?;
    if manifest.hash().map_err(js_error)? != expected {
        return Err(JsValue::from_str("manifest hash mismatch"));
    }
    serde_wasm_bindgen::to_value(&manifest).map_err(|error| JsValue::from_str(&error.to_string()))
}

/// Creates a canonical service-published delegation document.
///
/// # Errors
///
/// Returns a JavaScript error for invalid identity/key lengths, height bounds, duplicate keys,
/// excessive validity, or canonical encoding failure.
#[wasm_bindgen(js_name = encodeDelegation)]
pub fn encode_delegation_value(
    onion_key: &[u8],
    valid_from: u32,
    valid_until: u32,
    ad_keys_value: JsValue,
) -> Result<Vec<u8>, JsValue> {
    let ad_keys: Vec<Vec<u8>> = serde_wasm_bindgen::from_value(ad_keys_value)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    let delegation = DelegationV1 {
        onion_key: array(onion_key, "onion key")?,
        valid_from,
        valid_until,
        ad_keys: ad_keys
            .into_iter()
            .map(|key| array(&key, "ad key"))
            .collect::<Result<_, _>>()?,
    };
    delegation.encode_canonical().map_err(js_error)
}

/// Parses and verifies a Tor-observed delegation authorization.
///
/// # Errors
///
/// Returns a JavaScript error for non-canonical documents, identity/key mismatch, revocation,
/// or a height outside the authorization window.
#[wasm_bindgen(js_name = verifyDelegation)]
pub fn verify_delegation_value(
    bytes: &[u8],
    onion_key: &[u8],
    ad_key: &[u8],
    height: u32,
) -> Result<JsValue, JsValue> {
    let onion_key = array(onion_key, "onion key")?;
    let ad_key = array(ad_key, "ad key")?;
    let delegation = DelegationV1::parse_canonical(bytes).map_err(js_error)?;
    delegation
        .authorizes(&onion_key, &ad_key, height)
        .map_err(js_error)?;
    serde_wasm_bindgen::to_value(&delegation).map_err(|error| JsValue::from_str(&error.to_string()))
}

#[derive(Deserialize, Serialize)]
struct FundingInputValue {
    txid: String,
    vout: u32,
    value_sats: u64,
    script_pubkey_hex: String,
}

#[derive(Deserialize)]
struct FundingCandidateValue {
    #[serde(flatten)]
    input: FundingInputValue,
    confirmations: u32,
}

/// Selects a deterministic confirmed funding set without trusting JavaScript arithmetic.
///
/// # Errors
///
/// Returns a JavaScript error for malformed/duplicate/unconfirmed candidates, resource limits,
/// arithmetic overflow, or insufficient total value.
#[wasm_bindgen(js_name = selectFundingInputs)]
pub fn select_funding_input_values(value: JsValue, required_sats: u64) -> Result<JsValue, JsValue> {
    let values: Vec<FundingCandidateValue> = serde_wasm_bindgen::from_value(value)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    let candidates = values
        .into_iter()
        .map(|value| {
            Ok(FundingCandidate {
                input: funding_input(value.input)?,
                confirmations: value.confirmations,
            })
        })
        .collect::<Result<Vec<_>, JsValue>>()?;
    let selected = select_funding_inputs(candidates, required_sats).map_err(js_error)?;
    let output = selected
        .into_iter()
        .map(|input| FundingInputValue {
            txid: input.outpoint.txid.to_string(),
            vout: input.outpoint.vout,
            value_sats: input.witness_utxo.value.to_sat(),
            script_pubkey_hex: hex::encode(input.witness_utxo.script_pubkey.as_bytes()),
        })
        .collect::<Vec<_>>();
    serde_wasm_bindgen::to_value(&output).map_err(|error| JsValue::from_str(&error.to_string()))
}

#[derive(Serialize)]
struct BundleValue {
    primary_psbt: Vec<u8>,
    replacement_psbt: Vec<u8>,
    cancel_psbt: Vec<u8>,
    input_sats: u64,
    burn_sats: u64,
    primary_fee: u64,
    replacement_fee: u64,
    cancel_fee: u64,
}

/// Builds the primary, RBF replacement, and post-window cancel PSBT v0 bundle.
///
/// # Errors
///
/// Returns a JavaScript error for malformed funding data, invalid scripts/records, unsafe fee
/// ordering, unsupported inputs, overflow, or insufficient funds.
#[wasm_bindgen(js_name = buildSlotBundle)]
#[allow(clippy::too_many_arguments)]
pub fn build_slot_bundle_value(
    record_bytes: &[u8],
    funding_value: JsValue,
    change_script: &[u8],
    refund_script: &[u8],
    primary_fee: u64,
    replacement_fee: u64,
    cancel_fee: u64,
) -> Result<JsValue, JsValue> {
    let record = SignedRecordV1::parse(record_bytes).map_err(js_error)?;
    let values: Vec<FundingInputValue> = serde_wasm_bindgen::from_value(funding_value)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    let inputs: Vec<FundingInput> = values
        .into_iter()
        .map(funding_input)
        .collect::<Result<_, JsValue>>()?;
    let fees = SlotBundleFees {
        primary: primary_fee,
        replacement: replacement_fee,
        cancel: cancel_fee,
    };
    let bundle = build_slot_bundle(
        &record,
        &inputs,
        ScriptBuf::from_bytes(change_script.to_vec()),
        ScriptBuf::from_bytes(refund_script.to_vec()),
        fees,
    )
    .map_err(js_error)?;
    let value = BundleValue {
        primary_psbt: bundle.primary.serialize(),
        replacement_psbt: bundle.replacement.serialize(),
        cancel_psbt: bundle.cancel.serialize(),
        input_sats: bundle.input_sats,
        burn_sats: bundle.burn_sats,
        primary_fee,
        replacement_fee,
        cancel_fee,
    };
    serde_wasm_bindgen::to_value(&value).map_err(|error| JsValue::from_str(&error.to_string()))
}

fn funding_input(value: FundingInputValue) -> Result<FundingInput, JsValue> {
    let txid =
        Txid::from_str(&value.txid).map_err(|_| JsValue::from_str("invalid funding txid"))?;
    let script = hex::decode(value.script_pubkey_hex)
        .map_err(|_| JsValue::from_str("invalid funding script hex"))?;
    Ok(FundingInput {
        outpoint: OutPoint::new(txid, value.vout),
        witness_utxo: TxOut {
            value: Amount::from_sat(value.value_sats),
            script_pubkey: ScriptBuf::from_bytes(script),
        },
    })
}

/// Revalidates a wallet-finalized transaction against the exact reviewed PSBT.
///
/// # Errors
///
/// Returns a JavaScript error for malformed bytes, missing unlocking data, or mutation of any
/// input, sequence, output, version, or locktime.
#[wasm_bindgen(js_name = validateFinalizedTransaction)]
pub fn validate_finalized_transaction_value(
    psbt_bytes: &[u8],
    raw_transaction: &[u8],
) -> Result<String, JsValue> {
    let transaction =
        validate_finalized_transaction(psbt_bytes, raw_transaction).map_err(js_error)?;
    Ok(transaction.compute_txid().to_string())
}

/// Extracts a wallet-finalized PSBT and revalidates it against the reviewed PSBT.
///
/// # Errors
///
/// Returns a JavaScript error when the signed PSBT is malformed, not finalized, exceeds the
/// reviewed fee-rate safety limit, or changes any reviewed transaction field.
#[wasm_bindgen(js_name = extractFinalizedPsbt)]
pub fn extract_finalized_psbt(
    reviewed_psbt: &[u8],
    signed_psbt: &[u8],
) -> Result<Vec<u8>, JsValue> {
    extract_finalized_psbt_core(reviewed_psbt, signed_psbt).map_err(js_error)
}

/// Signs the content-store upload challenge without exposing the ad key.
///
/// # Errors
///
/// Returns a JavaScript error for wrong hash/key lengths or a malformed transaction ID.
#[wasm_bindgen(js_name = signContentUpload)]
pub fn sign_content_upload_value(
    secret: &[u8],
    manifest_hash: &[u8],
    txid: &str,
) -> Result<Vec<u8>, JsValue> {
    let secret = array(secret, "ad secret")?;
    let manifest_hash = array(manifest_hash, "manifest hash")?;
    let txid = Txid::from_str(txid).map_err(|_| JsValue::from_str("invalid commitment txid"))?;
    Ok(sign_content_upload(&secret, &manifest_hash, txid).to_vec())
}

fn js_error(error: impl std::fmt::Display) -> JsValue {
    JsValue::from_str(&error.to_string())
}

fn array<const N: usize>(bytes: &[u8], field: &str) -> Result<[u8; N], JsValue> {
    bytes
        .try_into()
        .map_err(|_| JsValue::from_str(&format!("{field} must be exactly {N} bytes")))
}
