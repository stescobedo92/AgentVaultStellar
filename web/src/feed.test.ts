import { expect, test } from 'vitest'
import { vaultFeed, type Snapshot } from './feed'
import type { Payment, Vault } from './vault'

const vault = (balance: bigint) => ({ balance }) as Vault
const payment = (id: string) => ({ id }) as Payment

function setup() {
  const seen: Snapshot[] = []
  const source = {
    readVault: async () => vault(1n),
    readPayments: async (cursor?: string) => ({ payments: [payment(cursor ?? 'start')], cursor: `${cursor ?? ''}+` }),
  }
  const feed = vaultFeed((snapshot) => seen.push(snapshot), source)
  return { feed, source, latest: () => seen.at(-1) }
}

test('continues the history from where the last read ended', async () => {
  const { feed, latest } = setup()
  await feed.refresh()
  await feed.refresh()
  expect(latest()).toEqual({ vault: vault(1n), payments: [payment('start'), payment('+')], error: undefined })
})

test('a history that cannot be read does not freeze the vault, and recovers', async () => {
  const { feed, source, latest } = setup()
  const { readPayments } = source
  source.readPayments = () => Promise.reject(new Error('too many requests'))
  await feed.refresh()
  expect(latest()).toEqual({ vault: vault(1n), payments: undefined, error: 'too many requests' })
  source.readPayments = readPayments
  await feed.refresh()
  expect(latest()).toEqual({ vault: vault(1n), payments: [payment('start')], error: undefined })
})

test('keeps the last known vault while the network is down', async () => {
  const { feed, source, latest } = setup()
  await feed.refresh()
  source.readVault = () => Promise.reject(new Error('offline'))
  await feed.refresh()
  expect(latest()).toMatchObject({ vault: vault(1n), error: 'offline' })
})

test('a refresh never settles for a read that started before it', async () => {
  const { feed, source, latest } = setup()
  let finishOldRead = (_: Vault) => {}
  source.readVault = () => new Promise((resolve) => (finishOldRead = resolve))
  const old = feed.refresh()
  await Promise.resolve()
  source.readVault = async () => vault(2n)
  const fresh = feed.refresh()
  finishOldRead(vault(1n))
  await Promise.all([old, fresh])
  expect(latest()?.vault).toEqual(vault(2n))
})
