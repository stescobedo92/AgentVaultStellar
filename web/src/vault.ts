import {
  Account,
  Address,
  Contract,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk'
import { config } from './config'
import { toHex } from './format'

/** The contract's `Error` enum, in order. A test keeps both in sync. */
const CONTRACT_ERRORS = [
  'AlreadyInitialized',
  'NotInitialized',
  'Paused',
  'InvalidAmount',
  'ExceedsPerPayment',
  'NotAllowlisted',
  'ExceedsDailyBudget',
  'InvalidRules',
  'InvalidAgent',
  'InsufficientBalance',
] as const

export type Rejection = (typeof CONTRACT_ERRORS)[number] | 'Unauthorized' | 'Unknown'

export interface VaultState {
  owner: string
  agent: string
  max_per_payment: bigint
  daily_budget: bigint
  spent_today: bigint
  last_reset_day: bigint
  allowlist: Record<string, boolean>
  paused: boolean
}

export interface Vault {
  state: VaultState
  balance: bigint
}

export interface Payment {
  id: string
  hash: string
  at: Date
  to: string
  amount: bigint
  memo: string
}

export interface Receipt {
  hash: string
  /** Null if the contract accepted the call. */
  rejection: Rejection | null
}

export interface Signer {
  address: string
  sign(tx: Transaction): Promise<Transaction>
}

/** The contract refused a call before it was sent to the network. */
export class RejectedError extends Error {
  readonly rejection: Rejection

  constructor(rejection: Rejection) {
    super(`The contract refused: ${rejection}`)
    this.rejection = rejection
  }
}

/** A signed transaction whose result never arrived. It may still have gone through. */
export class UnconfirmedError extends Error {
  readonly hash: string

  constructor(hash: string) {
    super(`The network did not confirm transaction ${hash}. Look it up before you try again.`)
    this.hash = hash
  }
}

/** Bid, in stroops, to get into the next ledger. Usually far less is charged. */
const INCLUSION_FEE = '10000'
const VALID_FOR_SECONDS = 60
/** The RPC looks through at most this many ledgers per events request. */
const EVENTS_PAGE = 200
/** Reads need a source account but never check that it exists. */
const NOBODY = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'

const server = new rpc.Server(config.rpcUrl)

/** Newest ledger we wrote to. Nodes behind it would return old state. */
let lastWrite = 0

export const arg = {
  address: (value: string) => nativeToScVal(value, { type: 'address' }),
  amount: (value: bigint) => nativeToScVal(value, { type: 'i128' }),
  text: (value: string) => nativeToScVal(value, { type: 'string' }),
}

export async function readVault(): Promise<Vault> {
  const [state, balance] = await Promise.all([
    read(config.contractId, 'get_state'),
    read(config.tokenId, 'balance', arg.address(config.contractId)),
  ])
  return { state: state as VaultState, balance: balance as bigint }
}

/**
 * Reads the payment events after `cursor`, or everything the RPC still has.
 * One request only covers 10,000 ledgers, so this follows the cursor until it
 * reaches the newest one.
 */
export async function readPayments(cursor?: string): Promise<{ payments: Payment[]; cursor: string }> {
  const filters: rpc.Api.EventFilter[] = [
    {
      type: 'contract',
      contractIds: [config.contractId],
      topics: [[xdr.ScVal.scvSymbol('payment').toXdr('base64'), '*']],
    },
  ]
  let page = cursor ? await eventsAfter(filters, cursor) : undefined
  if (!page) {
    const { oldestLedger } = await server.getHealth()
    // The oldest ledger moves while we ask, so stay a little ahead of it.
    const startLedger = Math.max(config.deployLedger, oldestLedger + 20)
    page = await server.getEvents({ filters, startLedger, limit: EVENTS_PAGE })
  }
  const payments = page.events.map(parsePayment)
  while (ledgerOf(page.cursor) < page.latestLedger) {
    page = await server.getEvents({ filters, cursor: page.cursor, limit: EVENTS_PAGE })
    payments.push(...page.events.map(parsePayment))
  }
  return { payments, cursor: page.cursor }
}

/** Undefined if the cursor is older than what the RPC keeps, as in a tab that slept for a week. */
async function eventsAfter(filters: rpc.Api.EventFilter[], cursor: string) {
  try {
    return await server.getEvents({ filters, cursor, limit: EVENTS_PAGE })
  } catch (cause) {
    const { oldestLedger } = await server.getHealth()
    if (ledgerOf(cursor) < oldestLedger) return undefined
    throw cause
  }
}

/** Event cursors start with a 64-bit ID whose upper half is the ledger. */
function ledgerOf(cursor: string): number {
  return Number(BigInt(cursor.split('-')[0] ?? 0) >> 32n)
}

export function parsePayment(event: rpc.Api.EventResponse): Payment {
  const { amount, memo } = scValToNative(event.value)
  return {
    id: event.id,
    hash: event.txHash,
    at: new Date(event.ledgerClosedAt),
    to: scValToNative(event.topic[1]!),
    amount,
    memo,
  }
}

/**
 * The payments behind `spentToday`, oldest first. Events can arrive a moment
 * after the state, so the contract's total wins and fills any gap.
 */
export function paymentsToday(payments: Payment[], day: number, spentToday: bigint): bigint[] {
  const today = payments
    .filter((payment) => Math.floor(payment.at.getTime() / 86_400_000) === day)
    .map((payment) => payment.amount)
  const missing = spentToday - today.reduce((sum, amount) => sum + amount, 0n)
  if (missing >= 0n) return missing ? [...today, missing] : today
  return spentToday ? [spentToday] : []
}

/**
 * Signs and submits a vault call and waits for its result.
 *
 * If the simulation fails this throws, before asking for a signature. With
 * `evenIfRejected` it submits anyway, so that the rejection becomes a real
 * transaction that anyone can look up.
 */
export async function submit(
  signer: Signer,
  method: string,
  args: xdr.ScVal[],
  { evenIfRejected = false } = {},
): Promise<Receipt> {
  const account = await server.getAccount(signer.address)
  const tx = transaction(account, authorizedCall(method, args))
  const simulation = await simulate(tx)

  let prepared: Transaction
  if (!rpc.Api.isSimulationError(simulation)) {
    prepared = rpc.assembleTransaction(tx, simulation).build()
  } else if (evenIfRejected) {
    prepared = TransactionBuilder.cloneFrom(tx, {
      fee: INCLUSION_FEE,
      networkPassphrase: config.networkPassphrase,
      sorobanData: await rejectionResources(),
    }).build()
  } else {
    throw new RejectedError(rejectionFrom(rpc.inspectDiagnosticEvents(simulation)))
  }

  const signed = await signer.sign(prepared)
  const hash = toHex(signed.hash())
  const sent = await server.sendTransaction(signed).catch(() => {
    throw new UnconfirmedError(hash)
  })
  if (sent.status !== 'PENDING' && sent.status !== 'DUPLICATE') {
    throw new Error(`The network did not take the transaction (${sent.status}). Try again.`)
  }
  const result = await resultOf(hash)
  lastWrite = Math.max(lastWrite, result.ledger)
  const failed = result.status === rpc.Api.GetTransactionStatus.FAILED
  return { hash, rejection: failed ? rejectionFrom(rpc.inspectDiagnosticEvents(result)) : null }
}

/** Asks until the transaction is in a ledger, through any connection problems. */
async function resultOf(hash: string) {
  for (let second = 0; second < VALID_FOR_SECONDS + 10; second++) {
    const result = await server.getTransaction(hash).catch(() => undefined)
    if (result && result.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) return result
    await sleep(1000)
  }
  throw new UnconfirmedError(hash)
}

/** The first error the host reported while executing the transaction. */
export function rejectionFrom(events: rpc.DiagnosticEventInfo[]): Rejection {
  const error = events
    .flatMap((event) => event.topics)
    .find((topic) => topic?.type === 'contract' || topic?.type === 'system')
  if (error?.type === 'contract') return CONTRACT_ERRORS[error.code - 1] ?? 'Unknown'
  return error?.errorType === 'sceAuth' ? 'Unauthorized' : 'Unknown'
}

/**
 * Resources for a call that is going to be rejected. Before refusing, the
 * contract reads at most its own state and its token balance, so the footprints
 * of those two reads cover it. The rest is padded because a rejection also
 * checks a signature and builds an error.
 */
async function rejectionResources() {
  const reads = await Promise.all([
    simulateRead(config.contractId, 'get_state'),
    simulateRead(config.tokenId, 'balance', arg.address(config.contractId)),
  ])
  const [state, balance] = reads.map((read) => read.transactionData.build()) as [xdr.SorobanTransactionData, xdr.SorobanTransactionData]
  return new SorobanDataBuilder(state)
    .appendFootprint(balance.resources.footprint.readOnly, [])
    .setResources(
      (state.resources.instructions + balance.resources.instructions) * 3,
      state.resources.diskReadBytes + balance.resources.diskReadBytes,
      0,
    )
    .setResourceFee((state.resourceFee + balance.resourceFee) * 3n)
    .build()
}

/** A vault call authorized by the account that signs the transaction. */
function authorizedCall(method: string, args: xdr.ScVal[]) {
  const invocation = new xdr.InvokeContractArgs({
    contractAddress: new Address(config.contractId).toScAddress(),
    functionName: method,
    args,
  })
  return Operation.invokeContractFunction({
    contract: config.contractId,
    function: method,
    args,
    auth: [
      new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
        rootInvocation: new xdr.SorobanAuthorizedInvocation({
          function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(invocation),
          subInvocations: [],
        }),
      }),
    ],
  })
}

function transaction(source: Account, operation: ReturnType<Contract['call']>): Transaction {
  return new TransactionBuilder(source, {
    fee: INCLUSION_FEE,
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(operation)
    .setTimeout(VALID_FOR_SECONDS)
    .build()
}

async function read(contractId: string, method: string, ...args: xdr.ScVal[]): Promise<unknown> {
  const simulation = await simulateRead(contractId, method, ...args)
  return scValToNative(simulation.result!.retval)
}

async function simulateRead(contractId: string, method: string, ...args: xdr.ScVal[]) {
  const call = new Contract(contractId).call(method, ...args)
  const simulation = await simulate(transaction(new Account(NOBODY, '0'), call))
  if (rpc.Api.isSimulationError(simulation)) throw new Error(simulation.error)
  return simulation
}

/** Simulates against a node that has already seen our last write. */
async function simulate(tx: Transaction): Promise<rpc.Api.SimulateTransactionResponse> {
  for (;;) {
    const simulation = await server.simulateTransaction(tx)
    if (simulation.latestLedger >= lastWrite) return simulation
    await sleep(1000)
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
