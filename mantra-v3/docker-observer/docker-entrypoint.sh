#!/bin/sh
set -eu

BOOTSTRAP_BASE="${MANTRA_BOOTSTRAP_URL:-https://satya.yugala.org/downloads/mantra-bootstrap}"
PEER_URL="${MANTRA_PEER:-https://satya.yugala.org/mantra-api}"
POLL_MS="${MANTRA_POLL_MS:-2000}"

mkdir -p /bootstrap /data
chmod 700 /data

if [ ! -f /data/ledger.sqlite ] && [ -f /snapshot/ledger.sqlite ]; then
  echo "[mantra-observer] Initializing /data/ledger.sqlite from mounted checkpoint snapshot..."
  cp /snapshot/ledger.sqlite /data/ledger.sqlite
  chmod 600 /data/ledger.sqlite
fi

fetch_verified() {
  file="$1"
  expected_sha="$2"
  dest="/bootstrap/${file}"
  if [ ! -f "$dest" ]; then
    echo "[mantra-observer] Downloading ${file}..."
    curl -fsSL "${BOOTSTRAP_BASE}/${file}" -o "${dest}.tmp"
    actual_sha="$(sha256sum "${dest}.tmp" | awk '{print $1}')"
    if [ "$actual_sha" != "$expected_sha" ]; then
      echo "[mantra-observer] Checksum mismatch for ${file}: got ${actual_sha}, expected ${expected_sha}" >&2
      rm -f "${dest}.tmp"
      exit 1
    fi
    mv "${dest}.tmp" "$dest"
    echo "[mantra-observer] Verified ${file} (${actual_sha})"
  fi
}

fetch_verified "journal.json" "e01f600d2283c903d8419b78b3308ccaa11cbd0a90cdca4a2dc8a8f822f124b0"
fetch_verified "policy.json" "f5acf79c5b03b3bfd44fce38f30eb617a8891c78511b610d239eb134ce1b288b"
fetch_verified "edition-seed.sqlite" "26c42c922a806e28a2a4679960ae76a04658c117fcb253afc42bd76c75ea0cda"

exec node panini/node-cli.cjs observe \
  --journal /bootstrap/journal.json \
  --policy /bootstrap/policy.json \
  --database /data/ledger.sqlite \
  --edition-seed /bootstrap/edition-seed.sqlite \
  --peer "${PEER_URL}" \
  --listen-bind 0.0.0.0 \
  --port 29055 \
  --period "${POLL_MS}"
