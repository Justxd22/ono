use axum::Router;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use bitcoin::{Transaction, Txid};
use clap::{Args, ValueEnum};
use ono_protocol::{ManifestV1, Network, parse_transaction_record, verify_content_upload};
use rand::RngCore;
use reqwest::Client;
use serde::de::DeserializeOwned;
use sha2::{Digest, Sha256};
use std::io::Write;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path as FilePath, PathBuf};
use std::str::FromStr;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::net::TcpListener;
use tower_http::cors::CorsLayer;
use tower_http::trace::TraceLayer;

#[derive(Debug, Args)]
pub struct ContentStoreArgs {
    #[arg(long, value_enum, default_value_t = StoreNetwork::Signet)]
    network: StoreNetwork,
    #[arg(long)]
    bitcoin_rpc_url: String,
    #[arg(long, default_value = "ono-content")]
    root: PathBuf,
    #[arg(long, default_value = "http://127.0.0.1:5173")]
    allow_origin: String,
    #[arg(long, default_value_t = 8081)]
    port: u16,
    /// Optional content capacity cap. Eviction is disabled when omitted.
    #[arg(long)]
    max_bytes: Option<u64>,
    /// Minimum inactivity age before a blob is eligible for capacity eviction.
    #[arg(long, default_value_t = 90)]
    minimum_retention_days: u64,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
enum StoreNetwork {
    Mainnet,
    Signet,
    Regtest,
}
impl StoreNetwork {
    const fn protocol(self) -> Network {
        match self {
            Self::Mainnet => Network::Mainnet,
            Self::Signet => Network::Signet,
            Self::Regtest => Network::Regtest,
        }
    }
}

#[derive(Clone)]
struct StoreState {
    network: Network,
    rpc_url: String,
    root: PathBuf,
    client: Client,
    request_id: Arc<AtomicU64>,
}

pub async fn run(args: ContentStoreArgs) -> Result<(), Box<dyn std::error::Error>> {
    validate_origin(&args.allow_origin)?;
    if args.minimum_retention_days < 90 {
        return Err("minimum-retention-days cannot be below the v1 90-day floor".into());
    }
    std::fs::create_dir_all(&args.root)?;
    restrict_root_permissions(&args.root)?;
    let scrub = scrub_content_root(&args.root)?;
    println!(
        "Content scrub: {} verified, {} quarantined in {}",
        scrub.verified,
        scrub.quarantined,
        args.root.join(".quarantine").display()
    );
    if let Some(max_bytes) = args.max_bytes {
        let eviction = enforce_capacity(&args.root, max_bytes, args.minimum_retention_days)?;
        if eviction.removed > 0 {
            println!(
                "Capacity eviction permanently removed {} inactive blobs ({} bytes); this is not recoverable from the content store",
                eviction.removed, eviction.bytes
            );
        }
    }
    let allowed_origin: HeaderValue = args.allow_origin.parse()?;
    let state = StoreState {
        network: args.network.protocol(),
        rpc_url: args.bitcoin_rpc_url,
        root: args.root,
        client: Client::builder()
            .timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none())
            .build()?,
        request_id: Arc::new(AtomicU64::new(0)),
    };
    let app = Router::new()
        .route("/ono/v1/content/{hash}", get(get_content).put(put_content))
        .layer(DefaultBodyLimit::max(256 * 1024))
        .layer(
            CorsLayer::new()
                .allow_origin(allowed_origin)
                .allow_methods([Method::GET, Method::PUT])
                .allow_headers([
                    header::CONTENT_TYPE,
                    axum::http::HeaderName::from_static("x-ono-txid"),
                    axum::http::HeaderName::from_static("x-ono-upload-signature"),
                ]),
        )
        .layer(TraceLayer::new_for_http())
        .with_state(state);
    let listener = TcpListener::bind(SocketAddr::new(
        IpAddr::V4(Ipv4Addr::UNSPECIFIED),
        args.port,
    ))
    .await?;
    println!(
        "ONO content store listening on http://{}",
        listener.local_addr()?
    );
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn get_content(
    State(state): State<StoreState>,
    Path(hash): Path<String>,
) -> Result<Content, StoreError> {
    let path = content_path(&state.root, &hash)?;
    let bytes = std::fs::read(&path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            StoreError::not_found()
        } else {
            StoreError::internal(&error.to_string())
        }
    })?;
    if Sha256::digest(&bytes).as_slice() != hash_bytes(&hash)? {
        return Err(StoreError::internal("stored content hash mismatch"));
    }
    ManifestV1::parse_canonical(&bytes)
        .map_err(|_| StoreError::internal("stored content is not canonical"))?;
    if let Ok(file) = std::fs::File::open(&path) {
        let _ = file.set_modified(std::time::SystemTime::now());
    }
    Ok(Content { bytes, hash })
}

