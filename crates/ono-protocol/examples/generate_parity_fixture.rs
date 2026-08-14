use bitcoin::absolute::LockTime;
use bitcoin::block::{Header, Version as BlockVersion};
use bitcoin::consensus::encode::serialize;
use bitcoin::hash_types::{BlockHash, TxMerkleNode};
use bitcoin::hashes::Hash;
use bitcoin::transaction::Version as TransactionVersion;
use bitcoin::{Amount, Block, CompactTarget, ScriptBuf, Transaction, TxOut};
use ed25519_dalek::SigningKey;
use ono_protocol::{Network, RecordV1, Scope, parse_block_observations, rank_observations};
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    network_byte: u8,
    height: u32,
    raw_block_hex: String,
    expected_observations: usize,
    expected_board: Vec<ExpectedBoardEntry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExpectedBoardEntry {
    onion_key_hex: String,
    total_burn_sats: u64,
    earliest_tx_index: u32,
    latest_tx_index: u32,
    manifest_hash_hex: String,
    ad_key_hex: String,
    contribution_count: u32,
}

fn main() {
    let signing_key = SigningKey::from_bytes(&[1; 32]);
    let onion_key = [2; 32];
    let transactions =
        [(2_000, 3_u8, 1_u8), (3_000, 4_u8, 2_u8)].map(|(burn_sats, manifest, nonce)| {
            let record = RecordV1 {
                network: Network::Regtest,
                scope: Scope::Hourly,
                epoch_start: 0,
                burn_sats,
                nonce: [nonce; 16],
                onion_key,
                ad_key: signing_key.verifying_key().to_bytes(),
                manifest_hash: [manifest; 32],
            }
            .sign(&signing_key)
            .encode();
            let mut script = vec![0x6a, 0x4c, 196];
            script.extend_from_slice(&record);
            Transaction {
                version: TransactionVersion::TWO,
                lock_time: LockTime::ZERO,
                input: vec![],
                output: vec![TxOut {
                    value: Amount::from_sat(burn_sats),
                    script_pubkey: ScriptBuf::from_bytes(script),
                }],
            }
        });
    let mut block = Block {
        header: Header {
            version: BlockVersion::ONE,
            prev_blockhash: BlockHash::all_zeros(),
            merkle_root: TxMerkleNode::all_zeros(),
            time: 1_700_000_000,
            bits: CompactTarget::from_consensus(0x207f_ffff),
            nonce: 0,
        },
        txdata: transactions.to_vec(),
    };
    block.header.merkle_root = block.compute_merkle_root().expect("transactions");
    while block.header.validate_pow(block.header.target()).is_err() {
        block.header.nonce = block.header.nonce.checked_add(1).expect("regtest nonce");
    }
    let raw = serialize(&block);
    let observations = parse_block_observations(Network::Regtest, 1, &raw).expect("valid block");
    let board = rank_observations(&observations).expect("ranked board");
    let expected_board = board
        .into_iter()
        .map(|entry| ExpectedBoardEntry {
            onion_key_hex: hex::encode(entry.onion_key),
            total_burn_sats: entry.total_burn_sats,
            earliest_tx_index: entry.earliest_position.tx_index,
            latest_tx_index: entry.latest_position.tx_index,
            manifest_hash_hex: hex::encode(entry.manifest_hash),
            ad_key_hex: hex::encode(entry.ad_key),
            contribution_count: entry.contribution_count,
        })
        .collect();
    println!(
        "{}",
        serde_json::to_string_pretty(&Fixture {
            network_byte: Network::Regtest as u8,
            height: 1,
            raw_block_hex: hex::encode(raw),
            expected_observations: observations.len(),
            expected_board,
        })
        .expect("fixture JSON")
    );
}
