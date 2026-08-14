#!/usr/bin/env bash
set -euo pipefail

VERSION=30.3
ARCHIVE="bitcoin-${VERSION}-x86_64-linux-gnu.tar.gz"
EXPECTED_SHA256=4753cd70416c629a2090503e8545a3c05e94a0f5037f8fb97b4c35c6e1afee0e
DESTINATION=${1:-}

if [[ -z "$DESTINATION" ]]; then
  echo "usage: install-bitcoin-core.sh DESTINATION" >&2
  exit 2
fi
if [[ $(uname -s) != Linux || $(uname -m) != x86_64 ]]; then
  echo "the pinned integration installer supports Linux x86_64 only" >&2
  exit 2
fi
if [[ -e "$DESTINATION" ]]; then
  echo "destination already exists: $DESTINATION" >&2
  exit 2
fi

DOWNLOAD_DIR=$(mktemp -d)
cleanup() {
  rm -rf -- "$DOWNLOAD_DIR"
}
trap cleanup EXIT

curl --proto '=https' --tlsv1.2 --fail --location --show-error \
  --output "$DOWNLOAD_DIR/$ARCHIVE" \
  "https://bitcoincore.org/bin/bitcoin-core-${VERSION}/${ARCHIVE}"
echo "$EXPECTED_SHA256  $DOWNLOAD_DIR/$ARCHIVE" | sha256sum --check --status
mkdir -p "$DESTINATION"
tar --extract --gzip --file "$DOWNLOAD_DIR/$ARCHIVE" \
  --directory "$DESTINATION" --strip-components=1
printf '%s/bin\n' "$DESTINATION"
