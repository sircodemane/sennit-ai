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

  it('closes an outer four-backtick block around a closed inner block with its own fence', () => {
    expect(closeOpenFence('````md\n```ts\nconst a = 1\n```\nmore')).toBe('````md\n```ts\nconst a = 1\n```\nmore\n````')
  })

  it('does not close a backtick block on a tilde line', () => {
    expect(closeOpenFence('```\n~~~\nls')).toBe('```\n~~~\nls\n```')
  })

  it('does not close a block on a shorter fence or one with text after it', () => {
    expect(closeOpenFence('````\n```\n```` no\nx')).toBe('````\n```\n```` no\nx\n````')
  })

  it('leaves a closed outer block alone', () => {
    const text = '````md\n```ts\nconst a = 1\n```\n````\nafter'
    expect(closeOpenFence(text)).toBe(text)
  })

  it('does not take a backtick line with a backtick in its info string as an opener', () => {
    const text = '``` a`b\ntext'
    expect(closeOpenFence(text)).toBe(text)
  })

  it('leaves text without fences alone', () => {
    expect(closeOpenFence('just words, and `inline` code')).toBe('just words, and `inline` code')
  })
})
