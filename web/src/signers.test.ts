import { Account, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk'
import { beforeEach, expect, test, vi } from 'vitest'

const key = Keypair.random()

/** What the extension answers to each request type. */
let answers: Record<string, (request: { transactionXdr: string }) => object>

/** Speaks the extension's message protocol, so the real client library runs. */
const page = Object.assign(new EventTarget(), {
  location: { origin: 'http://localhost' },
  postMessage(request: { type: string; messageId: number; transactionXdr: string }) {
    const reply = answers[request.type]?.(request)
    if (!reply) return
    const data = { source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', messagedId: request.messageId, ...reply }
    queueMicrotask(() => page.dispatchEvent(Object.assign(new Event('message'), { data, source: page })))
  },
})
vi.stubGlobal('window', page)
const { connectFreighter, keySigner } = await import('./signers')

function transaction() {
  return new TransactionBuilder(new Account(key.publicKey(), '0'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: '1' }))
    .setTimeout(60)
    .build()
}

beforeEach(() => {
  answers = {
    REQUEST_CONNECTION_STATUS: () => ({ isConnected: true }),
    REQUEST_ACCESS: () => ({ publicKey: key.publicKey() }),
    REQUEST_ALLOWED_STATUS: () => ({ isAllowed: true }),
    REQUEST_NETWORK_DETAILS: () => ({ networkDetails: { networkPassphrase: Networks.TESTNET } }),
    SUBMIT_TRANSACTION: ({ transactionXdr }) => {
      const tx = TransactionBuilder.fromXdr(transactionXdr, Networks.TESTNET)
      tx.sign(key)
      return { signedTransaction: tx.toXdr(), signerAddress: key.publicKey() }
    },
  }
})

test('a secret key signs as its own address', async () => {
  const signer = keySigner(` ${key.secret()}\n`)
  expect(signer.address).toBe(key.publicKey())
  expect((await signer.sign(transaction())).signatures).toHaveLength(1)
  expect(() => keySigner('not a key')).toThrow('That is not a Stellar secret key')
})

test('Freighter signs the transaction it was given', async () => {
  const wallet = await connectFreighter()
  expect(wallet.address).toBe(key.publicKey())
  const tx = transaction()
  const signed = await wallet.sign(tx)
  expect(signed.hash()).toEqual(tx.hash())
  expect(signed.signatures).toHaveLength(1)
})

test('explains what to do when Freighter cannot be used', async () => {
  answers.REQUEST_NETWORK_DETAILS = () => ({ networkDetails: { networkPassphrase: Networks.PUBLIC } })
  await expect(connectFreighter()).rejects.toThrow('Switch it to Testnet')
  answers.REQUEST_ACCESS = () => ({ publicKey: '', apiError: { code: -4, message: 'declined' } })
  await expect(connectFreighter()).rejects.toThrow('Approve the request')
  answers.REQUEST_CONNECTION_STATUS = () => ({ isConnected: false })
  await expect(connectFreighter()).rejects.toThrow('Install it')
})

test('a declined signature is reported as nothing changed', async () => {
  const wallet = await connectFreighter()
  answers.SUBMIT_TRANSACTION = () => ({ signedTransaction: '', signerAddress: '', apiError: { code: -4, message: 'no' } })
  await expect(wallet.sign(transaction())).rejects.toThrow('nothing changed')
})
