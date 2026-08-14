use crate::ProtocolError;
use minicbor::{Decoder, Encoder, data::Type};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const MAX_MANIFEST_BYTES: usize = 256 * 1024;
const MAX_ICON_BYTES: usize = 32 * 1024;
const MAX_BANNER_BYTES: usize = 192 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManifestV1 {
    pub title: String,
    pub summary: String,
    pub description: String,
    pub category: u8,
    pub tags: Vec<String>,
    pub languages: Vec<String>,
    pub icon: Option<Vec<u8>>,
    pub banner: Option<Vec<u8>>,
}

impl ManifestV1 {
    /// Validates all bounded v1 creative fields.
    ///
    /// # Errors
    ///
    /// Returns [`ProtocolError::ResourceLimit`], [`ProtocolError::Malformed`], or
    /// [`ProtocolError::Unsupported`] when a field violates the v1 contract.
    pub fn validate(&self) -> Result<(), ProtocolError> {
        validate_text(&self.title, 1, 80, false, "title")?;
        validate_text(&self.summary, 1, 200, false, "summary")?;
        validate_text(&self.description, 0, 2_000, true, "description")?;
        if self.category > 9 {
            return Err(ProtocolError::Unsupported("manifest category"));
        }
        if self.tags.len() > 5 {
            return Err(ProtocolError::ResourceLimit("manifest tags"));
        }
        for tag in &self.tags {
            validate_text(tag, 1, 24, false, "tag")?;
        }
        if self.languages.is_empty() || self.languages.len() > 5 {
            return Err(ProtocolError::ResourceLimit("manifest languages"));
        }
        for language in &self.languages {
            if !is_basic_bcp47(language) {
                return Err(ProtocolError::Malformed("language tag"));
            }
        }
        validate_image(self.icon.as_deref(), MAX_ICON_BYTES, "icon")?;
        validate_image(self.banner.as_deref(), MAX_BANNER_BYTES, "banner")?;
        Ok(())
    }

    /// Encodes deterministic canonical CBOR and enforces the total size limit.
    ///
    /// # Errors
    ///
    /// Returns a field validation, CBOR encoding, or total resource-limit error.
    pub fn encode_canonical(&self) -> Result<Vec<u8>, ProtocolError> {
        self.validate()?;
        let mut encoder = Encoder::new(Vec::new());
        encoder.map(9).map_err(cbor_error)?;
        encoder.str("v").and_then(|e| e.u8(1)).map_err(cbor_error)?;
        encode_optional_bytes(&mut encoder, "icon", self.icon.as_deref())?;
        encode_text_array(&mut encoder, "tags", &self.tags)?;
        encoder
            .str("title")
            .and_then(|e| e.str(&self.title))
            .map_err(cbor_error)?;
        encode_optional_bytes(&mut encoder, "banner", self.banner.as_deref())?;
        encoder
            .str("summary")
            .and_then(|e| e.str(&self.summary))
            .map_err(cbor_error)?;
        encoder
            .str("category")
            .and_then(|e| e.u8(self.category))
            .map_err(cbor_error)?;
        encode_text_array(&mut encoder, "languages", &self.languages)?;
        encoder
            .str("description")
            .and_then(|e| e.str(&self.description))
            .map_err(cbor_error)?;
        let bytes = encoder.into_writer();
        if bytes.len() > MAX_MANIFEST_BYTES {
            return Err(ProtocolError::ResourceLimit("manifest bytes"));
        }
        Ok(bytes)
    }

