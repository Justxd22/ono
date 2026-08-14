use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderValue, Method, Request, StatusCode, header};
use axum::middleware::{Next, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use clap::{Args, ValueEnum};
use ono_protocol::{Network, parse_transaction_record};
use reqwest::Client;
use serde::Serialize;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::net::TcpListener;
use tokio::sync::Semaphore;
use tower_http::cors::CorsLayer;
use tower_http::trace::TraceLayer;

#[derive(Debug, Args)]
pub struct GatewayArgs {
    #[arg(long, value_enum, default_value_t = GatewayNetwork::Signet)]
    network: GatewayNetwork,
    #[arg(long)]
    bitcoin_rpc_url: String,
    #[arg(long, default_value = "http://127.0.0.1:5173")]
    allow_origin: String,
    #[arg(long, default_value_t = 8080)]
    port: u16,
    /// Sustained global request rate. This is intentionally not tracked per client.
    #[arg(long, default_value_t = 50)]
    requests_per_second: u32,
    /// Maximum global burst admitted before HTTP 429 responses.
    #[arg(long, default_value_t = 100)]
    request_burst: u32,
    /// Maximum requests concurrently occupying gateway/Core resources.
    #[arg(long, default_value_t = 32)]
    max_concurrency: usize,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
enum GatewayNetwork {
    Mainnet,
    Signet,
    Regtest,
}

impl GatewayNetwork {
    const fn protocol(self) -> Network {
        match self {
            Self::Mainnet => Network::Mainnet,
            Self::Signet => Network::Signet,
            Self::Regtest => Network::Regtest,
        }
    }
    const fn path(self) -> &'static str {
        match self {
            Self::Mainnet => "mainnet",
            Self::Signet => "signet",
            Self::Regtest => "regtest",
        }
    }
}

#[derive(Clone)]
struct GatewayState {
    network: GatewayNetwork,
    rpc_url: String,
    client: Client,
    request_id: Arc<AtomicU64>,
    admission: Arc<GatewayAdmission>,
}

struct GatewayAdmission {
    rate: Mutex<TokenBucket>,
    concurrency: Arc<Semaphore>,
}

struct TokenBucket {
    tokens: f64,
    capacity: f64,
    refill_per_second: f64,
    updated: Instant,
}

impl TokenBucket {
    fn new(rate: u32, burst: u32) -> Result<Self, &'static str> {
        if rate == 0 || burst == 0 {
            return Err("gateway rate and burst must be positive");
        }
        Ok(Self {
            tokens: f64::from(burst),
            capacity: f64::from(burst),
            refill_per_second: f64::from(rate),
            updated: Instant::now(),
        })
    }

    fn admit(&mut self, now: Instant) -> bool {
        let elapsed = now.saturating_duration_since(self.updated).as_secs_f64();
        self.tokens = (self.tokens + elapsed * self.refill_per_second).min(self.capacity);
        self.updated = now;
        if self.tokens < 1.0 {
            return false;
        }
        self.tokens -= 1.0;
        true
    }
}

#[derive(Serialize)]
struct Tip {
    height: u32,
    hash: String,
}

