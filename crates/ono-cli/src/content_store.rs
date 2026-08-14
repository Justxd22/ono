use axum::Router;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use bitcoin::hashes::Hash;
use bitcoin::{Transaction, Txid};
use clap::{Args, ValueEnum};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use ono_protocol::{ManifestV1, Network, parse_transaction_record};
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

const UPLOAD_DOMAIN: &[u8] = b"ONO content upload v1\0";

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
    std::fs::create_dir_all(&args.root)?;
    restrict_root_permissions(&args.root)?;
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
    let bytes = std::fs::read(path).map_err(|error| {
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
    Ok(Content { bytes, hash })
}

async fn put_content(
    State(state): State<StoreState>,
    Path(hash): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<StatusCode, StoreError> {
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
    let signature = Signature::from_slice(&signature_bytes)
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
    let digest = Sha256::digest([UPLOAD_DOMAIN, &expected, &txid.to_byte_array()].concat());
    VerifyingKey::from_bytes(&record.record.ad_key)
        .map_err(|_| StoreError::bad("invalid ad key"))?
        .verify(&digest, &signature)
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
}
