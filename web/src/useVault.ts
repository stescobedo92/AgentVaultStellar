import { useEffect, useState } from 'react'
import { vaultFeed, type Snapshot } from './feed'

const REFRESH_MS = 5000

/** Keeps the vault and its payment history in sync with the network. */
export function useVault() {
  const [snapshot, setSnapshot] = useState<Snapshot>({})
  const [feed] = useState(() => vaultFeed(setSnapshot))

  useEffect(() => {
    let timer: number | undefined
    let stopped = false
    async function poll() {
      await feed.refresh()
      if (!stopped) timer = window.setTimeout(poll, REFRESH_MS)
    }
    void poll()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [feed])

  return { ...snapshot, refresh: feed.refresh }
}
