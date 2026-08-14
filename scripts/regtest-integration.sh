#!/usr/bin/env bash
set -euo pipefail

BITCOIND_BIN=${BITCOIND_BIN:-$(command -v bitcoind || true)}
BITCOIN_CLI_BIN=${BITCOIN_CLI_BIN:-$(command -v bitcoin-cli || true)}
if [[ -z "$BITCOIND_BIN" || -z "$BITCOIN_CLI_BIN" ]]; then
  echo "bitcoind and bitcoin-cli 30+ must be on PATH" >&2
  echo "install the pinned CI version with scripts/install-bitcoin-core.sh DESTINATION" >&2
  exit 2
fi

CORE_VERSION=$($BITCOIND_BIN --version | head -n 1)
CORE_MAJOR=$(sed -nE 's/.*v([0-9]+).*/\1/p' <<<"$CORE_VERSION")
if [[ -z "$CORE_MAJOR" || "$CORE_MAJOR" -lt 30 ]]; then
  echo "Bitcoin Core 30+ required, found: $CORE_VERSION" >&2
  exit 2
fi

REGTEST_DIR=$(mktemp -d)
RPC_PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')
RPC_USER=ono-regtest
RPC_PASSWORD=ono-regtest-isolated-process
CLI=("$BITCOIN_CLI_BIN" -regtest -datadir="$REGTEST_DIR" -rpcport="$RPC_PORT" -rpcuser="$RPC_USER" -rpcpassword="$RPC_PASSWORD")

cleanup() {
  "${CLI[@]}" stop >/dev/null 2>&1 || true
  rm -rf -- "$REGTEST_DIR"
}
trap cleanup EXIT INT TERM

"$BITCOIND_BIN" -regtest -datadir="$REGTEST_DIR" -server=1 -listen=0 -txindex=1 \
  -fallbackfee=0.0002 -rpcbind=127.0.0.1 -rpcallowip=127.0.0.1 \
  -rpcport="$RPC_PORT" -rpcuser="$RPC_USER" -rpcpassword="$RPC_PASSWORD" -daemonwait
"${CLI[@]}" createwallet ono >/dev/null
WALLET_CLI=("${CLI[@]}" -rpcwallet=ono)
MINING_ADDRESS=$("${WALLET_CLI[@]}" getnewaddress ono-regtest-funding bech32)
"${WALLET_CLI[@]}" generatetoaddress 101 "$MINING_ADDRESS" >/dev/null

export ONO_REGTEST_RPC_URL="http://${RPC_USER}:${RPC_PASSWORD}@127.0.0.1:${RPC_PORT}/wallet/ono"
cargo test -p ono-cli \
  bridge::tests::real_core_replacement_restart_confirmation_reorg_and_recovery \
  -- --ignored --exact --nocapture
