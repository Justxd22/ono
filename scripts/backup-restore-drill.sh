#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "usage: $0 CONTENT_DIRECTORY BRIDGE_SQLITE" >&2
  exit 2
fi
content_dir=$1
bridge_db=$2
if [[ ! -d "$content_dir" || ! -f "$bridge_db" ]]; then
  echo "content directory and bridge SQLite database must exist" >&2
  exit 2
fi
for command in sqlite3 sha256sum tar; do
  command -v "$command" >/dev/null || {
    echo "$command is required" >&2
    exit 2
  }
done

work_dir=$(mktemp -d)
trap 'rm -rf -- "$work_dir"' EXIT
backup_dir="$work_dir/backup"
restore_dir="$work_dir/restore"
mkdir -m 700 "$backup_dir" "$restore_dir"

# SQLite's online backup API creates a transactionally consistent copy while WAL mode is active.
sqlite3 "$bridge_db" ".backup '$backup_dir/bridge.sqlite'"
cp -a -- "$content_dir" "$backup_dir/content"
(
  cd "$backup_dir"
  find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum >SHA256SUMS
)
tar --sort=name --owner=0 --group=0 --numeric-owner -C "$backup_dir" -czf "$work_dir/ono-backup.tar.gz" .
tar -xzf "$work_dir/ono-backup.tar.gz" -C "$restore_dir"
(
  cd "$restore_dir"
  sha256sum --check SHA256SUMS
)
[[ $(sqlite3 "$restore_dir/bridge.sqlite" 'PRAGMA integrity_check;') == ok ]]

while IFS= read -r -d '' blob; do
  name=$(basename "$blob")
  [[ "$name" == .* ]] && continue
  [[ "$name" =~ ^[0-9a-f]{64}$ ]] || {
    echo "restored content has unsafe filename: $name" >&2
    exit 1
  }
  [[ $(sha256sum "$blob" | cut -d' ' -f1) == "$name" ]] || {
    echo "restored content hash mismatch: $name" >&2
    exit 1
  }
done < <(find "$restore_dir/content" -maxdepth 1 -type f -print0)

echo "Backup/restore drill passed: SQLite integrity and content hashes verified"
