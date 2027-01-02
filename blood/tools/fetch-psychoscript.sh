#!/bin/sh
set -eu

# Stages anomalyco/psychoscript's pure-Blood VM into git-ignored blood/vendor/psychoscript.
# Upstream blood/psychoscript/package.blood omits `source: .Blood` on `regex`, so we write
# the manifest cleanly here and stamp VERSION so repeated runs are instant no-ops.

COMMIT="1796b241abb4c45d58da9354e2e6fb247d018ed4"
REPO="https://github.com/anomalyco/psychoscript.git"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/vendor/psychoscript"
STAMP="$DEST/VERSION"

if [ -f "$STAMP" ] && [ "$(cat "$STAMP")" = "$COMMIT" ] && [ -d "$DEST/src" ] && [ -f "$DEST/package.blood" ]; then
    exit 0
fi

TMP="$(mktemp -d "${TMPDIR:-/tmp}/psychoscript-fetch.XXXXXX")"
cleanup() {
    rm -rf "$TMP"
}
trap cleanup EXIT

git init -q "$TMP"
git -C "$TMP" remote add origin "$REPO"
git -C "$TMP" sparse-checkout init --cone
git -C "$TMP" sparse-checkout set blood/psychoscript/src
git -C "$TMP" fetch --depth 1 -q origin "$COMMIT"
git -C "$TMP" checkout -q FETCH_HEAD

ACTUAL="$(git -C "$TMP" rev-parse HEAD)"
if [ "$ACTUAL" != "$COMMIT" ]; then
    echo "expected psychoscript commit $COMMIT, got $ACTUAL" >&2
    exit 1
fi

rm -rf "$DEST"
mkdir -p "$DEST"
cp -R "$TMP/blood/psychoscript/src" "$DEST/src"

cat > "$DEST/package.blood" <<'EOF'
Package {
    name: "psychoscript"
    version: "0.1.0"
    src: "src"
    deps: [Dep { name: "regex", source: .Blood }]
    caps: []
    test_caps: [.Clock]
}
EOF

printf '%s\n' "$COMMIT" > "$STAMP"