async fn put_content(
    State(state): State<StoreState>,
    Path(hash): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<StatusCode, StoreError> {
    if headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        != Some("application/cbor")
    {
        return Err(StoreError::bad("content-type must be application/cbor"));
    }
    let expected = hash_bytes(&hash)?;
    if Sha256::digest(&body).as_slice() != expected {
        return Err(StoreError::bad("manifest hash mismatch"));
    }
    ManifestV1::parse_canonical(&body)
        .map_err(|error| StoreError::bad(&format!("invalid manifest: {error}")))?;
    let txid_text = required_header(&headers, "x-ono-txid")?;
    let txid = Txid::from_str(txid_text).map_err(|_| StoreError::bad("invalid transaction id"))?;
    let signature_bytes = hex::decode(required_header(&headers, "x-ono-upload-signature")?)
        .map_err(|_| StoreError::bad("invalid upload signature hex"))?;
    let signature: [u8; 64] = signature_bytes
        .try_into()
        .map_err(|_| StoreError::bad("invalid upload signature"))?;

    let verbose: serde_json::Value = rpc(
        &state,
        "getrawtransaction",
        serde_json::json!([txid_text, true]),
    )
    .await?;
    if verbose
        .get("confirmations")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(0)
        < 1
    {
        return Err(StoreError::bad("ONO commitment requires one confirmation"));
    }
    let raw = hex::decode(
        verbose
            .get("hex")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| StoreError::upstream("Core omitted raw transaction hex"))?,
    )
    .map_err(|_| StoreError::upstream("Core returned malformed transaction hex"))?;
    let transaction: Transaction = bitcoin::consensus::deserialize(&raw)
        .map_err(|_| StoreError::upstream("Core returned malformed transaction"))?;
    if transaction.compute_txid() != txid {
        return Err(StoreError::upstream("Core transaction ID mismatch"));
    }
    let (record, _) = parse_transaction_record(state.network, &transaction)
        .map_err(|error| StoreError::bad(&format!("invalid ONO commitment: {error}")))?;
    if record.record.manifest_hash != expected {
        return Err(StoreError::bad(
            "transaction commits to a different manifest",
        ));
    }
    verify_content_upload(&record.record.ad_key, &expected, txid, &signature)
        .map_err(|_| StoreError::unauthorized("upload challenge signature failed"))?;

    let path = content_path(&state.root, &hash)?;
    if path.exists() {
        return Ok(StatusCode::NO_CONTENT);
    }
    persist_content(&path, &body)?;
    Ok(StatusCode::CREATED)
}

async fn rpc<T: DeserializeOwned>(
    state: &StoreState,
    method: &str,
    params: serde_json::Value,
) -> Result<T, StoreError> {
    let id = state.request_id.fetch_add(1, Ordering::Relaxed);
    let response = state
        .client
        .post(&state.rpc_url)
        .json(&serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
        .send()
        .await
        .map_err(|error| StoreError::upstream(&error.to_string()))?
        .error_for_status()
        .map_err(|error| StoreError::upstream(&error.to_string()))?;
    let value: serde_json::Value = response
        .json()
        .await
        .map_err(|error| StoreError::upstream(&error.to_string()))?;
    if !value["error"].is_null() {
        return Err(StoreError::upstream(&format!(
            "Bitcoin Core error: {}",
            value["error"]
        )));
    }
    serde_json::from_value(value["result"].clone())
        .map_err(|error| StoreError::upstream(&error.to_string()))
}

fn content_path(root: &FilePath, hash: &str) -> Result<PathBuf, StoreError> {
    hash_bytes(hash)?;
    Ok(root.join(hash))
}
fn hash_bytes(value: &str) -> Result<[u8; 32], StoreError> {
    if value.len() != 64
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    {
        return Err(StoreError::bad("invalid lowercase content hash"));
    }
    let decoded = hex::decode(value).map_err(|_| StoreError::bad("invalid content hash"))?;
    decoded
        .try_into()
        .map_err(|_| StoreError::bad("invalid content hash length"))
}
fn required_header<'a>(headers: &'a HeaderMap, name: &str) -> Result<&'a str, StoreError> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| StoreError::bad(&format!("missing {name} header")))
}

