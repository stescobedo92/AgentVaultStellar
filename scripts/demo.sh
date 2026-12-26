#!/usr/bin/env bash
# Runs the agent demo. The owner first reopens today's budget, so the demo can
# be repeated; the agent process itself only ever receives AGENT_SECRET.
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env ] && [ -f config/testnet.json ] || { echo "Run scripts/deploy.sh first." >&2; exit 1; }
XLM=10000000
CONTRACT_ID=$(sed -n 's/.*"contractId": "\(.*\)".*/\1/p' config/testnet.json)
as_owner() {
  stellar --config-dir .testnet-keys --quiet contract invoke --network testnet \
    --id "$CONTRACT_ID" --source-account owner "$@"
}

SPENT=$(as_owner --send no -- get_state | sed -n 's/.*"spent_today":"\([0-9]*\)".*/\1/p')
echo "Owner: allowing the agent 25 XLM more today..."
as_owner -- set_rules --max_per_payment $((10 * XLM)) --daily_budget $((SPENT + 25 * XLM)) >/dev/null

AGENT_SECRET=$(sed -n 's/^AGENT_SECRET=//p' .env) cargo run --quiet --package vault-agent
