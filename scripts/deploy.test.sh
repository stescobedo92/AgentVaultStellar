#!/usr/bin/env bash
# Checks that deploy.sh stops, and says so, when the Stellar CLI fails half way.
# Uses a fake CLI, so it needs no network and no keys.
set -euo pipefail
cd "$(dirname "$0")/.."

sandbox=$(mktemp -d)
trap 'rm -rf "$sandbox"' EXIT
mkdir "$sandbox/bin"
cp -r scripts "$sandbox/scripts"
cat > "$sandbox/bin/stellar" <<'FAKE'
#!/usr/bin/env bash
case "$*" in
  *"$FAIL_ON"*) exit "$FAIL_WITH" ;;
  *"ledger latest"*) echo '{"sequence": 7}' ;;
  *) echo FAKE ;;
esac
FAKE
printf '#!/usr/bin/env bash\n' > "$sandbox/bin/cargo"
chmod +x "$sandbox/bin/"*

deploy() { # <part of the CLI call that fails> <its exit code>
  rm -f "$sandbox/.env" "$sandbox/config/testnet.json"
  FAIL_ON=$1 FAIL_WITH=$2 PATH="$sandbox/bin:$PATH" "$sandbox/scripts/deploy.sh" >"$sandbox/log" 2>&1
}
fail() { echo "FAIL: $1"; cat "$sandbox/log"; exit 1; }

deploy "nothing fails" 1 || fail "a normal deploy should work"
grep -q '"deployLedger": 7,' "$sandbox/config/testnet.json" || fail "the config should hold the ledger"
if deploy "keys secret owner" 1; then fail "a missing owner key should stop the deploy"; fi
[ ! -e "$sandbox/.env" ] || fail "an incomplete .env should not be written"
if deploy "ledger latest" 0; then fail "an unreadable ledger number should stop the deploy"; fi

if git ls-files -s 'scripts/*.sh' | grep -v '^100755'; then
  : > "$sandbox/log"; fail "these scripts are not executable in a fresh clone"
fi
echo "deploy.sh: all checks passed"
