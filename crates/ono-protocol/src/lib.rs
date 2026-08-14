//! Canonical implementation of ONO protocol v1.

mod block;
mod content_upload;
mod delegation;
mod error;
mod header_chain;
mod key_bundle;
mod manifest;
mod onion;
mod ranking;
mod record;
mod timing;
mod tx_bundle;

pub use block::{parse_block_observations, parse_transaction_record};
pub use content_upload::{content_upload_digest, sign_content_upload, verify_content_upload};
pub use delegation::DelegationV1;
pub use error::ProtocolError;
pub use header_chain::verify_header_segment;
pub use key_bundle::{EncryptedAdKeyBundleV1, decrypt_ad_key_bundle, encrypt_ad_key_bundle};
pub use manifest::{MAX_MANIFEST_BYTES, ManifestV1};
pub use onion::{decode_onion_v3, encode_onion_v3};
pub use ranking::{BoardEntry, ChainPosition, Observation, rank_observations};
pub use record::{MAGIC, MIN_BURN_SATS, PAYLOAD_LEN, RecordV1, SignedRecordV1};
pub use timing::{Network, Scope, epoch_start, slots_for_epoch};
pub use tx_bundle::{
    FundingCandidate, FundingInput, SlotBundle, SlotBundleFees, build_slot_bundle,
    extract_finalized_psbt, select_funding_inputs, validate_finalized_transaction,
};