    /// Strictly decodes a canonical v1 manifest.
    ///
    /// # Errors
    ///
    /// Returns a malformed, non-canonical, unsupported, or resource-limit error.
    pub fn parse_canonical(bytes: &[u8]) -> Result<Self, ProtocolError> {
        if bytes.len() > MAX_MANIFEST_BYTES {
            return Err(ProtocolError::ResourceLimit("manifest bytes"));
        }
        let mut decoder = Decoder::new(bytes);
        let fields = decoder
            .map()
            .map_err(cbor_decode_error)?
            .ok_or(ProtocolError::NonCanonical)?;
        if fields != 9 {
            return Err(ProtocolError::Malformed("manifest fields"));
        }
        let mut version = None;
        let mut title = None;
        let mut summary = None;
        let mut description = None;
        let mut category = None;
        let mut tags = None;
        let mut languages = None;
        let mut icon = None;
        let mut banner = None;
        for _ in 0..fields {
            match decoder.str().map_err(cbor_decode_error)? {
                "v" => version = Some(decoder.u8().map_err(cbor_decode_error)?),
                "title" => title = Some(decoder.str().map_err(cbor_decode_error)?.to_owned()),
                "summary" => summary = Some(decoder.str().map_err(cbor_decode_error)?.to_owned()),
                "description" => {
                    description = Some(decoder.str().map_err(cbor_decode_error)?.to_owned());
                }
                "category" => category = Some(decoder.u8().map_err(cbor_decode_error)?),
                "tags" => tags = Some(decode_text_array(&mut decoder)?),
                "languages" => languages = Some(decode_text_array(&mut decoder)?),
                "icon" => icon = Some(decode_optional_bytes(&mut decoder)?),
                "banner" => banner = Some(decode_optional_bytes(&mut decoder)?),
                _ => return Err(ProtocolError::Unsupported("manifest field")),
            }
        }
        if decoder.position() != bytes.len() || version != Some(1) {
            return Err(ProtocolError::Malformed(
                "manifest version or trailing bytes",
            ));
        }
        let manifest = Self {
            title: title.ok_or(ProtocolError::Malformed("manifest title"))?,
            summary: summary.ok_or(ProtocolError::Malformed("manifest summary"))?,
            description: description.ok_or(ProtocolError::Malformed("manifest description"))?,
            category: category.ok_or(ProtocolError::Malformed("manifest category"))?,
            tags: tags.ok_or(ProtocolError::Malformed("manifest tags"))?,
            languages: languages.ok_or(ProtocolError::Malformed("manifest languages"))?,
            icon: icon.ok_or(ProtocolError::Malformed("manifest icon"))?,
            banner: banner.ok_or(ProtocolError::Malformed("manifest banner"))?,
        };
        if manifest.encode_canonical()?.as_slice() != bytes {
            return Err(ProtocolError::NonCanonical);
        }
        Ok(manifest)
    }

    /// Returns the SHA-256 content address of canonical manifest bytes.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::encode_canonical`].
    pub fn hash(&self) -> Result<[u8; 32], ProtocolError> {
        Ok(Sha256::digest(self.encode_canonical()?).into())
    }
}

fn validate_text(
    value: &str,
    min: usize,
    max: usize,
    allow_lf: bool,
    field: &'static str,
) -> Result<(), ProtocolError> {
    let count = value.chars().count();
    if count < min || count > max {
        return Err(ProtocolError::ResourceLimit(field));
    }
    if value
        .chars()
        .any(|character| character.is_control() && !(allow_lf && character == '\n'))
    {
        return Err(ProtocolError::Malformed("manifest control character"));
    }
    Ok(())
}

fn validate_image(
    bytes: Option<&[u8]>,
    max: usize,
    field: &'static str,
) -> Result<(), ProtocolError> {
    let Some(bytes) = bytes else {
        return Ok(());
    };
    if bytes.len() > max {
        return Err(ProtocolError::ResourceLimit(field));
    }
    let png = bytes.starts_with(b"\x89PNG\r\n\x1a\n");
    let webp = bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP";
    if !png && !webp {
        return Err(ProtocolError::Malformed("manifest image format"));
    }
    if bytes
        .windows(4)
        .any(|chunk| chunk == b"acTL" || chunk == b"ANIM" || chunk == b"ANMF")
    {
        return Err(ProtocolError::Unsupported("animated manifest image"));
    }
    Ok(())
}

fn is_basic_bcp47(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 35
        && value.split('-').all(|part| {
            !part.is_empty()
                && part.len() <= 8
                && part.bytes().all(|byte| byte.is_ascii_alphanumeric())
        })
}

