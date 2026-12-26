import { useCallback, useEffect, useRef, useState } from 'react'
import { readPayments, readVault, type Payment, type Vault } from './vault'

const REFRESH_MS = 5000

/** Keeps the vault and its payment history in sync with the network. */
export function useVault() {
  const [vault, setVault] = useState<Vault>()
  const [payments, setPayments] = useState<Payment[]>()
  const [error, setError] = useState<string>()
  const cursor = useRef<string>(undefined)
  const running = useRef<Promise<void>>(undefined)

  const refresh = useCallback(() => {
    running.current ??= (async () => {
      try {
        const [vault, news] = await Promise.all([readVault(), readPayments(cursor.current)])
        cursor.current = news.cursor
        setVault(vault)
        setPayments((known = []) => [...known, ...news.payments])
        setError(undefined)
      } catch (cause) {
        setError(messageOf(cause))
      } finally {
        running.current = undefined
      }
    })()
    return running.current
  }, [])

  useEffect(() => {
    void refresh()
    const timer = setInterval(refresh, REFRESH_MS)
    return () => clearInterval(timer)
  }, [refresh])

  return { vault, payments, error, refresh }
}

export function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
