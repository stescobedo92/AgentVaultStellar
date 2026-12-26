#!/usr/bin/env bash
# Deploys a ready-to-use vault to Stellar testnet, from zero, in one command:
# accounts, build, deploy, rules, allowlist, funding, config file.
#
# Keys are created once in .testnet-keys/ and reused, so running this again gives
# you a new vault without losing access to the previous one.
set -euo pipefail
cd "$(dirname "$0")/.."

CONFIG_FILE="${CONFIG_FILE:-config/testnet.json}"
XLM=10000000
MAX_PER_PAYMENT=$((10 * XLM))
DAILY_BUDGET=$((25 * XLM))
FUNDING=$((1000 * XLM))

for tool in stellar cargo; do
  command -v "$tool" >/dev/null || { echo "Missing '$tool'. See README.md > Requirements." >&2; exit 1; }
done

export STELLAR_NETWORK=testnet
sc() { stellar --config-dir .testnet-keys "$@"; }

mkdir -p .testnet-keys "$(dirname "$CONFIG_FILE")"
printf '[settings]\ndotenv_parent_resolution = false\n' > .testnet-keys/config.toml

echo "==> 1/5 Accounts"
for name in owner agent destination attacker; do
  if [ -f ".testnet-keys/identity/$name.toml" ]; then
    sc keys fund "$name"
  else
    sc keys generate "$name" --as-secret --fund
  fi
done
OWNER=$(sc keys public-key owner)
AGENT=$(sc keys public-key agent)
DESTINATION=$(sc keys public-key destination)
ATTACKER=$(sc keys public-key attacker)

echo "==> 2/5 Build"
sc contract build --package agent-vault-stellar --locked

echo "==> 3/5 Deploy"
TOKEN_ID=$(sc contract id asset --asset native)
DEPLOY_LEDGER=$(sc ledger latest --output json | sed -n 's/.*"sequence":[[:space:]]*\([0-9][0-9]*\).*/\1/p')
[ -n "$DEPLOY_LEDGER" ] || { echo "Could not read the latest ledger number." >&2; exit 1; }
CONTRACT_ID=$(sc contract deploy --source-account owner \
  --wasm target/wasm32v1-none/release/agent_vault_stellar.wasm)

echo "==> 4/5 Initialize, allowlist, fund"
owner_call() { sc contract invoke --id "$CONTRACT_ID" --source-account owner -- "$@"; }
owner_call initialize --owner "$OWNER" --agent "$AGENT" --token "$TOKEN_ID" \
  --max_per_payment "$MAX_PER_PAYMENT" --daily_budget "$DAILY_BUDGET"
owner_call add_to_allowlist --address "$DESTINATION"
owner_call deposit --from "$OWNER" --amount "$FUNDING"

echo "==> 5/5 Write $CONFIG_FILE and .env"
# Read the keys first: bash ignores a command that fails inside a here-document.
OWNER_SECRET=$(sc keys secret owner)
AGENT_SECRET=$(sc keys secret agent)
ATTACKER_SECRET=$(sc keys secret attacker)
cat > "$CONFIG_FILE" <<JSON
{
  "network": "testnet",
  "networkPassphrase": "Test SDF Network ; September 2015",
  "rpcUrl": "https://soroban-testnet.stellar.org",
  "explorerUrl": "https://stellar.expert/explorer/testnet",
  "contractId": "$CONTRACT_ID",
  "tokenId": "$TOKEN_ID",
  "deployLedger": $DEPLOY_LEDGER,
  "owner": "$OWNER",
  "agent": "$AGENT",
  "destination": "$DESTINATION",
  "attacker": "$ATTACKER"
}
JSON
(
  umask 077
  cat > .env <<ENV
OWNER_SECRET=$OWNER_SECRET
AGENT_SECRET=$AGENT_SECRET
ATTACKER_SECRET=$ATTACKER_SECRET
ENV
)

echo
echo "Vault ready: https://stellar.expert/explorer/testnet/contract/$CONTRACT_ID"
