#!/usr/bin/env bash
# Deploys a throwaway vault to testnet and checks every business rule on-chain,
# including attacks by the agent and by a third party. Leaves config/ alone.
set -euo pipefail
cd "$(dirname "$0")/.."

mkdir -p target
export CONFIG_FILE="$PWD/target/e2e.json"
# Compile the test while the vault is being deployed.
cargo test --quiet --package vault-agent --test e2e --no-run &
./scripts/deploy.sh
wait $!
set -a
. ./.env
set +a
cargo test --package vault-agent --test e2e -- --ignored --nocapture
