use crate::{Network, ProtocolError, Scope, epoch_start, slots_for_epoch};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const PAYLOAD_LEN: usize = 196;
pub const MAGIC: [u8; 4] = *b"ONO\0";
pub const MIN_BURN_SATS: u64 = 1_000;
const SIGNED_PREFIX_LEN: usize = 132;
const SIGNATURE_DOMAIN: &[u8] = b"ONO ad record v1\0";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecordV1 {
    pub network: Network,
    pub scope: Scope,
    pub epoch_start: u32,
    pub burn_sats: u64,
    pub nonce: [u8; 16],
    pub onion_key: [u8; 32],
    pub ad_key: [u8; 32],
    pub manifest_hash: [u8; 32],
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SignedRecordV1 {
    pub record: RecordV1,
    #[serde(with = "signature_serde")]
    pub signature: [u8; 64],
}

impl RecordV1 {
    /// Checks the record against its containing output and canonical chain position.
    ///
    /// # Errors
    ///
    /// Returns the precise network, value, minimum, epoch, or slot validation error.
    pub fn validate_for_output(
        &self,
        chain_network: Network,
        confirmation_height: u32,
        output_value: u64,
    ) -> Result<(), ProtocolError> {
        if self.network != chain_network {
            return Err(ProtocolError::WrongNetwork);
        }
        if self.burn_sats < MIN_BURN_SATS {
            return Err(ProtocolError::BelowMinimum);
        }
        if self.burn_sats != output_value {
            return Err(ProtocolError::ValueMismatch);
        }
        let expected = epoch_start(chain_network, self.scope, confirmation_height)
            .ok_or(ProtocolError::WrongEpoch)?;
        if expected != self.epoch_start {
            return Err(ProtocolError::WrongEpoch);
        }
        let slots = slots_for_epoch(expected).ok_or(ProtocolError::WrongSlot)?;
        if !slots.contains(&confirmation_height) {
            return Err(ProtocolError::WrongSlot);
        }
        Ok(())
    }

    #[must_use]
    pub fn sign(&self, signing_key: &SigningKey) -> SignedRecordV1 {
        let prefix = self.encode_prefix();
        let digest = signature_digest(&prefix);
        let signature = signing_key.sign(&digest).to_bytes();
        SignedRecordV1 {
            record: self.clone(),
            signature,
        }
    }

    fn encode_prefix(&self) -> [u8; SIGNED_PREFIX_LEN] {
        let mut out = [0_u8; SIGNED_PREFIX_LEN];
        out[0..4].copy_from_slice(&MAGIC);
        out[4] = 1;
        out[5] = self.network as u8;
        out[6] = self.scope as u8;
        out[7] = 0;
        out[8..12].copy_from_slice(&self.epoch_start.to_be_bytes());
        out[12..20].copy_from_slice(&self.burn_sats.to_be_bytes());
        out[20..36].copy_from_slice(&self.nonce);
        out[36..68].copy_from_slice(&self.onion_key);
        out[68..100].copy_from_slice(&self.ad_key);
        out[100..132].copy_from_slice(&self.manifest_hash);
        out
    }
}

impl SignedRecordV1 {
    #[must_use]
    pub fn encode(&self) -> [u8; PAYLOAD_LEN] {
        let mut out = [0_u8; PAYLOAD_LEN];
        out[..SIGNED_PREFIX_LEN].copy_from_slice(&self.record.encode_prefix());
        out[SIGNED_PREFIX_LEN..].copy_from_slice(&self.signature);
        out
    }

    /// Strictly parses and verifies an exact v1 payload.
    ///
    /// # Errors
    ///
    /// Returns a malformed, unsupported, or signature error without yielding a partial
    /// trusted record.
    pub fn parse(bytes: &[u8]) -> Result<Self, ProtocolError> {
        if bytes.len() != PAYLOAD_LEN {
            return Err(ProtocolError::Malformed("record length"));
        }
        if bytes[0..4] != MAGIC {
            return Err(ProtocolError::Malformed("magic"));
        }
        if bytes[4] != 1 {
            return Err(ProtocolError::Unsupported("version"));
        }
        if bytes[7] != 0 {
            return Err(ProtocolError::Unsupported("flags"));
        }
        let record = RecordV1 {
            network: Network::try_from(bytes[5])?,
            scope: Scope::try_from(bytes[6])?,
            epoch_start: u32::from_be_bytes(copy_array(&bytes[8..12])),
            burn_sats: u64::from_be_bytes(copy_array(&bytes[12..20])),
            nonce: copy_array(&bytes[20..36]),
            onion_key: copy_array(&bytes[36..68]),
            ad_key: copy_array(&bytes[68..100]),
            manifest_hash: copy_array(&bytes[100..132]),
        };
        let signed = Self {
            record,
            signature: copy_array(&bytes[132..196]),
        };
        signed.verify()?;
        Ok(signed)
    }

    /// Verifies the domain-separated Ed25519 record signature.
    ///
    /// # Errors
    ///
    /// Returns [`ProtocolError::InvalidSignature`] for invalid keys or signatures.
    pub fn verify(&self) -> Result<(), ProtocolError> {
        let key = VerifyingKey::from_bytes(&self.record.ad_key)
            .map_err(|_| ProtocolError::InvalidSignature)?;
        let signature = Signature::from_bytes(&self.signature);
        key.verify(&signature_digest(&self.record.encode_prefix()), &signature)
            .map_err(|_| ProtocolError::InvalidSignature)
    }
}

fn signature_digest(prefix: &[u8; SIGNED_PREFIX_LEN]) -> [u8; 32] {
    Sha256::digest([SIGNATURE_DOMAIN, prefix].concat()).into()
}

fn copy_array<const N: usize>(bytes: &[u8]) -> [u8; N] {
    let mut result = [0_u8; N];
    result.copy_from_slice(bytes);
    result
}

mod signature_serde {
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S>(value: &[u8; 64], serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_bytes(value)
    }

    pub fn deserialize<'de, D>(deserializer: D) -> Result<[u8; 64], D::Error>
    where
        D: Deserializer<'de>,
    {
        let bytes: Vec<u8> = Deserialize::deserialize(deserializer)?;
        bytes.try_into().map_err(|bytes: Vec<u8>| {
            serde::de::Error::invalid_length(bytes.len(), &"exactly 64 signature bytes")
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (RecordV1, SigningKey) {
        let key = SigningKey::from_bytes(&[7; 32]);
        (
            RecordV1 {
                network: Network::Signet,
                scope: Scope::Daily,
                epoch_start: 324_000,
                burn_sats: 50_000,
                nonce: [1; 16],
                onion_key: [2; 32],
                ad_key: key.verifying_key().to_bytes(),
                manifest_hash: [3; 32],
            },
            key,
        )
    }

    #[test]
    fn signed_record_round_trip() {
        let (record, key) = fixture();
        let bytes = record.sign(&key).encode();
        assert_eq!(bytes.len(), PAYLOAD_LEN);
        assert_eq!(SignedRecordV1::parse(&bytes).unwrap().record, record);
    }

    #[test]
    fn mutation_breaks_signature() {
        let (record, key) = fixture();
        let mut bytes = record.sign(&key).encode();
        bytes[100] ^= 1;
        assert_eq!(
            SignedRecordV1::parse(&bytes),
            Err(ProtocolError::InvalidSignature)
        );
    }

    #[test]
    fn every_single_byte_mutation_of_a_signed_record_fails_closed() {
        let (record, key) = fixture();
        let original = record.sign(&key).encode();
        for index in 0..PAYLOAD_LEN {
            let mut mutated = original;
            mutated[index] ^= 0x01;
            assert!(
                SignedRecordV1::parse(&mutated).is_err(),
                "mutation at byte {index} was accepted"
            );
        }
    }

    #[test]
    fn output_and_slot_are_checked() {
        let (record, _) = fixture();
        assert!(
            record
                .validate_for_output(Network::Signet, 324_001, 50_000)
                .is_ok()
        );
        assert_eq!(
            record.validate_for_output(Network::Signet, 324_000, 50_000),
            Err(ProtocolError::WrongSlot)
        );
        assert_eq!(
            record.validate_for_output(Network::Signet, 324_001, 49_999),
            Err(ProtocolError::ValueMismatch)
        );
    }
}
