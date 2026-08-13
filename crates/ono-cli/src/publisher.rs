use clap::{Args, Subcommand, ValueEnum};
use ono_protocol::{
    DelegationV1, EncryptedAdKeyBundleV1, ManifestV1, decode_onion_v3, decrypt_ad_key_bundle,
    encrypt_ad_key_bundle,
};
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use zeroize::Zeroizing;

#[derive(Debug, Args)]
pub struct KeyArgs {
    #[command(subcommand)]
    action: KeyAction,
}

#[derive(Debug, Subcommand)]
enum KeyAction {
    /// Generate a new encrypted Ed25519 ad-signing key.
    Generate {
        #[arg(long)]
        output: PathBuf,
        /// Mode-0600 file containing the backup password; never pass passwords as arguments.
        #[arg(long)]
        password_file: PathBuf,
    },
    /// Authenticate a bundle and print its public key.
    Verify {
        #[arg(long)]
        input: PathBuf,
        #[arg(long)]
        password_file: PathBuf,
    },
    /// Print the non-secret public key without decrypting the bundle.
    Public {
        #[arg(long)]
        input: PathBuf,
    },
}

#[derive(Debug, Args)]
pub struct ManifestArgs {
    /// UTF-8 JSON matching the `ManifestV1` fields.
    #[arg(long)]
    input: PathBuf,
    /// Destination for canonical CBOR bytes.
    #[arg(long)]
    output: PathBuf,
}

#[derive(Debug, Args)]
pub struct WellKnownArgs {
    #[arg(long)]
    onion: String,
    /// One to three distinct 32-byte Ed25519 public keys in lowercase hex.
    #[arg(long, required = true, num_args = 1..=3)]
    ad_key: Vec<String>,
    #[arg(long)]
    valid_from: u32,
    #[arg(long)]
    valid_until: u32,
    /// Usually `<onion-root>/.well-known/ono-ad-keys.cbor`.
    #[arg(long)]
    output: PathBuf,
}

