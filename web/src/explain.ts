import type { Rejection } from './vault'

/** Says in plain words why the contract refused a call. */
export function explain(rejection: Rejection): string {
  switch (rejection) {
    case 'Paused':
      return 'the vault is paused'
    case 'ExceedsPerPayment':
      return 'over the limit per payment'
    case 'NotAllowlisted':
      return 'the owner never allowed this destination'
    case 'ExceedsDailyBudget':
      return 'over the daily budget'
    case 'InsufficientBalance':
      return 'the vault does not hold that much'
    case 'Unauthorized':
      return 'this account is not allowed to do that'
    default:
      return `the contract answered ${rejection}`
  }
}
