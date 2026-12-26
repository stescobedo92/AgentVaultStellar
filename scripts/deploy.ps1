# Deploys a ready-to-use vault to Stellar testnet, from zero, in one command:
# accounts, build, deploy, rules, allowlist, funding, config file.
#
# Keys are created once in .testnet-keys/ and reused, so running this again gives
# you a new vault without losing access to the previous one.
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

$ConfigFile = if ($env:CONFIG_FILE) { $env:CONFIG_FILE } else { 'config/testnet.json' }
$Xlm = 10000000
$MaxPerPayment = 10 * $Xlm
$DailyBudget = 25 * $Xlm
$Funding = 1000 * $Xlm

foreach ($tool in 'stellar', 'cargo') {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "Missing '$tool'. See README.md > Requirements."
    }
}

$env:STELLAR_NETWORK = 'testnet'
function Invoke-Stellar {
    & stellar --config-dir .testnet-keys @args
    if ($LASTEXITCODE -ne 0) { throw "stellar $($args -join ' ') failed" }
}
# Always UTF-8 without BOM, on Windows PowerShell 5.1 too.
function Write-TextFile([string]$Path, [string[]]$Lines) {
    $full = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
    [IO.Directory]::CreateDirectory((Split-Path $full)) | Out-Null
    [IO.File]::WriteAllText($full, ($Lines -join "`n") + "`n")
}

Write-TextFile '.testnet-keys/config.toml' '[settings]', 'dotenv_parent_resolution = false'

Write-Host '==> 1/5 Accounts'
foreach ($name in 'owner', 'agent', 'destination', 'attacker') {
    if (Test-Path ".testnet-keys/identity/$name.toml") {
        Invoke-Stellar keys fund $name
    } else {
        Invoke-Stellar keys generate $name --as-secret --fund
    }
}
$Owner = Invoke-Stellar keys public-key owner
$Agent = Invoke-Stellar keys public-key agent
$Destination = Invoke-Stellar keys public-key destination
$Attacker = Invoke-Stellar keys public-key attacker

Write-Host '==> 2/5 Build'
Invoke-Stellar contract build --package agent-vault-stellar --locked

Write-Host '==> 3/5 Deploy'
$TokenId = Invoke-Stellar contract id asset --asset native
$DeployLedger = (Invoke-Stellar ledger latest --output json | Out-String | ConvertFrom-Json).sequence
$ContractId = Invoke-Stellar contract deploy --source-account owner `
    --wasm target/wasm32v1-none/release/agent_vault_stellar.wasm

Write-Host '==> 4/5 Initialize, allowlist, fund'
# '--' is quoted because PowerShell drops a bare one before it reaches @args.
function Invoke-AsOwner {
    Invoke-Stellar contract invoke --id $ContractId --source-account owner '--' @args
}
Invoke-AsOwner initialize --owner $Owner --agent $Agent --token $TokenId `
    --max_per_payment $MaxPerPayment --daily_budget $DailyBudget
Invoke-AsOwner add_to_allowlist --address $Destination
Invoke-AsOwner deposit --from $Owner --amount $Funding

Write-Host "==> 5/5 Write $ConfigFile and .env"
Write-TextFile $ConfigFile @"
{
  "network": "testnet",
  "networkPassphrase": "Test SDF Network ; September 2015",
  "rpcUrl": "https://soroban-testnet.stellar.org",
  "explorerUrl": "https://stellar.expert/explorer/testnet",
  "contractId": "$ContractId",
  "tokenId": "$TokenId",
  "deployLedger": $DeployLedger,
  "owner": "$Owner",
  "agent": "$Agent",
  "destination": "$Destination",
  "attacker": "$Attacker"
}
"@.Replace("`r`n", "`n")
Write-TextFile '.env' @(
    "OWNER_SECRET=$(Invoke-Stellar keys secret owner)"
    "AGENT_SECRET=$(Invoke-Stellar keys secret agent)"
    "ATTACKER_SECRET=$(Invoke-Stellar keys secret attacker)"
)

Write-Host ''
Write-Host "Vault ready: https://stellar.expert/explorer/testnet/contract/$ContractId"
