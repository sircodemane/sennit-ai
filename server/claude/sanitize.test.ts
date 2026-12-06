import { describe, it, expect } from 'vitest'
import { sanitizeText, stripAnsi } from './sanitize.ts'

describe('sanitizeText', () => {
  it('strips ANSI colour codes and control characters', () => {
    expect(sanitizeText('\u001b[31mred\u001b[0m\u0007')).toBe('red')
  })
  it('keeps newlines and tabs', () => {
    expect(sanitizeText('a\n\tb')).toBe('a\n\tb')
  })
  it('strips OSC sequences', () => {
    expect(sanitizeText('x\u001b]0;title\u0007y')).toBe('xy')
  })
})

describe('stripAnsi', () => {
  it('keeps other control characters', () => {
    expect(stripAnsi('\u001b[1mhi\u001b[0m\r\n')).toBe('hi\r\n')
  })
})
