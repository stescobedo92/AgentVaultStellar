import script from '../../config/demo.json'
import { UnconfirmedError, type Receipt, type Rejection } from './vault'

export interface Step {
  title: string
  story: string
  to: 'destination' | 'attacker'
  amountXlm: number
  memo: string
  repeatUntilRejected?: boolean
  /** Null means the payment must be accepted. */
  expect: Rejection | null
}

export interface Attempt {
  id: number
  step: number
  to: string
  amount: bigint
  /** Missing while the network has not answered yet. */
  receipt?: Receipt
  /** Hash of a payment that was sent but whose result never arrived. */
  unconfirmed?: string
  /** The payment never reached the network. */
  unsent?: boolean
}

export type Outcome = 'sending' | 'paid' | 'blocked' | 'failed' | 'unconfirmed' | 'unsent'

export function outcome({ receipt, unconfirmed, unsent }: Attempt): Outcome {
  if (unsent) return 'unsent'
  if (unconfirmed) return 'unconfirmed'
  if (!receipt) return 'sending'
  if (!receipt.rejection) return 'paid'
  return receipt.rejection === 'Unknown' ? 'failed' : 'blocked'
}

/** The same script the Rust agent runs. */
export const steps = script as Step[]

/** Stops a repeated step from running for hours against a huge budget. */
const MAX_REPEATS = 20

/** Runs the script and reports each attempt when it starts and when it ends. */
export async function runDemo(
  pay: (to: string, amount: bigint, memo: string) => Promise<Receipt>,
  recipients: Record<Step['to'], string>,
  onAttempt: (attempt: Attempt) => void,
): Promise<void> {
  let id = 0
  for (const [index, step] of steps.entries()) {
    const limit = step.repeatUntilRejected ? MAX_REPEATS : 1
    for (let repeat = 0; repeat < limit; repeat++) {
      const amount = BigInt(step.amountXlm) * 10_000_000n
      const attempt: Attempt = { id: id++, step: index, to: recipients[step.to], amount }
      onAttempt(attempt)
      const receipt = await pay(attempt.to, amount, step.memo).catch((cause: unknown) => {
        const lost = cause instanceof UnconfirmedError ? { unconfirmed: cause.hash } : { unsent: true }
        onAttempt({ ...attempt, ...lost })
        throw cause
      })
      onAttempt({ ...attempt, receipt })
      if (receipt.rejection) break
    }
  }
}

/** The size of the latest payment with a result, if the contract blocked it. */
export function blockedAmount(attempts: Attempt[]): bigint | undefined {
  const latest = attempts.findLast((attempt) => attempt.receipt)
  return latest && outcome(latest) === 'blocked' ? latest.amount : undefined
}
