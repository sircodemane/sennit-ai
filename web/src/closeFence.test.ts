import { describe, expect, it } from 'vitest'
import { closeOpenFence } from './closeFence.ts'

describe('closeOpenFence', () => {
  it('closes an open backtick fence', () => {
    expect(closeOpenFence('Here:\n```ts\nconst a = 1')).toBe('Here:\n```ts\nconst a = 1\n```')
  })

  it('closes an open tilde fence', () => {
    expect(closeOpenFence('Here:\n  ~~~\nls')).toBe('Here:\n  ~~~\nls\n~~~')
  })

  it('adds only the fence when the text ends in a newline', () => {
    expect(closeOpenFence('```\ncode\n')).toBe('```\ncode\n```')
  })

  it('leaves a closed fence alone', () => {
    const text = '```\ncode\n```\nafter'
    expect(closeOpenFence(text)).toBe(text)
  })

  it('leaves text without fences alone', () => {
    expect(closeOpenFence('just words, and `inline` code')).toBe('just words, and `inline` code')
  })
})
