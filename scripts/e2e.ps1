# Deploys a throwaway vault to testnet and checks every business rule on-chain,
# including attacks by the agent and by a third party. Leaves config/ alone.
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

$env:CONFIG_FILE = Join-Path (Get-Location) 'target/e2e.json'
try {
    & ./scripts/deploy.ps1
    foreach ($line in Get-Content .env) {
        $name, $value = $line -split '=', 2
        Set-Item "Env:$name" $value
    }
    cargo test --package vault-agent --test e2e -- --ignored --nocapture
} finally {
    Remove-Item Env:CONFIG_FILE, Env:OWNER_SECRET, Env:AGENT_SECRET, Env:ATTACKER_SECRET -ErrorAction SilentlyContinue
}
exit $LASTEXITCODE