pub async fn run(args: GatewayArgs) -> Result<(), Box<dyn std::error::Error>> {
    validate_origin(&args.allow_origin)?;
    if args.max_concurrency == 0 {
        return Err("gateway max concurrency must be positive".into());
    }
    let allowed_origin: HeaderValue = args.allow_origin.parse()?;
    let state = GatewayState {
        network: args.network,
        rpc_url: args.bitcoin_rpc_url,
        client: Client::builder()
            .timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none())
            .build()?,
        request_id: Arc::new(AtomicU64::new(0)),
        admission: Arc::new(GatewayAdmission {
            rate: Mutex::new(TokenBucket::new(
                args.requests_per_second,
                args.request_burst,
            )?),
            concurrency: Arc::new(Semaphore::new(args.max_concurrency)),
        }),
    };
    let app = Router::new()
        .route("/ono/v1/bitcoin/{network}/tip", get(tip))
        .route(
            "/ono/v1/bitcoin/{network}/block-height/{height}",
            get(block_height),
        )
        .route("/ono/v1/bitcoin/{network}/header/{hash}", get(raw_header))
        .route("/ono/v1/bitcoin/{network}/block/{hash}", get(raw_block))
        .route("/ono/v1/bitcoin/{network}/tx", post(broadcast))
        .layer(DefaultBodyLimit::max(400_000))
        .layer(
            CorsLayer::new()
                .allow_origin(allowed_origin)
                .allow_methods([Method::GET, Method::POST])
                .allow_headers([header::CONTENT_TYPE]),
        )
        .layer(TraceLayer::new_for_http())
        .layer(from_fn_with_state(state.clone(), admit_request))
        .with_state(state);
    let listener = TcpListener::bind(SocketAddr::new(
        IpAddr::V4(Ipv4Addr::UNSPECIFIED),
        args.port,
    ))
    .await?;
    println!(
        "ONO raw-chain gateway listening on http://{} for {}",
        listener.local_addr()?,
        args.network.path()
    );
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn admit_request(
    State(state): State<GatewayState>,
    request: Request<axum::body::Body>,
    next: Next,
) -> Response {
    let Ok(permit) = state.admission.concurrency.clone().try_acquire_owned() else {
        return retry_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "gateway concurrency exhausted",
        );
    };
    let admitted = state
        .admission
        .rate
        .lock()
        .map(|mut bucket| bucket.admit(Instant::now()))
        .unwrap_or(false);
    if !admitted {
        return retry_response(StatusCode::TOO_MANY_REQUESTS, "gateway rate limit exceeded");
    }
    let response = next.run(request).await;
    drop(permit);
    response
}

fn retry_response(status: StatusCode, message: &'static str) -> Response {
    let mut response = (status, message).into_response();
    response
        .headers_mut()
        .insert(header::RETRY_AFTER, HeaderValue::from_static("1"));
    response
}

async fn tip(
    State(state): State<GatewayState>,
    Path(network): Path<String>,
) -> Result<TipResponse, GatewayError> {
    require_network(&state, &network)?;
    let height: u32 = rpc(&state, "getblockcount", serde_json::json!([])).await?;
    let hash: String = rpc(&state, "getblockhash", serde_json::json!([height])).await?;
    validate_hash(&hash)
        .map_err(|_| GatewayError::upstream("Core returned an invalid tip hash"))?;
    Ok(TipResponse(Tip { height, hash }))
}

async fn block_height(
    State(state): State<GatewayState>,
    Path((network, height)): Path<(String, u32)>,
) -> Result<Text, GatewayError> {
    require_network(&state, &network)?;
    Ok(Text(
        rpc(&state, "getblockhash", serde_json::json!([height])).await?,
    ))
}

async fn raw_header(
    State(state): State<GatewayState>,
    Path((network, hash)): Path<(String, String)>,
) -> Result<Binary, GatewayError> {
    require_network(&state, &network)?;
    validate_hash(&hash)?;
    let value: String = rpc(&state, "getblockheader", serde_json::json!([hash, false])).await?;
    let bytes = hex::decode(value)
        .map_err(|_| GatewayError::upstream("Core returned malformed header hex"))?;
    validate_header_bytes(&hash, &bytes)?;
    Ok(Binary(bytes))
}

async fn raw_block(
    State(state): State<GatewayState>,
    Path((network, hash)): Path<(String, String)>,
) -> Result<Binary, GatewayError> {
    require_network(&state, &network)?;
    validate_hash(&hash)?;
    let value: String = rpc(&state, "getblock", serde_json::json!([hash, 0])).await?;
    let bytes = hex::decode(value)
        .map_err(|_| GatewayError::upstream("Core returned malformed block hex"))?;
    if bytes.len() > 4_500_000 {
        return Err(GatewayError::upstream("Core block exceeds gateway limit"));
    }
    validate_block_bytes(&hash, &bytes)?;
    Ok(Binary(bytes))
}

async fn broadcast(
    State(state): State<GatewayState>,
    Path(network): Path<String>,
    body: Bytes,
) -> Result<BroadcastText, GatewayError> {
    require_network(&state, &network)?;
    let transaction: bitcoin::Transaction = bitcoin::consensus::deserialize(&body)
        .map_err(|_| GatewayError::bad("malformed raw transaction"))?;
    parse_transaction_record(state.network.protocol(), &transaction)
        .map_err(|error| GatewayError::bad(&format!("invalid ONO transaction: {error}")))?;
    let txid: String = rpc(
        &state,
        "sendrawtransaction",
        serde_json::json!([hex::encode(body)]),
    )
    .await?;
    if txid != transaction.compute_txid().to_string() {
        return Err(GatewayError::upstream(
            "Core returned a different broadcast transaction ID",
        ));
    }
    Ok(BroadcastText(txid))
}

