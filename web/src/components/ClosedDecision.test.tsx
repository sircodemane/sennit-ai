// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import type { DecisionItem } from '../timeline.ts'
import { ClosedDecision } from './ClosedDecision.tsx'

afterEach(cleanup)

const item = (over: Partial<DecisionItem>): DecisionItem => ({
  kind: 'decision', decisionId: 'd1', decisionKind: 'permission', toolName: 'Bash', input: {}, ...over,
})

describe('ClosedDecision', () => {
  it('says a call was allowed, with its command', () => {
    render(
      <ClosedDecision
        item={item({ input: { command: 'git push -u origin fix/stop-status' }, closed: { how: 'answered', outcome: { kind: 'allow' } } })}
      />,
    )
    expect(screen.getByText('✓ Allowed')).toBeTruthy()
    expect(screen.getByText('git push -u origin fix/stop-status')).toBeTruthy()
  })

  it('says a call was denied with a note, and shows the note when opened', async () => {
    render(
      <ClosedDecision
        item={item({
          input: { command: 'rm -rf dist' },
          closed: { how: 'answered', outcome: { kind: 'deny', message: 'Use npm run clean instead' } },
        })}
      />,
    )
    expect(screen.getByText('✕ Denied')).toBeTruthy()
    expect(screen.getByText('rm -rf dist')).toBeTruthy()
    expect(screen.getByText(/with your note/)).toBeTruthy()
    const line = screen.getByRole('button')
    expect(line.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Your note')).toBeNull()
    await userEvent.click(line)
    expect(line.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Bash command')).toBeTruthy()
    expect(screen.getByText('Your note')).toBeTruthy()
    expect(screen.getByText('Use npm run clean instead')).toBeTruthy()
  })

  it('does not mention a note on a denial without one', () => {
    render(<ClosedDecision item={item({ closed: { how: 'answered', outcome: { kind: 'deny' } } })} />)
    expect(screen.getByText('✕ Denied')).toBeTruthy()
    expect(screen.queryByText(/with your note/)).toBeNull()
  })

  it('shows the answers to a question', async () => {
    render(
      <ClosedDecision
        item={item({
          decisionKind: 'question',
          toolName: 'AskUserQuestion',
          input: { questions: [{ question: 'Open a pull request now?', options: [{ label: 'Yes, as a draft' }, { label: 'No' }] }] },
          closed: { how: 'answered', outcome: { kind: 'answers', answers: { 'Open a pull request now?': 'Yes, as a draft' } } },
        })}
      />,
    )
    expect(screen.getByText('✓ Answered')).toBeTruthy()
    expect(screen.getAllByText(/Open a pull request now\?/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Yes, as a draft/).length).toBeGreaterThan(0)
    await userEvent.click(screen.getByRole('button'))
    expect(screen.getAllByText('Open a pull request now?').length).toBeGreaterThan(0)
  })

  it('says Withdrawn', () => {
    render(<ClosedDecision item={item({ input: { command: 'ls' }, closed: { how: 'withdrawn' } })} />)
    expect(screen.getByText('Withdrawn')).toBeTruthy()
    expect(screen.getByText('ls')).toBeTruthy()
  })

  it('reads Closed for a decision logged before outcomes were kept', () => {
    render(<ClosedDecision item={item({ input: { command: 'ls' }, closed: { how: 'answered' } })} />)
    expect(screen.getByText('Closed')).toBeTruthy()
  })
})
