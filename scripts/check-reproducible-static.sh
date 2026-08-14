#!/usr/bin/env bash
set -euo pipefail

work_dir=$(mktemp -d)
trap 'rm -rf -- "$work_dir"' EXIT
export SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-$(git log -1 --format=%ct)}

./scripts/package-static.sh "$work_dir/first.tar.gz"
./scripts/package-static.sh "$work_dir/second.tar.gz"
if ! cmp --silent "$work_dir/first.tar.gz" "$work_dir/second.tar.gz"; then
  sha256sum "$work_dir/first.tar.gz" "$work_dir/second.tar.gz" >&2
  echo "Static release archives are not reproducible" >&2
  exit 1
fi
echo "Reproducible static archive: $(sha256sum "$work_dir/first.tar.gz" | cut -d' ' -f1)"
