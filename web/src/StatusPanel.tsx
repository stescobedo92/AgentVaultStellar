import { accountUrl, contractUrl, config } from './config'
import type { Attempt } from './demo'
import { formatXlm, shorten } from './format'
import { paymentsToday, type Payment, type Vault } from './vault'

interface Props {
  vault: Vault
  payments: Payment[]
  lastAttempt: Attempt | undefined
}

export function StatusPanel({ vault, payments, lastAttempt }: Props) {
  const { state, balance } = vault
  return (
    <section className="door" aria-label="Vault status">
      <div className="door-top">
        <p className="balance">
          <strong>{formatXlm(balance)}</strong> XLM in the vault
        </p>
        <p className={state.paused ? 'lamp off' : 'lamp'}>
          {state.paused ? 'Paused: every payment is blocked' : 'Active: the agent can pay'}
        </p>
      </div>

      <Channel
        cap={state.max_per_payment}
        budget={state.daily_budget}
        spent={state.spent_today}
        blocks={paymentsToday(payments, Number(state.last_reset_day), state.spent_today)}
        blocked={lastAttempt?.receipt?.rejection ? lastAttempt.amount : undefined}
      />

      <dl className="parties">
        <div>
          <dt>Contract</dt>
          <dd>
            <a href={contractUrl}>{shorten(config.contractId)}</a>
          </dd>
        </div>
        <div>
          <dt>Owner, sets the rules</dt>
          <dd>
            <a href={accountUrl(state.owner)}>{shorten(state.owner)}</a>
          </dd>
        </div>
        <div>
          <dt>Agent, can only pay</dt>
          <dd>
            <a href={accountUrl(state.agent)}>{shorten(state.agent)}</a>
          </dd>
        </div>
      </dl>
    </section>
  )
}

interface ChannelProps {
  cap: bigint
  budget: bigint
  spent: bigint
  blocks: bigint[]
  /** Size of the last attempt, if the contract blocked it. */
  blocked: bigint | undefined
}

/**
 * The daily budget as a slot of fixed length. Payments are blocks that fill
 * it; the bracket below is the largest block the contract lets through.
 */
function Channel({ cap, budget, spent, blocks, blocked }: ChannelProps) {
  const length = spent > budget ? spent : budget
  const width = (amount: bigint) => `${Number((amount * 10_000n) / length) / 100}%`
  return (
    <div className="budget">
      <p className="budget-title">
        <span>
          <strong>{formatXlm(spent)}</strong> of {formatXlm(budget)} XLM spent today
        </span>
        <span className="muted">Resets at 00:00 UTC</span>
      </p>
      <div
        className="channel"
        role="progressbar"
        aria-label="Daily budget spent"
        aria-valuemin={0}
        aria-valuemax={Number(budget) / 1e7}
        aria-valuenow={Number(spent) / 1e7}
        aria-valuetext={`${formatXlm(spent)} of ${formatXlm(budget)} XLM`}
      >
        {blocks.map((amount, index) => (
          <span key={index} className="block" style={{ width: width(amount) }} />
        ))}
        {blocked !== undefined && <span className="block refused" style={{ width: width(blocked) }} />}
      </div>
      <div className="cap">
        <span className="bracket" style={{ width: width(cap < length ? cap : length) }} />
        <p>Largest payment allowed: {formatXlm(cap)} XLM</p>
      </div>
    </div>
  )
}
