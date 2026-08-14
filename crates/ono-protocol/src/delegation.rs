use crate::ProtocolError;
use minicbor::{Decoder, Encoder};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

pub const MAX_DELEGATION_SPAN: u32 = 12_960;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DelegationV1 {
    pub onion_key: [u8; 32],
    pub valid_from: u32,
    pub valid_until: u32,
    pub ad_keys: Vec<[u8; 32]>,
}

impl DelegationV1 {
    /// Validates height bounds, authorization count, and distinct ad keys.
    ///
    /// # Errors
    ///
    /// Returns a malformed or resource-limit error when the delegation violates v1 policy.
    pub fn validate(&self) -> Result<(), ProtocolError> {
        let span = self
            .valid_until
            .checked_sub(self.valid_from)
            .ok_or(ProtocolError::Malformed("delegation height order"))?;
        if span == 0 || span > MAX_DELEGATION_SPAN {
            return Err(ProtocolError::ResourceLimit("delegation validity span"));
        }
        if self.ad_keys.is_empty() || self.ad_keys.len() > 3 {
            return Err(ProtocolError::ResourceLimit("delegation ad keys"));
        }
        let unique: BTreeSet<_> = self.ad_keys.iter().collect();
        if unique.len() != self.ad_keys.len() {
            return Err(ProtocolError::Malformed("duplicate delegated ad key"));
        }
        Ok(())
    }

    /// Encodes canonical deterministic CBOR.
    ///
    /// # Errors
    ///
    /// Returns a validation or CBOR encoding error.
    pub fn encode_canonical(&self) -> Result<Vec<u8>, ProtocolError> {
        self.validate()?;
        let mut encoder = Encoder::new(Vec::new());
        encoder.map(5).map_err(cbor_encode_error)?;
        encoder
            .str("v")
            .and_then(|e| e.u8(1))
            .map_err(cbor_encode_error)?;
        encoder
            .str("ad_keys")
            .and_then(|e| e.array(u64::try_from(self.ad_keys.len()).unwrap_or(0)))
            .map_err(cbor_encode_error)?;
        for key in &self.ad_keys {
            encoder.bytes(key).map_err(cbor_encode_error)?;
        }
        encoder
            .str("onion_key")
            .and_then(|e| e.bytes(&self.onion_key))
            .map_err(cbor_encode_error)?;
        encoder
            .str("valid_from")
            .and_then(|e| e.u32(self.valid_from))
            .map_err(cbor_encode_error)?;
        encoder
            .str("valid_until")
            .and_then(|e| e.u32(self.valid_until))
            .map_err(cbor_encode_error)?;
        Ok(encoder.into_writer())
    }

    /// Strictly decodes a canonical v1 delegation document.
    ///
    /// # Errors
    ///
    /// Returns a malformed, unsupported, non-canonical, or resource-limit error.
    pub fn parse_canonical(bytes: &[u8]) -> Result<Self, ProtocolError> {
        if bytes.len() > 1_024 {
            return Err(ProtocolError::ResourceLimit("delegation bytes"));
        }
        let mut decoder = Decoder::new(bytes);
        let fields = decoder
            .map()
            .map_err(cbor_decode_error)?
            .ok_or(ProtocolError::NonCanonical)?;
        if fields != 5 {
            return Err(ProtocolError::Malformed("delegation fields"));
        }
        let mut version = None;
        let mut onion_key = None;
        let mut valid_from = None;
        let mut valid_until = None;
        let mut ad_keys = None;
        for _ in 0..fields {
            match decoder.str().map_err(cbor_decode_error)? {
                "v" => version = Some(decoder.u8().map_err(cbor_decode_error)?),
                "onion_key" => {
                    onion_key = Some(array(
                        decoder.bytes().map_err(cbor_decode_error)?,
                        "onion key",
                    )?);
                }
                "valid_from" => valid_from = Some(decoder.u32().map_err(cbor_decode_error)?),
                "valid_until" => valid_until = Some(decoder.u32().map_err(cbor_decode_error)?),
                "ad_keys" => {
                    let count = decoder
                        .array()
                        .map_err(cbor_decode_error)?
                        .ok_or(ProtocolError::NonCanonical)?;
                    if count > 3 {
                        return Err(ProtocolError::ResourceLimit("delegation ad keys"));
                    }
                    let mut keys = Vec::with_capacity(usize::try_from(count).unwrap_or(0));
                    for _ in 0..count {
                        keys.push(array(
                            decoder.bytes().map_err(cbor_decode_error)?,
                            "ad key",
                        )?);
                    }
                    ad_keys = Some(keys);
                }
                _ => return Err(ProtocolError::Unsupported("delegation field")),
            }
        }
        if decoder.position() != bytes.len() || version != Some(1) {
            return Err(ProtocolError::Malformed(
                "delegation version or trailing bytes",
            ));
        }
        let delegation = Self {
            onion_key: onion_key.ok_or(ProtocolError::Malformed("delegation onion key"))?,
            valid_from: valid_from.ok_or(ProtocolError::Malformed("delegation valid from"))?,
            valid_until: valid_until.ok_or(ProtocolError::Malformed("delegation valid until"))?,
            ad_keys: ad_keys.ok_or(ProtocolError::Malformed("delegation ad keys"))?,
        };
        if delegation.encode_canonical()?.as_slice() != bytes {
            return Err(ProtocolError::NonCanonical);
        }
        Ok(delegation)
    }

