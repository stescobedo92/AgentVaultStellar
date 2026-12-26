import { useState } from 'react'
import { accountUrl, txUrl } from './config'
import { formatXlm, shorten } from './format'
import type { Payment } from './vault'

const SHORT = 10
const time = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })

export function History({ payments }: { payments: Payment[] | undefined }) {
  const [showAll, setShowAll] = useState(false)
  if (!payments) return null
  const newestFirst = payments.toReversed()
  const visible = showAll ? newestFirst : newestFirst.slice(0, SHORT)

  return (
    <section>
      <h2>Payment history</h2>
      <p>
        Read from the contract’s events, which the public testnet RPC keeps for 7 days. Blocked payments never appear
        here, because nothing happened.
      </p>
      {payments.length === 0 ? (
        <p className="hint">No payments in the last 7 days. Run the demo to make some.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Time (UTC)</th>
                <th scope="col">Paid to</th>
                <th scope="col">Memo</th>
                <th scope="col" className="number">
                  XLM
                </th>
                <th scope="col">Proof</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((payment) => (
                <tr key={payment.id}>
                  <td>{time.format(payment.at)}</td>
                  <td>
                    <a href={accountUrl(payment.to)}>{shorten(payment.to)}</a>
                  </td>
                  <td>{payment.memo}</td>
                  <td className="number">{formatXlm(payment.amount)}</td>
                  <td>
                    <a href={txUrl(payment.hash)}>View transaction</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {payments.length > SHORT && (
        <button onClick={() => setShowAll(!showAll)}>
          {showAll ? 'Show fewer' : `Show all ${payments.length} payments`}
        </button>
      )}
    </section>
  )
}
