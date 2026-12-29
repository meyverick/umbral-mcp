#!/usr/bin/env bash
# Umbral MCP package gate (package-owned; run directly or via the root
# harness: scripts/check.sh --package umbral-mcp).
# Usage: scripts/check.sh [--quick]
#
# Slots: 1 format/lint/types (frozen lockfile), 2 tests,
# 3 tracked-asset names + documentation topology + manifest/funding
# parity (offline), 4 bundle build, 5 clean-clone (root-owned, never run
# here), 6 CLI + MCP handshake smoke. --quick runs slots 1-3 only and
# skips the slow build/runtime work. Slot 6 checks --help/--version,
# then runs a real offline MCP handshake against the slot-4 bundle:
# initialize, notifications/initialized and tools/list over stdio with
# every UMBRAL_* variable unset (no tool calls, no network), requiring
# serverInfo.name "umbral" and a non-empty tools list.
set -euo pipefail

cd "$(dirname "$0")/.."
QUICK=0
for arg in "$@"; do
    case "$arg" in
        --quick) QUICK=1 ;;
        *)
            echo "FAIL: unknown argument: $arg"
            echo "usage: scripts/check.sh [--quick]"
            exit 2
            ;;
    esac
done

PKG_VERSION=""

# Slot 1: Format, lint and type checking (frozen lockfile first).
echo "== 1/6 format, lint, types =="
bun install --frozen-lockfile
echo "  lockfile: OK"
bun run lint
echo "  format + lint: OK"
bun run typecheck
echo "  types: OK"

# Slot 2: Unit and integration tests.
echo "== 2/6 tests =="
bun run test
echo "  tests: OK"

# Slot 3: Asset names, documentation topology, manifest/funding parity.
# Filesystem-based (no git index reads) so an uncommitted scaffold
# checkout is fully checked instead of silently scanning nothing.
echo "== 3/6 tracked assets and documentation =="
leaks="$(find . \( -path ./node_modules -o -path ./dist -o -path ./.git \) -prune -o -type f \( -name '.env' -o -name '.env.*' -o -name '*.env' -o -name '*.pem' -o -name '*.key' -o -name '*.p12' -o -name 'id_rsa*' \) -print)"
if [ -n "$leaks" ]; then
    printf '%s\n' "$leaks" | sed 's/^/  X sensitive file: /'
    echo "FAIL: credential-shaped files found"
    exit 1
fi
echo "  asset names: OK"

docs_fail=0
while IFS= read -r readme; do
    if grep -qE '^[[:space:]]*```' "$readme"; then
        echo "  X $readme has fenced code blocks (spotlight must stay non-technical)"
        docs_fail=1
    fi
done < <(find . \( -path ./node_modules -o -path ./dist -o -path ./.git \) -prune -o -type f -name 'README.md' -print)
for page in wiki/index.md wiki/01-getting-started.md wiki/02-guides-and-workflows.md \
    wiki/03-architecture-and-internals.md wiki/04-mastery-and-extension.md; do
    if [ ! -f "$page" ]; then
        echo "  X missing wiki page: $page"
        docs_fail=1
    fi
done
if [ ! -d wiki/adr ] || [ -z "$(ls wiki/adr/*.md 2>/dev/null)" ]; then
    echo "  X wiki/adr holds no architecture decision records"
    docs_fail=1
fi
if ! grep -q 'okf_version: "0.2"' wiki/index.md 2>/dev/null; then
    echo "  X wiki/index.md lacks OKF v0.2 frontmatter"
    docs_fail=1
fi
if [ "$docs_fail" -ne 0 ]; then
    echo "FAIL: documentation topology is incomplete"
    exit 1
fi
echo "  docs topology: OK"

# Manifest sanity + offline funding-ledger parity: the deps-sha256 marker
# is identical in DEPENDENCIES.md and .github/FUNDING.yml, the ledger's
# npm package set equals package.json's declared dependencies, and every
# ledger funding URL is present in FUNDING.yml. No network access.
funding_fail=0
if [ ! -f DEPENDENCIES.md ] || [ ! -f .github/FUNDING.yml ]; then
    echo "  X funding ledgers missing (DEPENDENCIES.md / .github/FUNDING.yml)"
    funding_fail=1
