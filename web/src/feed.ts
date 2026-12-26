import { readPayments, readVault, type Payment, type Vault } from './vault'

export interface Snapshot {
  vault?: Vault
  payments?: Payment[]
  /** Why the latest read failed. What was known before stays available. */
  error?: string
}

/** Reads the vault and its payment history and publishes what it knows after every read. */
export function vaultFeed(publish: (snapshot: Snapshot) => void, source = { readVault, readPayments }) {
  let known: Snapshot = {}
  let cursor: string | undefined
  let last = Promise.resolve()

  async function read() {
    const [vault, news] = await Promise.allSettled([source.readVault(), source.readPayments(cursor)])
    const failed = [vault, news].find((result) => result.status === 'rejected')
    known = { ...known, error: failed && messageOf(failed.reason) }
    if (vault.status === 'fulfilled') known.vault = vault.value
    if (news.status === 'fulfilled') {
      cursor = news.value.cursor
      known.payments = [...(known.payments ?? []), ...news.value.payments]
    }
    publish(known)
  }

  return {
    /** Starts after any read in progress, which may have missed the caller's own transaction. */
    refresh: () => (last = last.then(read)),
  }
}

export function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
