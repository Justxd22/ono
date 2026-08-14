#!/usr/bin/env bash
set -euo pipefail

output=${1:-dist/ono-web.tar.gz}
source_date_epoch=${SOURCE_DATE_EPOCH:-}
if [[ -z "$source_date_epoch" ]]; then
  source_date_epoch=$(git log -1 --format=%ct)
fi
if [[ ! "$source_date_epoch" =~ ^[0-9]+$ ]]; then
  echo "SOURCE_DATE_EPOCH must be a non-negative integer" >&2
  exit 1
fi

output_dir=$(dirname "$output")
mkdir -p "$output_dir"
pnpm --filter @ono/web build
tar --sort=name \
  --mtime="@$source_date_epoch" \
  --owner=0 --group=0 --numeric-owner \
  --pax-option=delete=atime,delete=ctime \
  -C apps/web/dist -czf "$output" .
sha256sum "$output" >"$output.sha256"
