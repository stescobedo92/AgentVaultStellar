import { StrKey, type xdr } from '@stellar/stellar-sdk'
import { useState, type FormEvent, type ReactNode } from 'react'
import { accountUrl, txUrl } from './config'
import { explain } from './explain'
import { formatXlm, parseXlm, shorten } from './format'
import { connectFreighter } from './signers'
import { messageOf } from './useVault'
import { arg, RejectedError, submit, type Signer, type VaultState } from './vault'

interface Props {
  state: VaultState
  refresh: () => Promise<void>
}

export function OwnerPanel({ state, refresh }: Props) {
  const [wallet, setWallet] = useState<Signer>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ bad: boolean; text: ReactNode }>()

  const isOwner = wallet?.address === state.owner
  const locked = !isOwner || busy
  const destinations = Object.keys(state.allowlist)

  async function connect() {
    setNotice(undefined)
    try {
      setWallet(await connectFreighter())
    } catch (cause) {
      setNotice({ bad: true, text: messageOf(cause) })
    }
  }

  async function act(done: string, method: string, ...args: xdr.ScVal[]): Promise<boolean> {
    if (!wallet) return false
    setBusy(true)
    setNotice({ bad: false, text: 'Approve the transaction in Freighter…' })
    try {
      const { hash, rejection } = await submit(wallet, method, args)
      if (rejection) throw new RejectedError(rejection)
      await refresh()
      setNotice({
        bad: false,
        text: (
          <>
            {done} <a href={txUrl(hash)}>View transaction</a>
          </>
        ),
      })
      return true
    } catch (cause) {
      const text = cause instanceof RejectedError ? `Not saved: ${explain(cause.rejection, state)}.` : messageOf(cause)
      setNotice({ bad: true, text })
      return false
    } finally {
      setBusy(false)
    }
  }

  function saveRules(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const cap = parseXlm(String(form.get('cap')))
    const budget = parseXlm(String(form.get('budget')))
    if (!cap || !budget) {
      setNotice({ bad: true, text: 'Enter both limits as XLM amounts above zero, with up to 7 decimals.' })
      return
    }
    void act('Rules saved.', 'set_rules', arg.amount(cap), arg.amount(budget))
  }

  async function allow(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const address = String(new FormData(form).get('address')).trim()
    if (!StrKey.isValidEd25519PublicKey(address) && !StrKey.isValidContract(address)) {
      setNotice({ bad: true, text: 'Enter a Stellar address. It starts with G, or with C for a contract.' })
      return
    }
    if (await act('Destination allowed.', 'add_to_allowlist', arg.address(address))) form.reset()
  }

  return (
    <section>
      <h2>Owner controls</h2>
      {!wallet && (
        <>
          <p>Only the owner’s signature can change these. The agent’s key cannot.</p>
          <button onClick={connect}>Connect Freighter</button>
          <p className="hint">
            Deployed this vault yourself? Import OWNER_SECRET from your .env into Freighter and pick Testnet.
          </p>
        </>
      )}
      {wallet && !isOwner && (
        <p className="notice bad">
          Freighter is using {shorten(wallet.address)}, but the owner is {shorten(state.owner)}. Switch accounts in
          Freighter and <button onClick={connect}>connect again</button>
        </p>
      )}
      {isOwner && <p>Connected as the owner, {shorten(state.owner)}.</p>}
      {notice && (
        <p className={notice.bad ? 'notice bad' : 'notice'} role={notice.bad ? 'alert' : 'status'}>
          {notice.text}
        </p>
      )}

      <h3>Allowed destinations</h3>
      {destinations.length === 0 && <p className="muted">None yet, so the agent cannot pay anyone.</p>}
      <ul className="allowlist">
        {destinations.map((address) => (
          <li key={address}>
            <a href={accountUrl(address)} title={address}>
              {shorten(address)}
            </a>
            {isOwner && (
              <button
                disabled={locked}
                onClick={() => act('Destination removed.', 'remove_from_allowlist', arg.address(address))}
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>

      {isOwner && (
        <>
          <form className="inline" onSubmit={allow}>
            <label className="field">
              New destination
              <input name="address" autoComplete="off" spellCheck={false} placeholder="G…" />
            </label>
            <button disabled={locked}>Allow</button>
          </form>

          <h3>Rules</h3>
          <form key={`${state.max_per_payment}/${state.daily_budget}`} onSubmit={saveRules}>
            <label className="field">
              Largest payment, in XLM
              <input name="cap" inputMode="decimal" defaultValue={editable(state.max_per_payment)} />
            </label>
            <label className="field">
              Daily budget, in XLM
              <input name="budget" inputMode="decimal" defaultValue={editable(state.daily_budget)} />
            </label>
            <button disabled={locked}>Save rules</button>
          </form>

          <h3>Kill switch</h3>
          {state.paused ? (
            <button disabled={locked} onClick={() => act('Payments resumed.', 'unpause')}>
              Resume payments
            </button>
          ) : (
            <button className="danger" disabled={locked} onClick={() => act('Payments paused.', 'pause')}>
              Pause payments
            </button>
          )}
        </>
      )}
    </section>
  )
}

/** An amount as the person would type it, without thousands separators. */
function editable(stroops: bigint): string {
  return formatXlm(stroops).replaceAll(',', '')
}
