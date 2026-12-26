import { expect, test } from 'vitest'
import { formatXlm, parseXlm, shorten, toHex } from './format'

test('formats stroops as XLM without trailing zeros', () => {
  expect(formatXlm(0n)).toBe('0')
  expect(formatXlm(50_000_000n)).toBe('5')
  expect(formatXlm(25_000_000n)).toBe('2.5')
  expect(formatXlm(1n)).toBe('0.0000001')
  expect(formatXlm(10_000_000_000n)).toBe('1,000')
})

test('parses what a person types into stroops', () => {
  expect(parseXlm('5')).toBe(50_000_000n)
  expect(parseXlm(' 2.5 ')).toBe(25_000_000n)
  expect(parseXlm('0.0000001')).toBe(1n)
})

test('refuses amounts the contract would refuse or that would be rounded', () => {
  for (const input of ['', '0', '-1', 'abc', '1e3', '1.', '0.00000001', '1,000']) {
    expect(parseXlm(input), input).toBeNull()
  }
})

test('shortens addresses but keeps both ends', () => {
  expect(shorten('GCGUDDLH3WQ6L7RPR5MV6IWVHGHZBWWDTFMFOA4MRKAICOX5FSK2IDWD')).toBe('GCGU…IDWD')
})

test('writes bytes as hex with leading zeros', () => {
  expect(toHex(new Uint8Array([0, 10, 255]))).toBe('000aff')
})
