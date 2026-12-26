# Runs the agent demo. The owner first reopens today's budget, so the demo can
# be repeated; the agent process itself only ever receives AGENT_SECRET.
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

if (-not ((Test-Path .env) -and (Test-Path config/testnet.json))) { throw 'Run scripts/deploy.ps1 first.' }
$Xlm = 10000000
$ContractId = (Get-Content config/testnet.json -Raw | ConvertFrom-Json).contractId
function Invoke-AsOwner {
    & stellar --config-dir .testnet-keys --quiet contract invoke --network testnet `
        --id $ContractId --source-account owner @args
    if ($LASTEXITCODE -ne 0) { throw 'The owner transaction failed.' }
}

$Spent = [long](Invoke-AsOwner --send no '--' get_state | ConvertFrom-Json).spent_today
Write-Host 'Owner: allowing the agent 25 XLM more today...'
Invoke-AsOwner '--' set_rules --max_per_payment (10 * $Xlm) --daily_budget ($Spent + 25 * $Xlm) | Out-Null

$env:AGENT_SECRET = (Get-Content .env | Where-Object { $_ -like 'AGENT_SECRET=*' }) -replace '^AGENT_SECRET='
try { cargo run --quiet --package vault-agent } finally { Remove-Item Env:AGENT_SECRET }
exit $LASTEXITCODE
