import { expect, test } from 'vitest'
import { explain } from './explain'

test('explains each rule without quoting limits that may change later', () => {
  expect(explain('ExceedsPerPayment')).toBe('over the limit per payment')
  expect(explain('ExceedsDailyBudget')).toBe('over the daily budget')
  expect(explain('InvalidRules')).toContain('InvalidRules')
})