async fn rpc<T: serde::de::DeserializeOwned>(
    state: &GatewayState,
    method: &str,
    params: serde_json::Value,
) -> Result<T, GatewayError> {
    let id = state.request_id.fetch_add(1, Ordering::Relaxed);
    let response = state
        .client
        .post(&state.rpc_url)
        .json(&serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
        .send()
        .await
        .map_err(|error| GatewayError::upstream(&error.to_string()))?
        .error_for_status()
        .map_err(|error| GatewayError::upstream(&error.to_string()))?;
    let value: serde_json::Value = response
        .json()
        .await
        .map_err(|error| GatewayError::upstream(&error.to_string()))?;
    if !value["error"].is_null() {
        return Err(GatewayError::upstream(&format!(
            "Bitcoin Core error: {}",
            value["error"]
        )));
    }
    serde_json::from_value(value["result"].clone())
        .map_err(|error| GatewayError::upstream(&error.to_string()))
}

fn require_network(state: &GatewayState, value: &str) -> Result<(), GatewayError> {
    if value == state.network.path() {
        Ok(())
    } else {
        Err(GatewayError::bad("wrong configured network"))
    }
}
fn validate_hash(value: &str) -> Result<(), GatewayError> {
    if value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    {
        Ok(())
    } else {
        Err(GatewayError::bad("invalid lowercase hash"))
    }
}

fn validate_header_bytes(requested_hash: &str, bytes: &[u8]) -> Result<(), GatewayError> {
    if bytes.len() != 80 {
        return Err(GatewayError::upstream("Core returned a non-80-byte header"));
    }
    let header: bitcoin::block::Header = bitcoin::consensus::deserialize(bytes)
        .map_err(|_| GatewayError::upstream("Core returned a malformed header"))?;
    if header.block_hash().to_string() != requested_hash {
        return Err(GatewayError::upstream("Core returned the wrong header"));
    }
    Ok(())
}

fn validate_block_bytes(requested_hash: &str, bytes: &[u8]) -> Result<(), GatewayError> {
    let block: bitcoin::Block = bitcoin::consensus::deserialize(bytes)
        .map_err(|_| GatewayError::upstream("Core returned a malformed block"))?;
    if block.block_hash().to_string() != requested_hash {
        return Err(GatewayError::upstream("Core returned the wrong block"));
    }
    block
        .check_merkle_root()
        .then_some(())
        .ok_or_else(|| GatewayError::upstream("Core returned a block with a bad Merkle root"))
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

struct Text(String);
impl IntoResponse for Text {
    fn into_response(self) -> Response {
        (
            [
                (header::CONTENT_TYPE, "text/plain"),
                (header::CACHE_CONTROL, "public, max-age=10"),
            ],
            self.0,
        )
            .into_response()
    }
}
struct BroadcastText(String);
impl IntoResponse for BroadcastText {
    fn into_response(self) -> Response {
        (
            [
                (header::CONTENT_TYPE, "text/plain"),
                (header::CACHE_CONTROL, "no-store"),
            ],
            self.0,
        )
            .into_response()
    }
}
struct TipResponse(Tip);
impl IntoResponse for TipResponse {
    fn into_response(self) -> Response {
        let mut response = Json(self.0).into_response();
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=10"),
        );
        response
    }
}
struct Binary(Vec<u8>);
impl IntoResponse for Binary {
    fn into_response(self) -> Response {
        (
            [
                (header::CONTENT_TYPE, "application/octet-stream"),
                (header::CACHE_CONTROL, "public, max-age=31536000, immutable"),
            ],
            self.0,
        )
            .into_response()
    }
}

struct GatewayError {
    status: StatusCode,
    message: String,
}
impl GatewayError {
    fn bad(message: &str) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: message.into(),
        }
    }
    fn upstream(message: &str) -> Self {
        Self {
            status: StatusCode::BAD_GATEWAY,
            message: message.into(),
        }
    }
}
impl IntoResponse for GatewayError {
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