fn encode_optional_bytes(
    encoder: &mut Encoder<Vec<u8>>,
    key: &str,
    value: Option<&[u8]>,
) -> Result<(), ProtocolError> {
    encoder.str(key).map_err(cbor_error)?;
    match value {
        Some(bytes) => {
            encoder.bytes(bytes).map_err(cbor_error)?;
        }
        None => {
            encoder.null().map_err(cbor_error)?;
        }
    }
    Ok(())
}

fn encode_text_array(
    encoder: &mut Encoder<Vec<u8>>,
    key: &str,
    values: &[String],
) -> Result<(), ProtocolError> {
    encoder
        .str(key)
        .map_err(cbor_error)?
        .array(u64::try_from(values.len()).map_err(|_| ProtocolError::Overflow)?)
        .map_err(cbor_error)?;
    for value in values {
        encoder.str(value).map_err(cbor_error)?;
    }
    Ok(())
}

fn decode_text_array(decoder: &mut Decoder<'_>) -> Result<Vec<String>, ProtocolError> {
    let length = decoder
        .array()
        .map_err(cbor_decode_error)?
        .ok_or(ProtocolError::NonCanonical)?;
    if length > 5 {
        return Err(ProtocolError::ResourceLimit("manifest array"));
    }
    (0..length)
        .map(|_| decoder.str().map(str::to_owned).map_err(cbor_decode_error))
        .collect()
}

fn decode_optional_bytes(decoder: &mut Decoder<'_>) -> Result<Option<Vec<u8>>, ProtocolError> {
    if decoder.datatype().map_err(cbor_decode_error)? == Type::Null {
        decoder.null().map_err(cbor_decode_error)?;
        Ok(None)
    } else {
        Ok(Some(decoder.bytes().map_err(cbor_decode_error)?.to_vec()))
    }
}

fn cbor_error<T>(_: minicbor::encode::Error<T>) -> ProtocolError {
    ProtocolError::Malformed("manifest CBOR encode")
}
fn cbor_decode_error(_: minicbor::decode::Error) -> ProtocolError {
    ProtocolError::Malformed("manifest CBOR decode")
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::{Rng, RngCore, SeedableRng, rngs::StdRng};

    fn fixture() -> ManifestV1 {
        ManifestV1 {
            title: "Signal".into(),
            summary: "A test listing".into(),
            description: "Plain text only.".into(),
            category: 9,
            tags: vec!["test".into()],
            languages: vec!["en".into()],
            icon: None,
            banner: None,
        }
    }

    #[test]
    fn canonical_round_trip_and_hash() {
        let manifest = fixture();
        let bytes = manifest.encode_canonical().unwrap();
        assert_eq!(ManifestV1::parse_canonical(&bytes).unwrap(), manifest);
        assert_eq!(manifest.hash().unwrap(), Sha256::digest(bytes).as_slice());
    }

    #[test]
    fn rejects_active_or_unbounded_content() {
        let mut manifest = fixture();
        manifest.title = "bad\u{0000}".into();
        assert!(manifest.encode_canonical().is_err());
        manifest = fixture();
        manifest.icon = Some(b"<svg/>".to_vec());
        assert!(manifest.encode_canonical().is_err());
        manifest = fixture();
        manifest.icon = Some([b"\x89PNG\r\n\x1a\n".as_slice(), b"acTL"].concat());
        assert!(manifest.encode_canonical().is_err());
    }

    #[test]
    fn arbitrary_manifest_cbor_fails_closed_without_panicking() {
        let mut rng = StdRng::seed_from_u64(0x4f4e_4f00_4d41_4e49);
        for _ in 0..5_000 {
            let mut bytes = vec![0_u8; rng.gen_range(0..=4_096)];
            rng.fill_bytes(&mut bytes);
            if let Ok(manifest) = ManifestV1::parse_canonical(&bytes) {
                assert_eq!(manifest.encode_canonical().unwrap(), bytes);
            }
        }
    }
}
