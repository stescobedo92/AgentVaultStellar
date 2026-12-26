import { rpc, xdr } from '@stellar/stellar-sdk'
import { expect, test } from 'vitest'
import contractErrors from '../../contracts/agent_vault_stellar/src/error.rs?raw'
import { parsePayment, paymentsToday, rejectionFrom, type Payment } from './vault'

const event = (...topics: unknown[]) => ({ topics }) as rpc.DiagnosticEventInfo

test('names every error the contract defines', () => {
  const variants = [...contractErrors.matchAll(/^\s+(\w+) = (\d+),$/gm)]
  expect(variants).toHaveLength(10)
  for (const [, name, code] of variants) {
    expect(rejectionFrom([event('error', { type: 'contract', code: Number(code) })])).toBe(name)
  }
})

test('takes the first error, which is the one the contract raised', () => {
  const events = [
    event('fn_call'),
    event('error', { type: 'contract', code: 6 }),
    event('error', { type: 'system', errorType: 'sceContext', code: 6 }),
  ]
  expect(rejectionFrom(events)).toBe('NotAllowlisted')
})

test('recognizes a missing authorization and never hides an unknown failure', () => {
  expect(rejectionFrom([event('error', { type: 'system', errorType: 'sceAuth', code: 6 })])).toBe('Unauthorized')
  expect(rejectionFrom([event('error', { type: 'contract', code: 99 })])).toBe('Unknown')
  expect(rejectionFrom([])).toBe('Unknown')
})

test('parses a payment event recorded on testnet', () => {
  const recorded = {
    id: '0027739450008174592-0000000001',
    txHash: 'b288f67ee2450bcadd86eeb8cda0367638cd5bf76623ac5b707dd26911435449',
    ledgerClosedAt: '2026-12-26T20:23:50Z',
    topic: [
      'AAAADwAAAAdwYXltZW50AA==',
      'AAAAEgAAAAAAAAAAjUGNZ92h5f4vj1lfItU5j5Daw5lYVwOMioCBOv0slaQ=',
    ].map((topic) => xdr.ScVal.fromXdr(topic, 'base64')),
    value: xdr.ScVal.fromXdr(
      'AAAAEQAAAAEAAAADAAAADwAAAAZhbW91bnQAAAAAAAoAAAAAAAAAAAAAAAAC+vCAAAAADwAAAARtZW1vAAAADgAAAAthcGkgY3JlZGl0cwAAAAAPAAAAC3NwZW50X3RvZGF5AAAAAAoAAAAAAAAAAAAAAAAdzWUA',
      'base64',
    ),
  } as unknown as rpc.Api.EventResponse
  expect(parsePayment(recorded)).toEqual({
    id: '0027739450008174592-0000000001',
    hash: 'b288f67ee2450bcadd86eeb8cda0367638cd5bf76623ac5b707dd26911435449',
    at: new Date('2026-12-26T20:23:50Z'),
    to: 'GCGUDDLH3WQ6L7RPR5MV6IWVHGHZBWWDTFMFOA4MRKAICOX5FSK2IDWD',
    amount: 50_000_000n,
    memo: 'api credits',
  })
})

const payment = (at: string, amount: bigint) => ({ at: new Date(at), amount }) as Payment

test('splits what was spent today into its payments', () => {
  const day = Date.parse('2026-12-26') / 86_400_000
  const payments = [
    payment('2026-12-25T23:59:59Z', 9n),
    payment('2026-12-26T00:00:00Z', 5n),
    payment('2026-12-26T20:00:00Z', 7n),
  ]
  expect(paymentsToday(payments, day, 12n)).toEqual([5n, 7n])
})

test('trusts the contract total when the events do not add up to it yet', () => {
  const known = [payment('2026-12-26T00:00:00Z', 5n)]
  const day = Date.parse('2026-12-26') / 86_400_000
  expect(paymentsToday(known, day, 12n)).toEqual([5n, 7n])
  expect(paymentsToday(known, day, 3n)).toEqual([3n])
  expect(paymentsToday(known, day, 0n)).toEqual([])
})
