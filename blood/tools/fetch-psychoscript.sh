#!/bin/sh
set -eu

# Stages anomalyco/psychoscript's pure-Blood VM into git-ignored blood/vendor/psychoscript.
# Upstream blood/psychoscript/package.blood omits `source: .Blood` on `regex`, so we write
# the manifest cleanly here and verify both the pinned git commit and the src tree SHA-256.

COMMIT="1796b241abb4c45d58da9354e2e6fb247d018ed4"
SRC_TREE_SHA256="dbc70fa565e22ce4fab1b8d38aa23d1efaec43c6e23a35783499646ba878e915"
REPO="https://github.com/anomalyco/psychoscript.git"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/vendor/psychoscript"
STAMP="$DEST/VERSION"

hash_cmd() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$@"
    else
        shasum -a 256 "$@"
    fi
}

compute_tree_hash() {
    dir="$1"
    [ -d "$dir" ] || return 1
    (
        cd "$dir"
        LC_ALL=C find . -type f | LC_ALL=C sort | while IFS= read -r rel; do
            hash_cmd "$rel"
        done
    ) | hash_cmd | awk '{print $1}'
}

if [ -f "$STAMP" ] && [ "$(cat "$STAMP")" = "$COMMIT" ] && [ -d "$DEST/src" ] && [ -f "$DEST/package.blood" ]; then
    CACHED_TREE="$(compute_tree_hash "$DEST/src" || true)"
    if [ "$CACHED_TREE" = "$SRC_TREE_SHA256" ]; then
        exit 0
    fi
    echo "psychoscript cache digest mismatch (got ${CACHED_TREE:-missing}); re-staging from $COMMIT" >&2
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

STAGED_TREE="$(compute_tree_hash "$TMP/blood/psychoscript/src")"
if [ "$STAGED_TREE" != "$SRC_TREE_SHA256" ]; then
    echo "expected psychoscript src tree digest $SRC_TREE_SHA256, got $STAGED_TREE" >&2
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
