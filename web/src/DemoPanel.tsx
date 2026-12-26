import { useState, type Dispatch, type SetStateAction } from 'react'
import { config, txUrl } from './config'
import { outcome, runDemo, steps, type Attempt, type Outcome } from './demo'
import { formatXlm, shorten } from './format'
import { explain } from './explain'
import { messageOf } from './feed'
import { keySigner } from './signers'
import { arg, submit, type VaultState } from './vault'

interface Props {
  state: VaultState
  attempts: Attempt[]
  setAttempts: Dispatch<SetStateAction<Attempt[]>>
  refresh: () => Promise<void>
}

export function DemoPanel({ state, attempts, setAttempts, refresh }: Props) {
  const [secret, setSecret] = useState(__AGENT_SECRET__)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string>()

  async function run() {
    setAttempts([])
    setError(undefined)
    setRunning(true)
    try {
      const agent = keySigner(secret)
      await runDemo(
        (to, amount, memo) =>
          submit(agent, 'pay', [arg.address(to), arg.amount(amount), arg.text(memo)], { evenIfRejected: true }),
        config,
        (attempt) => {
          setAttempts((known) => [...known.filter((a) => a.id !== attempt.id), attempt])
          if (attempt.receipt) void refresh()
        },
      )
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setRunning(false)
    }
  }

  const count = (wanted: Outcome) => attempts.filter((attempt) => outcome(attempt) === wanted).length
  const paid = count('paid')

  return (
    <section>
      <h2>Let the agent try</h2>
      <p>
        The agent signs four kinds of payment with its own key. The ones the contract blocks are sent too, so you can
        look up every result on the explorer.
      </p>

      {!__AGENT_SECRET__ && (
        <label className="field">
          Agent secret key
          <input
            type="password"
            autoComplete="off"
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
            placeholder="AGENT_SECRET from your .env"
          />
          <small>Testnet only. It stays in this page’s memory and is gone when you reload.</small>
        </label>
      )}

      <button className="primary" onClick={run} disabled={running || !secret}>
        {running ? 'Running demo…' : 'Run demo'}
      </button>
      {!running && <Outlook state={state} />}

      <ol className="steps">
        {steps.map((step, index) => (
          <li key={step.title}>
            <h3>{step.title}</h3>
            <p className="muted">{step.story}</p>
            <ul className="attempts" aria-live="polite">
              {attempts
                .filter((attempt) => attempt.step === index)
                .map((attempt) => (
                  <Result key={attempt.id} attempt={attempt} />
                ))}
            </ul>
          </li>
        ))}
      </ol>

      {error && (
        <p className="notice bad" role="alert">
          The demo stopped: {error}
        </p>
      )}
      {!running && !error && attempts.length > 0 && (
        <p className="notice" role="status">
          The agent made {paid} {paid === 1 ? 'payment' : 'payments'}. The contract blocked {count('blocked')}.
        </p>
      )}
    </section>
  )
}

/** Warns before a run that cannot show a successful payment. */
function Outlook({ state }: { state: VaultState }) {
  if (state.paused) return <p className="hint">The vault is paused, so the contract will block all of them.</p>
  if (state.spent_today + 50_000_000n > state.daily_budget) {
    return (
      <p className="hint">
        Today’s budget is used up, so the contract will block all of them. The owner can raise it, or it resets at
        00:00 UTC.
      </p>
    )
  }
  return null
}

const RESULTS: Record<Exclude<Outcome, 'blocked'>, string> = {
  sending: 'Waiting for the ledger…',
  paid: 'Paid',
  failed: 'Failed: no money moved',
  unconfirmed: 'No answer yet: check the transaction',
  unsent: 'Not sent',
}

function Result({ attempt }: { attempt: Attempt }) {
  const result = outcome(attempt)
  const hash = attempt.receipt?.hash ?? attempt.unconfirmed
  return (
    <li className={result}>
      <span>
        {formatXlm(attempt.amount)} XLM to {shorten(attempt.to)}
      </span>
      <strong>
        {result === 'blocked' ? `Blocked: ${explain(attempt.receipt!.rejection!)}` : RESULTS[result]}
      </strong>
      {hash && <a href={txUrl(hash)}>View transaction</a>}
    </li>
  )
}