else
    manifest_name="$(bun -e 'const p = await Bun.file("package.json").json(); console.log(p.name ?? "")')" || { echo "FAIL: package.json does not parse"; exit 1; }
    PKG_VERSION="$(bun -e 'const p = await Bun.file("package.json").json(); console.log(p.version ?? "")')" || { echo "FAIL: package.json does not parse"; exit 1; }
    bin_target="$(bun -e 'const p = await Bun.file("package.json").json(); console.log(p.bin?.umbral ?? "")')" || { echo "FAIL: package.json does not parse"; exit 1; }
    if [ "$manifest_name" != "umbral-mcp" ]; then
        echo "  X package.json name is '$manifest_name', expected umbral-mcp"
        funding_fail=1
    fi
    case "$PKG_VERSION" in
        [0-9]*.[0-9]*.[0-9]*) ;;
        *)
            echo "  X package.json version is not x.y.z: '$PKG_VERSION'"
            funding_fail=1
            ;;
    esac
    if [ -z "$bin_target" ] || [ ! -f "$bin_target" ]; then
        echo "  X package.json bin.umbral target missing: '$bin_target'"
        funding_fail=1
    fi
    ledger_hash="$(grep -oE '[0-9a-f]{64}' DEPENDENCIES.md | head -n 1 || true)"
    funding_hash="$(grep -oE '[0-9a-f]{64}' .github/FUNDING.yml | head -n 1 || true)"
    if [ -z "$ledger_hash" ] || [ "$ledger_hash" != "$funding_hash" ]; then
        echo "  X deps-sha256 marker differs between DEPENDENCIES.md and .github/FUNDING.yml"
        funding_fail=1
    fi
    ledger_pkgs="$(awk -F'|' '/^\|/ { eco = $2; pkg = $3; gsub(/^[ \t]+|[ \t]+$/, "", eco); gsub(/^[ \t]+|[ \t]+$/, "", pkg); if (eco == "npm" && pkg != "") print pkg }' DEPENDENCIES.md | sort)"
    manifest_pkgs="$(bun -e 'const p = await Bun.file("package.json").json(); console.log([...Object.keys(p.dependencies || {}), ...Object.keys(p.devDependencies || {})].sort().join("\n"))')" || { echo "FAIL: package.json does not parse"; exit 1; }
    if [ "$ledger_pkgs" != "$manifest_pkgs" ]; then
        echo "  X DEPENDENCIES.md package set differs from package.json dependencies"
        funding_fail=1
    fi
    while IFS= read -r url; do
        [ -n "$url" ] || continue
        if ! grep -Fq -- "$url" .github/FUNDING.yml; then
            echo "  X funding URL missing from FUNDING.yml: $url"
            funding_fail=1
        fi
    done <<< "$(awk -F'|' '/^\|/ { eco = $2; url = $4; gsub(/^[ \t]+|[ \t]+$/, "", eco); gsub(/^[ \t]+|[ \t]+$/, "", url); if (eco == "npm" && url ~ /^https:\/\//) print url }' DEPENDENCIES.md)"
fi
if [ "$funding_fail" -ne 0 ]; then
    echo "FAIL: manifest/funding parity is incomplete"
    exit 1
fi
echo "  manifest + funding parity: OK"

# --- Fast loop exit boundary: build and smoke are slow/runtime work ---
if [ "$QUICK" -eq 1 ]; then
    echo "fast checks passed; build and smoke skipped (--quick)"
    exit 0
fi

# Slot 4: Bundle verification.
echo "== 4/6 bundle =="
bun run build >/dev/null
if [ ! -s dist/main.js ]; then
    echo "FAIL: bundle output dist/main.js missing or empty"
    exit 1
fi
echo "  bundle: OK"

# Slot 5: Clean-clone sandbox is owned by the root harness only. This
# hook runs from uncommitted checkouts, so it never clones or requires a
# commit; it reports the boundary instead of passing silently.
echo "== 5/6 clean-clone sandbox (root-owned) =="
echo "  skipped here: run the root harness for the workshop sandbox"

# Slot 6: CLI smoke plus a real offline MCP handshake against the
# slot-4 bundle. --help/--version must answer with exit 0, empty stderr
# and no configuration required. The handshake starts the bundle with
# every UMBRAL_* variable unset, sends initialize,
# notifications/initialized and tools/list over stdio (no tool calls,
# no network), requires serverInfo.name "umbral" and a non-empty tools
# list (the exact tool set is owned by test/, never hardcoded here),
# then closes stdin and requires exit 0 within 5 seconds.
echo "== 6/6 CLI + MCP handshake smoke =="
if ! help_out="$(bun src/main.ts --help 2>/dev/null)"; then
    echo "FAIL: --help did not exit 0"
    exit 1
fi
case "$help_out" in
    *"umbral-mcp v${PKG_VERSION}"*) ;;
    *)
        echo "FAIL: --help output does not name umbral-mcp v$PKG_VERSION"
        exit 1
        ;;