fn persist_content(path: &FilePath, bytes: &[u8]) -> Result<(), StoreError> {
    if path.exists() {
        return Ok(());
    }
    let mut random = [0_u8; 16];
    rand::thread_rng().fill_bytes(&mut random);
    let temporary = path.with_extension(format!("tmp-{}", hex::encode(random)));
    let result = (|| {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        std::fs::rename(&temporary, path)
    })();
    if let Err(error) = result {
        let _ = std::fs::remove_file(&temporary);
        if path.exists() {
            return Ok(());
        }
        return Err(StoreError::internal(&error.to_string()));
    }
    Ok(())
}

#[derive(Debug, Default, PartialEq, Eq)]
struct ScrubReport {
    verified: usize,
    quarantined: usize,
}

#[derive(Debug, Default, PartialEq, Eq)]
struct EvictionReport {
    removed: usize,
    bytes: u64,
}

fn scrub_content_root(root: &FilePath) -> Result<ScrubReport, std::io::Error> {
    let quarantine = root.join(".quarantine");
    let mut report = ScrubReport::default();
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if !file_type.is_file() {
            continue;
        }
        let path = entry.path();
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let valid = hash_bytes(&name)
            .ok()
            .and_then(|expected| std::fs::read(&path).ok().map(|bytes| (expected, bytes)))
            .is_some_and(|(expected, bytes)| {
                Sha256::digest(&bytes).as_slice() == expected
                    && ManifestV1::parse_canonical(&bytes).is_ok()
            });
        if valid {
            report.verified += 1;
            continue;
        }
        std::fs::create_dir_all(&quarantine)?;
        restrict_root_permissions(&quarantine)?;
        let mut suffix = [0_u8; 8];
        rand::thread_rng().fill_bytes(&mut suffix);
        let safe_name = if name.len() <= 128
            && name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
        {
            name.into_owned()
        } else {
            "unsafe-name".to_owned()
        };
        let destination = quarantine.join(format!("{safe_name}-{}", hex::encode(suffix)));
        std::fs::rename(path, destination)?;
        report.quarantined += 1;
    }
    Ok(report)
}

fn enforce_capacity(
    root: &FilePath,
    max_bytes: u64,
    minimum_retention_days: u64,
) -> Result<EvictionReport, std::io::Error> {
    let retention_seconds = minimum_retention_days.saturating_mul(86_400);
    let cutoff = std::time::SystemTime::now()
        .checked_sub(Duration::from_secs(retention_seconds))
        .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
    let mut total = 0_u64;
    let mut eligible = Vec::new();
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let metadata = entry.metadata()?;
        total = total.saturating_add(metadata.len());
        let modified = metadata
            .modified()
            .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
        if modified <= cutoff {
            eligible.push((modified, entry.path(), metadata.len()));
        }
    }
    eligible.sort_by(|left, right| left.0.cmp(&right.0).then_with(|| left.1.cmp(&right.1)));
    let mut report = EvictionReport::default();
    for (_, path, bytes) in eligible {
        if total <= max_bytes {
            break;
        }
        std::fs::remove_file(path)?;
        total = total.saturating_sub(bytes);
        report.removed += 1;
        report.bytes = report.bytes.saturating_add(bytes);
    }
    Ok(report)
}

fn validate_origin(origin: &str) -> Result<(), &'static str> {
    let parsed = reqwest::Url::parse(origin).map_err(|_| "allow-origin must be an exact origin")?;
    let local_http = parsed.scheme() == "http"
        && matches!(parsed.host_str(), Some("127.0.0.1" | "localhost"))
        && parsed.port().is_some();
    if (!local_http && parsed.scheme() != "https")
        || parsed.path() != "/"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("allow-origin must be an exact HTTPS or loopback HTTP origin");
    }
    Ok(())
}

#[cfg(unix)]
fn restrict_root_permissions(path: &FilePath) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
}
#[cfg(not(unix))]
fn restrict_root_permissions(_: &FilePath) -> std::io::Result<()> {
    Ok(())
}

