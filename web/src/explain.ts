import { formatXlm } from './format'
import type { Rejection, VaultState } from './vault'

/** Says in plain words why the contract refused a call. */
export function explain(rejection: Rejection, state: VaultState): string {
  switch (rejection) {
    case 'Paused':
      return 'the vault is paused'
    case 'ExceedsPerPayment':
      return `over the ${formatXlm(state.max_per_payment)} XLM limit per payment`
    case 'NotAllowlisted':
      return 'the owner never allowed this destination'
    case 'ExceedsDailyBudget':
      return `over the ${formatXlm(state.daily_budget)} XLM daily budget`
    case 'InsufficientBalance':
      return 'the vault does not hold that much'
    case 'Unauthorized':
      return 'this account is not allowed to do that'
    default:
      return `the contract answered ${rejection}`
  }
}
