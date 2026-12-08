import { describe, expect, it } from 'vitest'
import { anchorAt } from './scrollPlace.ts'

const rows = [
  { key: 'a', start: 0, end: 50 },
  { key: 'b', start: 50, end: 120 },
  { key: 'c', start: 120, end: 200 },
]

describe('anchorAt', () => {
  it('names the first row still showing at the top, and how far into it the view starts', () => {
    expect(anchorAt(rows, 70)).toEqual({ key: 'b', offset: 20 })
  })

  it('a row ending exactly at the top is no longer showing', () => {
    expect(anchorAt(rows, 50)).toEqual({ key: 'b', offset: 0 })
  })

  it('at the very top, the first row', () => {
    expect(anchorAt(rows, 0)).toEqual({ key: 'a', offset: 0 })
  })

  it('nothing when no row is showing', () => {
    expect(anchorAt([], 10)).toBeUndefined()
    expect(anchorAt(rows, 500)).toBeUndefined()
  })
})
