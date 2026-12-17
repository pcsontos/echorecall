import { describe, expect, it } from 'vitest'
import { formatDuration } from '../../app/utils/formatDuration'

// A Recording's length as m:ss, as the Library table and Recently generated show it.
describe('formatDuration', () => {
  it('shows minutes and zero-padded seconds', () => {
    expect(formatDuration(42)).toBe('0:42')
    expect(formatDuration(61)).toBe('1:01')
    expect(formatDuration(600)).toBe('10:00')
  })

  it('rounds the whole length first, so 59.6 s reads 1:00, never 0:60', () => {
    expect(formatDuration(59.6)).toBe('1:00')
    expect(formatDuration(119.5)).toBe('2:00')
    expect(formatDuration(59.4)).toBe('0:59')
  })

  it('is empty when the length is unknown or zero', () => {
    expect(formatDuration(undefined)).toBe('')
    expect(formatDuration(0)).toBe('')
    expect(formatDuration(-3)).toBe('')
  })
})
