import { describe, expect, it, vi } from 'vitest'
import { OpenPlugins } from './pages.ts'
import type { OpenPlugin } from './pages.ts'

const open = (pluginId: string, besideSessionId: string | null = null): OpenPlugin => ({ pluginId, projectId: 'proj', besideSessionId })

describe('OpenPlugins', () => {
  it('reports a plugin closed only when no page has it any more', () => {
    const onLastClosed = vi.fn()
    const pages = new OpenPlugins({ onLastClosed })
    pages.set('p1', open('A'))
    pages.set('p2', open('A'))
    pages.set('p1', open('B'))
    expect(onLastClosed).not.toHaveBeenCalled()
    pages.set('p2', null)
    expect(onLastClosed).toHaveBeenCalledTimes(1)
    expect(onLastClosed).toHaveBeenCalledWith('A')
  })

  it('drops a page and reports its plugin', () => {
    const onLastClosed = vi.fn()
    const pages = new OpenPlugins({ onLastClosed })
    pages.set('p1', open('B'))
    pages.dropPage('p1')
    expect(onLastClosed).toHaveBeenCalledWith('B')
    expect(pages.openIn('p1')).toBeUndefined()
    pages.dropPage('p1')
    expect(onLastClosed).toHaveBeenCalledTimes(1)
  })

  it('does nothing when a page announces the same plugin again', () => {
    const onLastClosed = vi.fn()
    const pages = new OpenPlugins({ onLastClosed })
    pages.set('p1', open('A'))
    pages.set('p1', open('A', 's1'))
    expect(onLastClosed).not.toHaveBeenCalled()
    expect(pages.openIn('p1')).toEqual(open('A', 's1'))
  })

  it('lists the pages with a plugin, optionally beside one session', () => {
    const pages = new OpenPlugins({ onLastClosed: () => {} })
    pages.set('p1', open('A', 's1'))
    pages.set('p2', open('A', 's2'))
    pages.set('p3', open('B', 's1'))
    expect(pages.pagesWith('A').sort()).toEqual(['p1', 'p2'])
    expect(pages.pagesWith('A', 's1')).toEqual(['p1'])
    expect(pages.pagesWith('C')).toEqual([])
  })
})
