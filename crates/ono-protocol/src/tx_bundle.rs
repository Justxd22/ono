use crate::{MIN_BURN_SATS, ProtocolError, SignedRecordV1};
use bitcoin::absolute::LockTime;
use bitcoin::consensus::deserialize;
use bitcoin::opcodes::all::OP_RETURN;
use bitcoin::psbt::Psbt;
use bitcoin::script::{Builder, PushBytesBuf};
use bitcoin::transaction::Version;
use bitcoin::{Amount, OutPoint, ScriptBuf, Sequence, Transaction, TxIn, TxOut, Witness};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FundingInput {
    pub outpoint: OutPoint,
    pub witness_utxo: TxOut,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FundingCandidate {
    pub input: FundingInput,
    pub confirmations: u32,
}

/// Selects confirmed funding deterministically while minimizing cluster merges.
///
/// A smallest sufficient single UTXO is preferred. Otherwise candidates are selected
/// largest-first to minimize input count, with outpoint ordering as the stable tie-breaker.
///
/// # Errors
///
/// Returns a malformed/resource error for empty, duplicate, unconfirmed, zero-valued, or
/// excessive candidate sets, and insufficient funds when their sum cannot meet `required_sats`.
pub fn select_funding_inputs(
    mut candidates: Vec<FundingCandidate>,
    required_sats: u64,
) -> Result<Vec<FundingInput>, ProtocolError> {
    if required_sats == 0 {
        return Err(ProtocolError::Malformed("zero funding target"));
    }
    if candidates.is_empty() || candidates.len() > 1_000 {
        return Err(ProtocolError::ResourceLimit("funding candidate count"));
    }
    candidates.sort_by_key(|candidate| candidate.input.outpoint);
    for pair in candidates.windows(2) {
        if pair[0].input.outpoint == pair[1].input.outpoint {
            return Err(ProtocolError::Malformed("duplicate funding outpoint"));
        }
    }
    if candidates.iter().any(|candidate| {
        candidate.confirmations == 0 || candidate.input.witness_utxo.value.to_sat() == 0
    }) {
        return Err(ProtocolError::Malformed(
            "unconfirmed or empty funding candidate",
        ));
    }
    if let Some(candidate) = candidates
        .iter()
        .filter(|candidate| candidate.input.witness_utxo.value.to_sat() >= required_sats)
        .min_by_key(|candidate| {
            (
                candidate.input.witness_utxo.value.to_sat(),
                candidate.input.outpoint,
            )
        })
    {
        return Ok(vec![candidate.input.clone()]);
    }
    candidates.sort_by_key(|candidate| {
        (
            std::cmp::Reverse(candidate.input.witness_utxo.value.to_sat()),
            candidate.input.outpoint,
        )
    });
    let mut total = 0_u64;
    let mut selected = Vec::new();
    for candidate in candidates {
        if selected.len() == 50 {
            return Err(ProtocolError::ResourceLimit("selected funding input count"));
        }
        total = total
            .checked_add(candidate.input.witness_utxo.value.to_sat())
            .ok_or(ProtocolError::Overflow)?;
        selected.push(candidate.input);
        if total >= required_sats {
            return Ok(selected);
        }
    }
    Err(ProtocolError::Malformed("insufficient funding"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SlotBundleFees {
    pub primary: u64,
    pub replacement: u64,
    pub cancel: u64,
}

#[derive(Debug, Clone)]
pub struct SlotBundle {
    pub primary: Psbt,
    pub replacement: Psbt,
    pub cancel: Psbt,
    pub input_sats: u64,
    pub burn_sats: u64,
    pub fees: SlotBundleFees,
}

/// Constructs three mutually conflicting PSBT v0 transactions for a two-slot ONO burn.
///
/// All transactions spend the same confirmed witness UTXOs. Primary and replacement carry
/// identical signed ONO bytes and burn value; replacement pays a higher fee. Cancel has no
/// ONO output, pays the highest fee, and is height-locked so it cannot confirm in either slot.
///
/// # Errors
///
/// Returns a precise validation, overflow, unsupported-input, or insufficient-funds error.
pub fn build_slot_bundle(
    record: &SignedRecordV1,
    inputs: &[FundingInput],
    change_script: ScriptBuf,
    refund_script: ScriptBuf,
    fees: SlotBundleFees,
) -> Result<SlotBundle, ProtocolError> {
    record.verify()?;
    if record.record.burn_sats < MIN_BURN_SATS {
        return Err(ProtocolError::BelowMinimum);
    }
    if inputs.is_empty() {
        return Err(ProtocolError::Malformed("funding inputs"));
    }
    if !(fees.primary < fees.replacement && fees.replacement < fees.cancel) {
        return Err(ProtocolError::Malformed("bundle fee ordering"));
    }
    if change_script.is_empty() || refund_script.is_empty() {
        return Err(ProtocolError::Malformed("change or refund script"));
    }
    for input in inputs {
        let script = &input.witness_utxo.script_pubkey;
        if !(script.is_p2wpkh() || script.is_p2wsh() || script.is_p2tr()) {
            return Err(ProtocolError::Unsupported("non-witness funding input"));
        }
    }
    let input_sats = inputs.iter().try_fold(0_u64, |sum, input| {
        sum.checked_add(input.witness_utxo.value.to_sat())
            .ok_or(ProtocolError::Overflow)
    })?;
    let burn_sats = record.record.burn_sats;
    let primary_change = spendable_change(input_sats, burn_sats, fees.primary)?;
    let replacement_change = spendable_change(input_sats, burn_sats, fees.replacement)?;
    let cancel_refund = input_sats
        .checked_sub(fees.cancel)
        .ok_or(ProtocolError::Malformed("insufficient cancel funds"))?;
    if cancel_refund == 0 {
        return Err(ProtocolError::Malformed("empty cancel refund"));
    }

    let push = PushBytesBuf::try_from(record.encode().to_vec())
        .map_err(|_| ProtocolError::Malformed("record push bytes"))?;
    let burn_script = Builder::new()
        .push_opcode(OP_RETURN)
        .push_slice(push)
        .into_script();
    let primary_lock = LockTime::from_height(record.record.epoch_start)
        .map_err(|_| ProtocolError::Malformed("epoch locktime"))?;
    let cancel_height = record
        .record
        .epoch_start
        .checked_add(2)
        .ok_or(ProtocolError::Overflow)?;
    let cancel_lock = LockTime::from_height(cancel_height)
        .map_err(|_| ProtocolError::Malformed("cancel locktime"))?;

    let primary_tx = transaction(
        inputs,
        primary_lock,
        vec![
            TxOut {
                value: Amount::from_sat(burn_sats),
                script_pubkey: burn_script.clone(),
            },
            TxOut {
                value: Amount::from_sat(primary_change),
                script_pubkey: change_script.clone(),
            },
        ],
    );
    let replacement_tx = transaction(
        inputs,
        primary_lock,
        vec![
            TxOut {
                value: Amount::from_sat(burn_sats),
                script_pubkey: burn_script,
            },
            TxOut {
                value: Amount::from_sat(replacement_change),
                script_pubkey: change_script,
            },
        ],
    );
    let cancel_tx = transaction(
        inputs,
        cancel_lock,
        vec![TxOut {
            value: Amount::from_sat(cancel_refund),
            script_pubkey: refund_script,
        }],
    );

    Ok(SlotBundle {
        primary: psbt(primary_tx, inputs)?,
        replacement: psbt(replacement_tx, inputs)?,
        cancel: psbt(cancel_tx, inputs)?,
        input_sats,
        burn_sats,
        fees,
    })
}

/// Verifies that a wallet-finalized transaction preserves every reviewed transaction field.
///
/// Only `script_sig` and witness data may differ from the unsigned PSBT transaction. This catches
/// wallet/provider substitution of inputs, sequences, outputs, values, scripts, version, or
/// locktime before broadcast.
///
/// # Errors
///
/// Returns a malformed or value-mismatch error for invalid PSBT/transaction bytes, absent
/// unlocking data, or any reviewed-semantic mutation.
pub fn validate_finalized_transaction(
    psbt_bytes: &[u8],
    raw_transaction: &[u8],
) -> Result<Transaction, ProtocolError> {
    let psbt =
        Psbt::deserialize(psbt_bytes).map_err(|_| ProtocolError::Malformed("PSBT v0 bytes"))?;
    let transaction: Transaction = deserialize(raw_transaction)
        .map_err(|_| ProtocolError::Malformed("finalized transaction bytes"))?;
    let expected = &psbt.unsigned_tx;
    if transaction.version != expected.version
        || transaction.lock_time != expected.lock_time
        || transaction.output != expected.output
        || transaction.input.len() != expected.input.len()
    {
        return Err(ProtocolError::ValueMismatch);
    }
    for (actual, reviewed) in transaction.input.iter().zip(&expected.input) {
        if actual.previous_output != reviewed.previous_output
            || actual.sequence != reviewed.sequence
        {
            return Err(ProtocolError::ValueMismatch);
        }
        if actual.script_sig.is_empty() && actual.witness.is_empty() {
            return Err(ProtocolError::Malformed("transaction is not finalized"));
        }
    }
    Ok(transaction)
}

/// Extracts a finalized wallet PSBT and proves it preserves the reviewed transaction.
///
/// # Errors
///
/// Returns a malformed error for invalid/unfinalized PSBT bytes or unsafe extraction fees, and
/// the precise semantic validation error when the wallet changed the reviewed transaction.
pub fn extract_finalized_psbt(
    reviewed_psbt: &[u8],
    signed_psbt: &[u8],
) -> Result<Vec<u8>, ProtocolError> {
    let signed =
        Psbt::deserialize(signed_psbt).map_err(|_| ProtocolError::Malformed("signed PSBT"))?;
    let transaction = signed
        .extract_tx()
        .map_err(|_| ProtocolError::Malformed("signed PSBT is not finalized or fee is unsafe"))?;
    let raw = bitcoin::consensus::serialize(&transaction);
    validate_finalized_transaction(reviewed_psbt, &raw)?;
    Ok(raw)
}

fn spendable_change(input: u64, burn: u64, fee: u64) -> Result<u64, ProtocolError> {
    let spent = burn.checked_add(fee).ok_or(ProtocolError::Overflow)?;
    let change = input
        .checked_sub(spent)
        .ok_or(ProtocolError::Malformed("insufficient burn funds"))?;
    if change == 0 {
        return Err(ProtocolError::Malformed("empty change output"));
    }
    Ok(change)
}

fn transaction(inputs: &[FundingInput], lock_time: LockTime, output: Vec<TxOut>) -> Transaction {
    Transaction {
        version: Version::TWO,
        lock_time,
        input: inputs
            .iter()
            .map(|input| TxIn {
                previous_output: input.outpoint,
                script_sig: ScriptBuf::new(),
                sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                witness: Witness::new(),
            })
            .collect(),
        output,
    }
}

fn psbt(transaction: Transaction, inputs: &[FundingInput]) -> Result<Psbt, ProtocolError> {
    let mut psbt = Psbt::from_unsigned_tx(transaction)
        .map_err(|_| ProtocolError::Malformed("unsigned PSBT transaction"))?;
    for (psbt_input, funding) in psbt.inputs.iter_mut().zip(inputs) {
        psbt_input.witness_utxo = Some(funding.witness_utxo.clone());
    }
    Ok(psbt)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Network, RecordV1, Scope};
    use bitcoin::hashes::Hash;
    use bitcoin::{Txid, WPubkeyHash};
    use ed25519_dalek::SigningKey;

    fn fixture() -> (SignedRecordV1, Vec<FundingInput>, ScriptBuf) {
        let signing_key = SigningKey::from_bytes(&[7; 32]);
        let record = RecordV1 {
            network: Network::Signet,
            scope: Scope::Hourly,
            epoch_start: 324_000,
            burn_sats: 50_000,
            nonce: [1; 16],
            onion_key: [2; 32],
            ad_key: signing_key.verifying_key().to_bytes(),
            manifest_hash: [3; 32],
        }
        .sign(&signing_key);
        let script = ScriptBuf::new_p2wpkh(&WPubkeyHash::from_byte_array([4; 20]));
        let input = FundingInput {
            outpoint: OutPoint::new(Txid::from_byte_array([5; 32]), 1),
            witness_utxo: TxOut {
                value: Amount::from_sat(100_000),
                script_pubkey: script.clone(),
            },
        };
        (record, vec![input], script)
    }

    #[test]
    fn bundle_has_shared_inputs_ordered_fees_and_post_window_cancel() {
        let (record, inputs, script) = fixture();
        let bundle = build_slot_bundle(
            &record,
            &inputs,
            script.clone(),
            script,
            SlotBundleFees {
                primary: 1_000,
                replacement: 2_000,
                cancel: 3_000,
            },
        )
        .unwrap();
        assert_eq!(
            bundle.primary.unsigned_tx.input,
            bundle.replacement.unsigned_tx.input
        );
        assert_eq!(
            bundle.primary.unsigned_tx.input,
            bundle.cancel.unsigned_tx.input
        );
        assert_eq!(bundle.primary.unsigned_tx.output[0].value.to_sat(), 50_000);
        assert_eq!(bundle.primary.unsigned_tx.output[1].value.to_sat(), 49_000);
        assert_eq!(
            bundle.replacement.unsigned_tx.output[1].value.to_sat(),
            48_000
        );
        assert_eq!(bundle.cancel.unsigned_tx.output[0].value.to_sat(), 97_000);
        assert_eq!(
            bundle.primary.unsigned_tx.lock_time.to_consensus_u32(),
            324_000
        );
        assert_eq!(
            bundle.cancel.unsigned_tx.lock_time.to_consensus_u32(),
            324_002
        );
        assert!(
            bundle
                .cancel
                .unsigned_tx
                .output
                .iter()
                .all(|output| !output.script_pubkey.is_op_return())
        );
        let (parsed, output_index) =
            crate::parse_transaction_record(Network::Signet, &bundle.primary.unsigned_tx).unwrap();
        assert_eq!(parsed, record);
        assert_eq!(output_index, 0);
    }

    #[test]
    fn rejects_non_increasing_fees() {
        let (record, inputs, script) = fixture();
        let result = build_slot_bundle(
            &record,
            &inputs,
            script.clone(),
            script,
            SlotBundleFees {
                primary: 1_000,
                replacement: 1_000,
                cancel: 2_000,
            },
        );
        assert_eq!(
            result.unwrap_err(),
            ProtocolError::Malformed("bundle fee ordering")
        );
    }

    #[test]
    fn finalized_validation_rejects_semantic_mutation() {
        let (record, inputs, script) = fixture();
        let bundle = build_slot_bundle(
            &record,
            &inputs,
            script.clone(),
            script,
            SlotBundleFees {
                primary: 1_000,
                replacement: 2_000,
                cancel: 3_000,
            },
        )
        .unwrap();
        let mut finalized = bundle.primary.unsigned_tx.clone();
        finalized.input[0].witness.push([1]);
        let raw = bitcoin::consensus::serialize(&finalized);
        assert!(validate_finalized_transaction(&bundle.primary.serialize(), &raw).is_ok());
        finalized.output[0].value = Amount::from_sat(49_999);
        let raw = bitcoin::consensus::serialize(&finalized);
        assert_eq!(
            validate_finalized_transaction(&bundle.primary.serialize(), &raw),
            Err(ProtocolError::ValueMismatch)
        );
    }

    #[test]
    fn finalized_psbt_extraction_requires_unlocking_data_and_review_match() {
        let (record, inputs, script) = fixture();
        let bundle = build_slot_bundle(
            &record,
            &inputs,
            script.clone(),
            script,
            SlotBundleFees {
                primary: 1_000,
                replacement: 2_000,
                cancel: 3_000,
            },
        )
        .unwrap();
        assert!(
            extract_finalized_psbt(&bundle.primary.serialize(), &bundle.primary.serialize())
                .is_err()
        );
        let mut signed = bundle.primary.clone();
        signed.inputs[0].final_script_witness = Some(Witness::from_slice(&[&[1_u8][..]]));
        let raw = extract_finalized_psbt(&bundle.primary.serialize(), &signed.serialize()).unwrap();
        assert!(validate_finalized_transaction(&bundle.primary.serialize(), &raw).is_ok());
        signed.unsigned_tx.output[0].value = Amount::from_sat(49_999);
        assert_eq!(
            extract_finalized_psbt(&bundle.primary.serialize(), &signed.serialize()),
            Err(ProtocolError::ValueMismatch)
        );
    }

    #[test]
    fn funding_selection_prefers_one_coin_then_minimum_input_count() {
        let (_, inputs, _) = fixture();
        let candidate = |vout, value| FundingCandidate {
            input: FundingInput {
                outpoint: OutPoint::new(inputs[0].outpoint.txid, vout),
                witness_utxo: TxOut {
                    value: Amount::from_sat(value),
                    script_pubkey: ScriptBuf::new(),
                },
            },
            confirmations: 2,
        };
        let values = vec![
            candidate(0, 4_000),
            candidate(1, 7_000),
            candidate(2, 5_000),
        ];
        let selected = select_funding_inputs(values.clone(), 4_500).unwrap();
        assert_eq!(selected[0].witness_utxo.value.to_sat(), 5_000);
        let selected = select_funding_inputs(values, 10_000).unwrap();
        assert_eq!(
            selected
                .iter()
                .map(|input| input.witness_utxo.value.to_sat())
                .collect::<Vec<_>>(),
            vec![7_000, 5_000]
        );
    }

    #[test]
    fn funding_selection_rejects_unconfirmed_duplicates_and_too_many_inputs() {
        let (_, inputs, _) = fixture();
        let candidate = FundingCandidate {
            input: inputs[0].clone(),
            confirmations: 0,
        };
        assert!(select_funding_inputs(vec![candidate.clone()], 1).is_err());
        let mut confirmed = candidate;
        confirmed.confirmations = 1;
        assert!(select_funding_inputs(vec![confirmed.clone(), confirmed], 1).is_err());
    }
}
