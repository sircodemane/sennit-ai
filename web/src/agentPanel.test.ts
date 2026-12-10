// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeAgentPanel, isAgentPanelOpen, openAgentPanel, watchAgentPanel } from './agentPanel.ts'
import { useAttention } from './attention.ts'
import { initialState, useSennit } from './store.ts'

vi.mock('./api.ts', async (orig) => ({ ...(await orig<typeof import('./api.ts')>()), get: vi.fn(), post: vi.fn(() => Promise.resolve()) }))

let stop: () => void = () => {}
let opener: HTMLButtonElement
let message: HTMLTextAreaElement

beforeEach(() => {
  useSennit.setState({ ...initialState, selectedSessionId: 's1' })
  document.body.innerHTML = '<button>Agent: review spec</button><textarea aria-label="Message"></textarea>'
  opener = document.querySelector('button')!
  message = document.querySelector('textarea')!
  stop = watchAgentPanel()
})
afterEach(() => {
  stop()
  closeAgentPanel()
  document.body.innerHTML = ''
})

const open = () => isAgentPanelOpen(useSennit.getState())

describe('the agent panel', () => {
  it('is open for the session it was opened in', () => {
    expect(open()).toBe(false)
    openAgentPanel('s1', opener)
    expect(useSennit.getState().agentPanel).toEqual({ sessionId: 's1' })
    expect(open()).toBe(true)
  })

  it('is not open for another session', () => {
    useSennit.setState({ agentPanel: { sessionId: 's2' } })
    expect(open()).toBe(false)
  })

  it('closes when another session is selected', () => {
    openAgentPanel('s1', opener)
    useSennit.setState({ selectedSessionId: 's2' })
    expect(useSennit.getState().agentPanel).toBeNull()
  })

  it('closes when Settings opens', () => {
    openAgentPanel('s1', opener)
    useSennit.setState({ view: 'settings' })
    expect(useSennit.getState().agentPanel).toBeNull()
  })

  it('closes when a feature screen opens', () => {
    openAgentPanel('s1', opener)
    useSennit.setState({ selectedFeatureId: 'f1' })
    expect(useSennit.getState().agentPanel).toBeNull()
  })

  it('stays open through unrelated changes', () => {
    openAgentPanel('s1', opener)
    useSennit.setState({ decisions: [] })
    expect(useSennit.getState().agentPanel).toEqual({ sessionId: 's1' })
  })

  it('is watched once App mounts useAttention', () => {
    stop()
    renderHook(() => useAttention())
    openAgentPanel('s1', opener)
    useSennit.setState({ selectedSessionId: 's2' })
    expect(useSennit.getState().agentPanel).toBeNull()
    cleanup()
  })

  it('stops watching once stopped', () => {
    stop()
    openAgentPanel('s1', opener)
    useSennit.setState({ selectedSessionId: 's2' })
    expect(useSennit.getState().agentPanel).toEqual({ sessionId: 's1' })
  })
})

describe('focus', () => {
  it('stays where it was when the panel opens', () => {
    message.focus()
    openAgentPanel('s1', opener)
    expect(document.activeElement).toBe(message)
  })

  it('returns to the opener when closed with restoreFocus', () => {
    message.focus()
    openAgentPanel('s1', opener)
    closeAgentPanel({ restoreFocus: true })
    expect(useSennit.getState().agentPanel).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('goes to the message box when the opener has left the page', () => {
    openAgentPanel('s1', opener)
    opener.remove()
    closeAgentPanel({ restoreFocus: true })
    expect(document.activeElement).toBe(message)
  })

  it('goes to the message box when nothing opened it', () => {
    openAgentPanel('s1', null)
    closeAgentPanel({ restoreFocus: true })
    expect(document.activeElement).toBe(message)
  })

  it('does not move without restoreFocus', () => {
    openAgentPanel('s1', opener)
    closeAgentPanel()
    expect(useSennit.getState().agentPanel).toBeNull()
    expect(document.activeElement).toBe(document.body)
  })

  it('forgets the opener once closed', () => {
    openAgentPanel('s1', opener)
    closeAgentPanel()
    useSennit.setState({ agentPanel: { sessionId: 's1' } })
    closeAgentPanel({ restoreFocus: true })
    expect(document.activeElement).toBe(message)
  })
})