esac
if ! version_out="$(bun src/main.ts --version 2>/dev/null)"; then
    echo "FAIL: --version did not exit 0"
    exit 1
fi
if [ "$version_out" != "$PKG_VERSION" ]; then
    echo "FAIL: --version printed '$version_out', expected '$PKG_VERSION'"
    exit 1
fi
err_out="$(bun src/main.ts --version 2>&1 >/dev/null)"
if [ -n "$err_out" ]; then
    echo "FAIL: --version wrote to stderr: $err_out"
    exit 1
fi
echo "  help/version smoke: OK"

initialize='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}'
initialized='{"jsonrpc":"2.0","method":"notifications/initialized"}'
tools_list='{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'

# Relative temp files (package root) so both bash and the native bun
# binary resolve the same paths on Git Bash/Windows and on Linux.
smoke_out="$(mktemp ./.smoke-out.XXXXXX)"
smoke_err="$(mktemp ./.smoke-err.XXXXXX)"
{
    printf '%s\n' "$initialize" "$initialized" "$tools_list"
} | (
    # Launch with no UMBRAL_* configuration in the environment.
    for smoke_var in $(compgen -e UMBRAL_ 2>/dev/null || true); do
        unset "$smoke_var"
    done
    exec bun dist/main.js
) >"$smoke_out" 2>"$smoke_err" &
smoke_pid=$!

# The piped input closes stdin right after the three messages; the
# server must exit 0 promptly on EOF. Poll with a 5-second deadline
# instead of GNU timeout, so this behaves the same everywhere.
smoke_status=0
smoke_timeout=0
for _ in 1 2 3 4 5; do
    kill -0 "$smoke_pid" 2>/dev/null || break
    sleep 1
done
if kill -0 "$smoke_pid" 2>/dev/null; then
    smoke_timeout=1
    kill "$smoke_pid" 2>/dev/null || true
fi
wait "$smoke_pid" 2>/dev/null || smoke_status=$?

smoke_fail=0
smoke_detail=""
if [ "$smoke_timeout" -eq 1 ]; then
    echo "FAIL: MCP handshake process did not exit within 5s of stdin closing"
    smoke_fail=1
elif [ "$smoke_status" -ne 0 ]; then
    echo "FAIL: MCP handshake process exited $smoke_status"
    smoke_fail=1
fi
if [ "$smoke_fail" -eq 0 ]; then
    # Parse the newline-delimited JSON-RPC replies: id 1 must name the
    # server, id 2 must return a non-empty tools array of named tools.
    if ! smoke_detail="$(SMOKE_OUT_FILE="$smoke_out" bun -e '
const text = await Bun.file(process.env.SMOKE_OUT_FILE).text();
let initializeReply = null;
let toolsReply = null;
for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let msg;
    try { msg = JSON.parse(trimmed); } catch { continue; }
    if (msg.id === 1) initializeReply = msg;
    else if (msg.id === 2) toolsReply = msg;
}
if (!initializeReply || initializeReply.error) {
    console.error("FAIL: no usable initialize reply (id 1)");
    process.exit(1);
}
const serverName = initializeReply.result?.serverInfo?.name;
if (serverName !== "umbral") {
    console.error(`FAIL: initialize serverInfo.name is ${JSON.stringify(serverName)}, expected "umbral"`);
    process.exit(1);
}
if (!toolsReply || toolsReply.error) {
    console.error("FAIL: no usable tools/list reply (id 2)");
    process.exit(1);
}
const tools = toolsReply.result?.tools;
if (!Array.isArray(tools) || tools.length === 0) {
    console.error("FAIL: tools/list returned no tools");
    process.exit(1);
}
if (tools.some((tool) => typeof tool?.name !== "string" || tool.name === "")) {
    console.error("FAIL: tools/list returned a tool without a name");
    process.exit(1);
}
console.log(`  MCP handshake: serverInfo.name=umbral, ${tools.length} tool(s) listed`);
')"; then
        smoke_fail=1
    fi
fi
if [ "$smoke_fail" -ne 0 ]; then
    if [ -n "$smoke_detail" ]; then
        printf '%s\n' "$smoke_detail"
    fi
    if [ -s "$smoke_err" ]; then
        echo "  server stderr:"
        head -n 5 "$smoke_err" | sed 's/^/    /'
    fi
    rm -f "$smoke_out" "$smoke_err"
    echo "FAIL: MCP handshake smoke failed"
    exit 1
fi
rm -f "$smoke_out" "$smoke_err"
printf '%s\n' "$smoke_detail"
echo "  MCP handshake smoke: OK"

echo "lane: OK"
