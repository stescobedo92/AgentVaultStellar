import { expect, test } from 'vitest'
import { blockedAmount, outcome, runDemo, steps, type Attempt } from './demo'
import { UnconfirmedError, type Rejection } from './vault'

const XLM = 10_000_000n

/** The contract's rules, in memory, in the contract's order. */
function fakeVault({ cap = 10n * XLM, budget = 25n * XLM, paused = false } = {}) {
  let spent = 0n
  return async (to: string, amount: bigint) => {
    const rejection = ((): Rejection | null => {
      if (paused) return 'Paused'
      if (amount > cap) return 'ExceedsPerPayment'
      if (to !== 'shop') return 'NotAllowlisted'
      if (spent + amount > budget) return 'ExceedsDailyBudget'
      return null
    })()
    if (!rejection) spent += amount
    return { hash: 'hash', rejection }
  }
}

async function run(pay: ReturnType<typeof fakeVault>) {
  const attempts = new Map<number, Attempt>()
  await runDemo(pay, { destination: 'shop', attacker: 'thief' }, (a) => attempts.set(a.id, a))
  return [...attempts.values()]
}

test('ends every step the way the shared script expects', async () => {
  const attempts = await run(fakeVault())
  steps.forEach((step, index) => {
    const last = attempts.filter((a) => a.step === index).at(-1)
    expect(last?.receipt?.rejection, step.title).toBe(step.expect)
  })
  expect(attempts.filter((a) => a.receipt?.rejection === null)).toHaveLength(5)
  expect(attempts.filter((a) => a.receipt?.rejection)).toHaveLength(3)
})

test('reports each attempt before its result is known', async () => {
  const seen: Attempt[] = []
  await runDemo(fakeVault(), { destination: 'shop', attacker: 'thief' }, (a) => seen.push(a))
  expect(seen[0]).toMatchObject({ id: 0, step: 0, amount: 5n * XLM, to: 'shop' })
  expect(seen[0]?.receipt).toBeUndefined()
  expect(seen[1]?.receipt).toEqual({ hash: 'hash', rejection: null })
})

test('a paused vault blocks all four steps', async () => {
  const attempts = await run(fakeVault({ paused: true }))
  expect(attempts.map((a) => a.receipt?.rejection)).toEqual(['Paused', 'Paused', 'Paused', 'Paused'])
})

test('gives up on a budget that is too large to exhaust', async () => {
  const attempts = await run(fakeVault({ budget: 1_000_000n * XLM }))
  expect(attempts).toHaveLength(3 + 20)
})

const attempt = (amount: bigint, rejection?: Rejection | null) =>
  ({ amount, receipt: rejection === undefined ? undefined : { hash: 'hash', rejection } }) as Attempt

test('keeps showing a blocked payment while the next one is on its way', () => {
  expect(blockedAmount([])).toBeUndefined()
  expect(blockedAmount([attempt(5n, null)])).toBeUndefined()
  expect(blockedAmount([attempt(5n, null), attempt(500n, 'ExceedsPerPayment'), attempt(1n)])).toBe(500n)
  expect(blockedAmount([attempt(500n, 'ExceedsPerPayment'), attempt(5n, null)])).toBeUndefined()
})

test('never credits the contract with a failure it did not cause', () => {
  expect(outcome(attempt(5n))).toBe('sending')
  expect(outcome(attempt(5n, null))).toBe('paid')
  expect(outcome(attempt(5n, 'Paused'))).toBe('blocked')
  expect(outcome(attempt(5n, 'Unknown'))).toBe('failed')
  expect(blockedAmount([attempt(5n, 'Unknown')])).toBeUndefined()
})

test('a payment without a confirmed result says so and keeps its hash', async () => {
  const seen: Attempt[] = []
  const pay = () => Promise.reject(new UnconfirmedError('abc'))
  await expect(runDemo(pay, { destination: 'shop', attacker: 'thief' }, (a) => seen.push(a))).rejects.toThrow('abc')
  expect(seen).toHaveLength(2)
  expect(outcome(seen[1]!)).toBe('unconfirmed')
  expect(seen[1]!.unconfirmed).toBe('abc')
})

test('a payment that never left the browser is not left waiting', async () => {
  const seen: Attempt[] = []
  const pay = () => Promise.reject(new Error('no account'))
  await expect(runDemo(pay, { destination: 'shop', attacker: 'thief' }, (a) => seen.push(a))).rejects.toThrow()
  expect(outcome(seen[1]!)).toBe('unsent')
})
