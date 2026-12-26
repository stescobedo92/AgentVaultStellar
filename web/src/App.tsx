import { useState } from 'react'
import { contractUrl } from './config'
import { blockedAmount, type Attempt } from './demo'
import { DemoPanel } from './DemoPanel'
import { History } from './History'
import { OwnerPanel } from './OwnerPanel'
import { StatusPanel } from './StatusPanel'
import { useVault } from './useVault'

export function App() {
  const { vault, payments, error, refresh } = useVault()
  const [attempts, setAttempts] = useState<Attempt[]>([])

  return (
    <div className="page">
      <header>
        <p className="brand">AgentVaultStellar</p>
        <h1>The wallet AI agents can’t drain.</h1>
        <p className="lead">
          This AI agent holds a real key to <a href={contractUrl}>a vault on Stellar testnet</a>. It can pay, but only
          within limits that the owner sets and the contract enforces.
        </p>
      </header>

      {error && (
        <p className="notice bad" role="alert">
          Could not read everything from the network: {error}. Trying again every 5 seconds.
        </p>
      )}
      {!vault && !error && <p className="muted">Reading the vault from Stellar testnet…</p>}

      {vault && (
        <main>
          <StatusPanel vault={vault} payments={payments ?? []} blocked={blockedAmount(attempts)} />
          <div className="columns">
            <DemoPanel state={vault.state} attempts={attempts} setAttempts={setAttempts} refresh={refresh} />
            <OwnerPanel state={vault.state} refresh={refresh} />
          </div>
          <History payments={payments} />
        </main>
      )}
    </div>
  )
}