    /// Checks service identity, ad-key authorization, and current height.
    ///
    /// # Errors
    ///
    /// Returns the relevant ownership, key, or validity-window error.
    pub fn authorizes(
        &self,
        onion_key: &[u8; 32],
        ad_key: &[u8; 32],
        height: u32,
    ) -> Result<(), ProtocolError> {
        self.validate()?;
        if &self.onion_key != onion_key {
            return Err(ProtocolError::Malformed("delegation onion mismatch"));
        }
        if !self.ad_keys.contains(ad_key) {
            return Err(ProtocolError::InvalidSignature);
        }
        if height < self.valid_from || height >= self.valid_until {
            return Err(ProtocolError::WrongEpoch);
        }
        Ok(())
    }
}

fn array<const N: usize>(bytes: &[u8], field: &'static str) -> Result<[u8; N], ProtocolError> {
    bytes
        .try_into()
        .map_err(|_| ProtocolError::Malformed(field))
}

fn cbor_encode_error<T>(_: minicbor::encode::Error<T>) -> ProtocolError {
    ProtocolError::Malformed("delegation CBOR encode")
}

fn cbor_decode_error(_: minicbor::decode::Error) -> ProtocolError {
    ProtocolError::Malformed("delegation CBOR decode")
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::{Rng, RngCore, SeedableRng, rngs::StdRng};

    fn fixture() -> DelegationV1 {
        DelegationV1 {
            onion_key: [1; 32],
            valid_from: 324_000,
            valid_until: 328_320,
            ad_keys: vec![[2; 32], [3; 32]],
        }
    }

    #[test]
    fn canonical_round_trip_and_authorization() {
        let delegation = fixture();
        let bytes = delegation.encode_canonical().unwrap();
        assert_eq!(DelegationV1::parse_canonical(&bytes).unwrap(), delegation);
        assert!(delegation.authorizes(&[1; 32], &[2; 32], 324_001).is_ok());
        assert!(delegation.authorizes(&[1; 32], &[4; 32], 324_001).is_err());
    }

    #[test]
    fn rejects_duplicate_or_excessive_authorization() {
        let mut delegation = fixture();
        delegation.ad_keys = vec![[2; 32], [2; 32]];
        assert!(delegation.encode_canonical().is_err());
        delegation = fixture();
        delegation.valid_until = delegation.valid_from + MAX_DELEGATION_SPAN + 1;
        assert!(delegation.encode_canonical().is_err());
    }

    #[test]
    fn arbitrary_delegation_cbor_fails_closed_without_panicking() {
        let mut rng = StdRng::seed_from_u64(0x4f4e_4f00_4445_4c45);
        for _ in 0..5_000 {
            let mut bytes = vec![0_u8; rng.gen_range(0..=2_048)];
            rng.fill_bytes(&mut bytes);
            if let Ok(delegation) = DelegationV1::parse_canonical(&bytes) {
                assert_eq!(delegation.encode_canonical().unwrap(), bytes);
            }
        }
    }
}