#[derive(Debug, Args)]
pub struct VerifyArgs {
    #[arg(value_enum)]
    kind: ArtifactKind,
    #[arg(long)]
    input: PathBuf,
    /// Required for manifest verification: the committed lowercase SHA-256 hash.
    #[arg(long)]
    expected_hash: Option<String>,
    /// Required for delegation verification.
    #[arg(long)]
    onion: Option<String>,
    /// Required for delegation verification: a 32-byte Ed25519 key in lowercase hex.
    #[arg(long)]
    ad_key: Option<String>,
    /// Required for delegation verification: the chain height being evaluated.
    #[arg(long)]
    height: Option<u32>,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
enum ArtifactKind {
    Manifest,
    Delegation,
}

pub fn manifest(args: &ManifestArgs) -> Result<(), Box<dyn std::error::Error>> {
    let input = bounded_read(&args.input, 256 * 1024)?;
    let value: ManifestV1 = serde_json::from_slice(&input)?;
    let bytes = value.encode_canonical()?;
    write_new(&args.output, &bytes)?;
    println!("sha256={}", hex::encode(Sha256::digest(&bytes)));
    Ok(())
}

pub fn key(args: &KeyArgs) -> Result<(), Box<dyn std::error::Error>> {
    match &args.action {
        KeyAction::Generate {
            output,
            password_file,
        } => {
            let password = password(password_file)?;
            let mut secret = Zeroizing::new([0_u8; 32]);
            let mut salt = [0_u8; 16];
            let mut nonce = [0_u8; 24];
            rand::rngs::OsRng.fill_bytes(secret.as_mut());
            rand::rngs::OsRng.fill_bytes(&mut salt);
            rand::rngs::OsRng.fill_bytes(&mut nonce);
            let bundle = encrypt_ad_key_bundle(&secret, &password, salt, nonce)?;
            write_secret_new(output, &bundle.encode())?;
            println!("ad_public_key={}", hex::encode(bundle.public_key));
        }
        KeyAction::Verify {
            input,
            password_file,
        } => {
            let bundle = EncryptedAdKeyBundleV1::parse(&bounded_read(input, 1_024)?)?;
            let password = password(password_file)?;
            let _secret = decrypt_ad_key_bundle(&bundle, &password)?;
            println!("ad_public_key={}", hex::encode(bundle.public_key));
        }
        KeyAction::Public { input } => {
            let bundle = EncryptedAdKeyBundleV1::parse(&bounded_read(input, 1_024)?)?;
            println!("ad_public_key={}", hex::encode(bundle.public_key));
        }
    }
    Ok(())
}

pub fn well_known(args: &WellKnownArgs) -> Result<(), Box<dyn std::error::Error>> {
    let ad_keys = args
        .ad_key
        .iter()
        .map(|key| hex_array(key, "ad key"))
        .collect::<Result<Vec<_>, _>>()?;
    let document = DelegationV1 {
        onion_key: decode_onion_v3(&args.onion)?,
        valid_from: args.valid_from,
        valid_until: args.valid_until,
        ad_keys,
    };
    let bytes = document.encode_canonical()?;
    write_new(&args.output, &bytes)?;
    println!("wrote {} canonical bytes", bytes.len());
    Ok(())
}

pub fn verify(args: &VerifyArgs) -> Result<(), Box<dyn std::error::Error>> {
    let bytes = bounded_read(&args.input, 256 * 1024)?;
    match args.kind {
        ArtifactKind::Manifest => {
            let expected = args
                .expected_hash
                .as_deref()
                .ok_or("--expected-hash is required for a manifest")?;
            let expected: [u8; 32] = hex_array(expected, "manifest hash")?;
            let manifest = ManifestV1::parse_canonical(&bytes)?;
            if manifest.hash()? != expected {
                return Err("manifest hash mismatch".into());
            }
            println!("valid canonical manifest: {}", manifest.title);
        }
        ArtifactKind::Delegation => {
            let onion = args
                .onion
                .as_deref()
                .ok_or("--onion is required for a delegation")?;
            let ad_key = args
                .ad_key
                .as_deref()
                .ok_or("--ad-key is required for a delegation")?;
            let height = args.height.ok_or("--height is required for a delegation")?;
            let delegation = DelegationV1::parse_canonical(&bytes)?;
            delegation.authorizes(
                &decode_onion_v3(onion)?,
                &hex_array(ad_key, "ad key")?,
                height,
            )?;
            println!("valid canonical delegation at height {height}");
        }
    }
    Ok(())
}

fn bounded_read(path: &PathBuf, limit: usize) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let metadata = std::fs::metadata(path)?;
    if metadata.len() > u64::try_from(limit)? {
        return Err("input exceeds the artifact size limit".into());
    }
    let bytes = std::fs::read(path)?;
    if bytes.len() > limit {
        return Err("input exceeds the artifact size limit".into());
    }
    Ok(bytes)
}

fn write_new(path: &PathBuf, bytes: &[u8]) -> Result<(), Box<dyn std::error::Error>> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    let mut file = options.open(path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(())
}

fn write_secret_new(path: &PathBuf, bytes: &[u8]) -> Result<(), Box<dyn std::error::Error>> {
    write_new(path, bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

fn password(path: &PathBuf) -> Result<Zeroizing<Vec<u8>>, Box<dyn std::error::Error>> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if std::fs::metadata(path)?.permissions().mode() & 0o077 != 0 {
            return Err("password file permissions must be 0600 or stricter".into());
        }
    }
    let mut bytes = bounded_read(path, 1_024)?;
    if bytes.ends_with(b"\r\n") {
        bytes.truncate(bytes.len() - 2);
    } else if bytes.ends_with(b"\n") {
        bytes.truncate(bytes.len() - 1);
    }
    if bytes.is_empty() {
        return Err("password file is empty".into());
    }
    Ok(Zeroizing::new(bytes))
}

fn hex_array<const N: usize>(value: &str, field: &str) -> Result<[u8; N], String> {
    if value.len() != N * 2
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(format!("{field} must be exactly {N} lowercase hex bytes"));
    }
    let decoded = hex::decode(value).map_err(|_| format!("invalid {field}"))?;
    decoded
        .try_into()
        .map_err(|_| format!("{field} must be exactly {N} bytes"))
}