    fn admission_state(rate: u32, burst: u32, concurrency: usize) -> GatewayState {
        GatewayState {
            network: GatewayNetwork::Regtest,
            rpc_url: "http://127.0.0.1:1".into(),
            client: Client::new(),
            request_id: Arc::new(AtomicU64::new(0)),
            admission: Arc::new(GatewayAdmission {
                rate: Mutex::new(TokenBucket::new(rate, burst).unwrap()),
                concurrency: Arc::new(Semaphore::new(concurrency)),
            }),
        }
    }

    async fn serve_admission(
        state: GatewayState,
        delay: Duration,
    ) -> (SocketAddr, tokio::task::JoinHandle<()>) {
        async fn handler(State(delay): State<Duration>) -> StatusCode {
            tokio::time::sleep(delay).await;
            StatusCode::OK
        }
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = Router::new()
            .route("/", get(handler))
            .with_state(delay)
            .layer(from_fn_with_state(state, admit_request));
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (address, task)
    }

    #[test]
    fn raw_chain_responses_are_bound_to_requested_hash() {
        let block = bitcoin::blockdata::constants::genesis_block(bitcoin::Network::Bitcoin);
        let header = bitcoin::consensus::serialize(&block.header);
        let raw = bitcoin::consensus::serialize(&block);
        let hash = block.block_hash().to_string();
        assert!(validate_header_bytes(&hash, &header).is_ok());
        assert!(validate_block_bytes(&hash, &raw).is_ok());
        assert!(validate_header_bytes(&"00".repeat(32), &header).is_err());
        assert!(validate_block_bytes(&"00".repeat(32), &raw).is_err());
    }

    #[test]
    fn cors_origin_is_exact() {
        assert!(validate_origin("https://ono.example").is_ok());
        assert!(validate_origin("http://127.0.0.1:5173").is_ok());
        assert!(validate_origin("https://ono.example/path").is_err());
        assert!(validate_origin("http://ono.example:5173").is_err());
    }

    #[test]
    fn global_token_bucket_enforces_burst_without_client_tracking() {
        let now = Instant::now();
        let mut bucket = TokenBucket::new(2, 3).unwrap();
        assert!(bucket.admit(now));
        assert!(bucket.admit(now));
        assert!(bucket.admit(now));
        assert!(!bucket.admit(now));
        assert!(bucket.admit(now + Duration::from_millis(500)));
        assert!(!bucket.admit(now + Duration::from_millis(500)));
        assert!(TokenBucket::new(0, 1).is_err());
        assert!(TokenBucket::new(1, 0).is_err());
    }

    #[test]
    fn overload_responses_are_retryable_and_do_not_identify_clients() {
        for status in [
            StatusCode::TOO_MANY_REQUESTS,
            StatusCode::SERVICE_UNAVAILABLE,
        ] {
            let response = retry_response(status, "busy");
            assert_eq!(response.status(), status);
            assert_eq!(response.headers()[header::RETRY_AFTER], "1");
            assert!(response.headers().get("x-ratelimit-client").is_none());
        }
    }

    #[tokio::test]
    async fn live_admission_layer_sheds_rate_and_concurrency_overload() {
        let (address, task) = serve_admission(admission_state(1, 3, 20), Duration::ZERO).await;
        let client = Client::new();
        let mut requests = Vec::new();
        for _ in 0..12 {
            let client = client.clone();
            requests.push(tokio::spawn(async move {
                client
                    .get(format!("http://{address}"))
                    .send()
                    .await
                    .unwrap()
                    .status()
            }));
        }
        let mut ok = 0;
        let mut limited = 0;
        for request in requests {
            match request.await.unwrap() {
                StatusCode::OK => ok += 1,
                StatusCode::TOO_MANY_REQUESTS => limited += 1,
                status => panic!("unexpected rate-test status {status}"),
            }
        }
        assert_eq!((ok, limited), (3, 9));
        task.abort();

        let (address, task) =
            serve_admission(admission_state(1_000, 100, 2), Duration::from_millis(100)).await;
        let mut requests = Vec::new();
        for _ in 0..12 {
            let client = client.clone();
            requests.push(tokio::spawn(async move {
                client
                    .get(format!("http://{address}"))
                    .send()
                    .await
                    .unwrap()
                    .status()
            }));
        }
        let mut unavailable = 0;
        for request in requests {
            if request.await.unwrap() == StatusCode::SERVICE_UNAVAILABLE {
                unavailable += 1;
            }
        }
        assert!(
            unavailable >= 8,
            "expected overload shedding, got {unavailable}"
        );
        task.abort();
    }
}
