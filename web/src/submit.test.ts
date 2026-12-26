import { Account, Address, Contract, Keypair, SorobanDataBuilder, rpc, xdr, type Transaction } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { config } from './config'
import { toHex } from './format'
import { arg, readPayments, submit, UnconfirmedError } from './vault'
import { keySigner } from './signers'

const agent = keySigner(Keypair.random().secret())
const server = rpc.Server.prototype
const refused = { error: 'refused', events: [], latestLedger: 500 } as unknown as rpc.Api.SimulateTransactionResponse

/** A successful read that touches one ledger entry, named after its contract. */
function readOf(contract: string, instructions: number) {
  const transactionData = new SorobanDataBuilder()
    .setReadOnly([new Contract(contract).getFootprint()])
    .setResources(instructions, 0, 0)
    .setResourceFee(instructions)
  return { transactionData, latestLedger: 500, result: { retval: xdr.ScVal.scvVoid() } }
}

const pay = () =>
  submit(agent, 'pay', [arg.address(config.destination), arg.amount(1n), arg.text('x')], { evenIfRejected: true })

let sent: Transaction | undefined

beforeEach(() => {
  vi.useFakeTimers()
  sent = undefined
  vi.spyOn(server, 'getAccount').mockImplementation(async () => new Account(agent.address, '1'))
  vi.spyOn(server, 'simulateTransaction').mockImplementation(async (tx) => {
    const calling = (name: string) => tx.toEnvelope().toXdr('hex').includes(toHex(new TextEncoder().encode(name)))
    if (calling('get_state')) return readOf(config.contractId, 10) as unknown as rpc.Api.SimulateTransactionResponse
    if (calling('balance')) return readOf(config.tokenId, 5) as unknown as rpc.Api.SimulateTransactionResponse
    return refused
  })
  vi.spyOn(server, 'sendTransaction').mockImplementation(async (tx) => {
    sent = tx as Transaction
    return { status: 'PENDING', hash: toHex(tx.hash()) } as rpc.Api.SendTransactionResponse
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const result = (status: string) =>
  ({ status, ledger: 101, diagnosticEventsXdr: [] }) as unknown as rpc.Api.GetTransactionResponse

test('a rejected payment may read everything the contract checks, down to the token balance', async () => {
  vi.spyOn(server, 'getTransaction').mockResolvedValue(result('FAILED'))
  await pay()
  const data = sent!.toEnvelope().value.tx.ext.value as xdr.SorobanTransactionData
  const contracts = data.resources.footprint.readOnly.map((key) =>
    Address.fromScAddress((key.value as xdr.LedgerKeyContractData).contract).toString(),
  )
  expect(contracts.sort()).toEqual([config.contractId, config.tokenId].sort())
  expect(data.resources.instructions).toBe(45)
})

test('keeps asking for the result when the connection drops', async () => {
  vi.spyOn(server, 'getTransaction')
    .mockRejectedValueOnce(new Error('network down'))
    .mockResolvedValueOnce(result('NOT_FOUND'))
    .mockResolvedValue(result('SUCCESS'))
  const receipt = pay()
  await vi.runAllTimersAsync()
  expect(await receipt).toEqual({ hash: toHex(sent!.hash()), rejection: null })
})

test.each([
  ['no answer ever comes', () => vi.spyOn(server, 'getTransaction').mockRejectedValue(new Error('network down'))],
  ['sending breaks off', () => vi.spyOn(server, 'sendTransaction').mockRejectedValue(new Error('network down'))],
])('an unconfirmed transaction can still be looked up when %s', async (_, breakNetwork) => {
  breakNetwork()
  const failure = pay().catch((cause: unknown) => cause)
  await vi.runAllTimersAsync()
  const cause = await failure
  expect(cause).toBeInstanceOf(UnconfirmedError)
  expect((cause as UnconfirmedError).hash).toMatch(/^[0-9a-f]{64}$/)
})

test('starts the history over when the RPC no longer knows the cursor', async () => {
  const cursorAt = (ledger: number) => `${BigInt(ledger) << 32n}-0000000001`
  vi.spyOn(server, 'getHealth').mockResolvedValue({ oldestLedger: 5000 } as rpc.Api.GetHealthResponse)
  const getEvents = vi.spyOn(server, 'getEvents').mockImplementation(async (request) => {
    if (request.cursor) throw new Error('startLedger must be within the ledger range')
    return { events: [], cursor: cursorAt(9000), latestLedger: 9000 } as unknown as rpc.Api.GetEventsResponse
  })
  expect(await readPayments(cursorAt(100))).toEqual({ payments: [], cursor: cursorAt(9000) })
  expect(getEvents).toHaveBeenCalledTimes(2)
  await expect(readPayments(cursorAt(6000))).rejects.toThrow('ledger range')
})