struct Content {
    bytes: Vec<u8>,
    hash: String,
}
impl IntoResponse for Content {
    fn into_response(self) -> Response {
        let mut response = (
            [
                (header::CONTENT_TYPE, "application/cbor"),
                (header::CACHE_CONTROL, "public, max-age=31536000, immutable"),
                (
                    axum::http::HeaderName::from_static("x-content-type-options"),
                    "nosniff",
                ),
            ],
            self.bytes,
        )
            .into_response();
        if let Ok(value) = HeaderValue::from_str(&format!("\"{}\"", self.hash)) {
            response.headers_mut().insert(header::ETAG, value);
        }
        response
    }
}
#[derive(Debug)]
struct StoreError {
    status: StatusCode,
    message: String,
}
impl StoreError {
    fn bad(message: &str) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: message.into(),
        }
    }
    fn unauthorized(message: &str) -> Self {
        Self {
            status: StatusCode::UNAUTHORIZED,
            message: message.into(),
        }
    }
    fn not_found() -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            message: "content not found".into(),
        }
    }
    fn upstream(message: &str) -> Self {
        Self {
            status: StatusCode::BAD_GATEWAY,
            message: message.into(),
        }
    }
    fn internal(message: &str) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            message: message.into(),
        }
    }
}
impl IntoResponse for StoreError {
    fn into_response(self) -> Response {
        (self.status, self.message).into_response()
    }
}
async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_paths_and_origins_are_strict() {
        assert!(content_path(FilePath::new("content"), &"ab".repeat(32)).is_ok());
        assert!(content_path(FilePath::new("content"), "../manifest").is_err());
        assert!(validate_origin("https://ono.example").is_ok());
        assert!(validate_origin("https://ono.example/path").is_err());
    }

    #[test]
    fn atomic_persistence_is_idempotent() {
        let root = std::env::temp_dir().join(format!("ono-content-test-{}", rand::random::<u64>()));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("aa");
        persist_content(&path, b"first").unwrap();
        persist_content(&path, b"first").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"first");
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[test]
    fn scrub_quarantines_corrupt_files_without_deleting_them() {
        let root = std::env::temp_dir().join(format!("ono-scrub-test-{}", rand::random::<u64>()));
        std::fs::create_dir(&root).unwrap();
        let valid_bytes = ManifestV1 {
            title: "Parity service".into(),
            summary: "Canonical content".into(),
            description: String::new(),
            category: 0,
            tags: vec![],
            languages: vec!["en".into()],
            icon: None,
            banner: None,
        }
        .encode_canonical()
        .unwrap();
        let valid = root.join(hex::encode(Sha256::digest(&valid_bytes)));
        std::fs::write(&valid, &valid_bytes).unwrap();
        let corrupt = root.join("ab".repeat(32));
        std::fs::write(&corrupt, b"not canonical content").unwrap();
        let orphan = root.join("stale.tmp");
        std::fs::write(&orphan, b"partial write").unwrap();
        let report = scrub_content_root(&root).unwrap();
        assert_eq!(
            report,
            ScrubReport {
                verified: 1,
                quarantined: 2
            }
        );
        assert_eq!(std::fs::read(&valid).unwrap(), valid_bytes);
        assert!(!corrupt.exists());
        assert!(!orphan.exists());
        let quarantine = root.join(".quarantine");
        assert_eq!(std::fs::read_dir(&quarantine).unwrap().count(), 2);
        for entry in std::fs::read_dir(&quarantine).unwrap() {
            std::fs::remove_file(entry.unwrap().path()).unwrap();
        }
        std::fs::remove_file(valid).unwrap();
        std::fs::remove_dir(quarantine).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[test]
    fn capacity_eviction_respects_age_and_oldest_first_order() {
        let root = std::env::temp_dir().join(format!("ono-evict-test-{}", rand::random::<u64>()));
        std::fs::create_dir(&root).unwrap();
        let first = canonical_test_manifest("First service");
        let second = canonical_test_manifest("Second service");
        let first_path = root.join(hex::encode(Sha256::digest(&first)));
        let second_path = root.join(hex::encode(Sha256::digest(&second)));
        std::fs::write(&first_path, &first).unwrap();
        std::fs::write(&second_path, &second).unwrap();
        let old = std::time::SystemTime::now() - Duration::from_secs(91 * 86_400);
        let older = old - Duration::from_secs(86_400);
        std::fs::File::open(&first_path)
            .unwrap()
            .set_modified(older)
            .unwrap();
        std::fs::File::open(&second_path)
            .unwrap()
            .set_modified(old)
            .unwrap();
        let report = enforce_capacity(&root, second.len() as u64, 90).unwrap();
        assert_eq!(report.removed, 1);
        assert_eq!(report.bytes, first.len() as u64);
        assert!(!first_path.exists());
        assert!(second_path.exists());
        std::fs::remove_file(second_path).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    fn canonical_test_manifest(title: &str) -> Vec<u8> {
        ManifestV1 {
            title: title.into(),
            summary: "Canonical content".into(),
            description: String::new(),
            category: 0,
            tags: vec![],
            languages: vec!["en".into()],
            icon: None,
            banner: None,
        }
        .encode_canonical()
        .unwrap()
    }
}
