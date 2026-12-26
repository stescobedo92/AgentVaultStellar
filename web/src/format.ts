const STROOPS = 10_000_000n

/** Formats non-negative stroops as XLM: `25000000n` is `2.5`. */
export function formatXlm(stroops: bigint): string {
  const whole = (stroops / STROOPS).toLocaleString('en-US')
  const decimals = (stroops % STROOPS).toString().padStart(7, '0').replace(/0+$/, '')
  return decimals ? `${whole}.${decimals}` : whole
}

/** Parses a typed XLM amount, or returns null if it is not a positive one. */
export function parseXlm(input: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(input.trim())
  if (!match) return null
  const [, whole = '', decimals = ''] = match
  return BigInt(whole + decimals.padEnd(7, '0')) || null
}

export function shorten(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}
