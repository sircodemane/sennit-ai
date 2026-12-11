import { describe, expect, it } from 'vitest'
import {
  connections, escalationSenders, featureLine, landingLine, needDetail, otherName, refInfo, requestLines, waitLine, waitedOnBy, waitingOn,
} from './connections.ts'
import { featureView, task } from './test/features.ts'
import type { ProjectInfo } from '../../shared/types.ts'
import type { EscalationAsk, NeedsYou } from '../../shared/workflow.ts'

const projects = [{ id: 'pd', name: 'DAWGS' }, { id: 'pc', name: 'BloodHound CE' }] as ProjectInfo[]

const build = (over: { dawgs?: Parameters<typeof featureView>[0]; t3?: Parameters<typeof task>[0]; t2?: Parameters<typeof task>[0] } = {}) => {
  const dawgs = featureView({
    id: 'fd', projectId: 'pd', title: 'Add the query option',
    tasks: [
      task({ id: 't1', order: 1, status: 'approved' }), task({ id: 't2', order: 2 }),
      task({ id: 't3', order: 3, status: 'agent_review', title: 'Add the query option', ...over.t3 }),
    ],
    ...over.dawgs,
  })
  const bhce = featureView({
    id: 'fc', projectId: 'pc', title: 'Use the query option',
    tasks: [
      task({ id: 't1', order: 1, status: 'approved' }),
      task({ id: 't2', order: 2, status: 'blocked', dependsOn: ['fd/t3'], ...over.t2 }),
    ],
  })
  return { dawgs, bhce, features: { fd: dawgs, fc: bhce } }
}

describe('otherName', () => {
  it('names another project by its name and the same project by the title', () => {
    const { dawgs, bhce } = build()
    expect(otherName(bhce, dawgs, projects)).toBe('DAWGS')
    expect(otherName(bhce, featureView({ id: 'fx', projectId: 'pc', title: 'Fix ingest' }), projects)).toBe('Fix ingest')
    expect(otherName(bhce, featureView({ id: 'fy', projectId: 'unknown', title: 'Lost' }), projects)).toBe('Lost')
  })
})

describe('refInfo', () => {
  it('finds the feature, task and its number', () => {
    const { dawgs, features } = build()
    expect(refInfo(features, 'fd/t3')).toEqual({ feature: dawgs, task: dawgs.tasks[2], n: 3 })
    expect(refInfo(features, 'fd/t9')).toEqual({ feature: dawgs })
    expect(refInfo(features, 'gone/t1')).toEqual({})
    expect(refInfo(features, 't1')).toEqual({})
  })
})

describe('waitLine', () => {
  it('says what a blocked task waits on, and how that task is doing', () => {
    const { bhce, features } = build()
    expect(waitLine(bhce, 'fd/t3', features, projects)).toEqual({ text: 'DAWGS · task 3: Add the query option, which is in agent review', featureId: 'fd' })
  })
  it('words each state', () => {
    const states = {
      waiting: "hasn't started", blocked: "hasn't started", implementing: 'is being built', fixing: 'is being built',
      agent_review: 'is in agent review', your_review: 'is in review', needs_you: 'needs you', skipped: 'was skipped',
    } as const
    for (const [status, words] of Object.entries(states)) {
      const { bhce, features } = build({ t3: { status: status as keyof typeof states } })
      expect(waitLine(bhce, 'fd/t3', features, projects).text).toBe(`DAWGS · task 3: Add the query option, which ${words}`)
    }
  })
  it('says paused whatever the status', () => {
    const { bhce, features } = build({ dawgs: { paused: { resume: { kind: 'none' } } } })
    expect(waitLine(bhce, 'fd/t3', features, projects).text).toBe('DAWGS · task 3: Add the query option, which is paused')
  })
  it('falls back to words for a feature or task the store does not have', () => {
    const { bhce, features } = build()
    expect(waitLine(bhce, 'gone/t1', features, projects)).toEqual({ text: 'a deleted feature' })
    expect(waitLine(bhce, 'fd/t9', features, projects)).toEqual({ text: 'DAWGS · a removed task', featureId: 'fd' })
  })
})

describe('waitedOnBy', () => {
  it('lists who waits on a task', () => {
    const { dawgs, features } = build()
    expect(waitedOnBy(dawgs, 't3', features, projects)).toEqual([{ key: 'fc/t2', text: 'BloodHound CE · Use the query option · task 2 waits on this' }])
    expect(waitedOnBy(dawgs, 't2', features, projects)).toEqual([])
  })
  it('drops dependents that are approved or skipped', () => {
    for (const status of ['approved', 'skipped'] as const) {
      const { dawgs, features } = build({ t2: { status } })
      expect(waitedOnBy(dawgs, 't3', features, projects)).toEqual([])
    }
  })
  it('orders by feature title then task number', () => {
    const { dawgs, features } = build()
    const z = featureView({ id: 'fz', projectId: 'pd', title: 'Zed', tasks: [task({ id: 't1', dependsOn: ['fd/t3'] })] })
    const a = featureView({ id: 'fa', projectId: 'pd', title: 'Aye', tasks: [task({ id: 't1', order: 2, dependsOn: ['fd/t3'] }), task({ id: 't2', order: 1, dependsOn: ['fd/t3'] })] })
    expect(waitedOnBy(dawgs, 't3', { ...features, fz: z, fa: a }, projects).map((l) => l.text)).toEqual([
      'Aye · task 1 waits on this', 'Aye · task 2 waits on this', 'BloodHound CE · Use the query option · task 2 waits on this', 'Zed · task 1 waits on this',
    ])
  })
  it('tells apart two features of one other project, with unique keys', () => {
    const { dawgs, features } = build()
    const second = featureView({ id: 'fc2', projectId: 'pc', title: 'Show the limit', tasks: [task({ id: 't2', order: 2, dependsOn: ['fd/t3'] })] })
    const lines = waitedOnBy(dawgs, 't3', { ...features, fc2: second }, projects)
    expect(lines.map((l) => l.text)).toEqual([
      'BloodHound CE · Show the limit · task 1 waits on this', 'BloodHound CE · Use the query option · task 2 waits on this',
    ])
    expect(new Set(lines.map((l) => l.key)).size).toBe(2)
  })
})

describe('connections', () => {
  it('builds the strip both ways, one chip per feature', () => {
    const { dawgs, bhce, features } = build()
    expect(connections(bhce, features, projects).up).toEqual([{ featureId: 'fd', label: '← waits on DAWGS · Add the query option', waiting: true }])
    expect(connections(dawgs, features, projects).down).toEqual([{ featureId: 'fc', label: `→ BloodHound CE · ${bhce.title} waits on this`, waiting: false }])
    expect(connections(dawgs, features, projects).up).toEqual([])
  })
  it('says uses once the task is approved, and drops the dependent when it is done', () => {
    const { dawgs, bhce, features } = build({ t3: { status: 'approved' } })
    expect(connections(bhce, features, projects).up).toEqual([{ featureId: 'fd', label: '← uses DAWGS · Add the query option', waiting: false }])
    const done = build({ t2: { status: 'approved' } })
    expect(connections(done.dawgs, done.features, projects).down).toEqual([])
    expect(dawgs.id).toBe('fd')
  })
  it('leaves out a feature the store does not have, and dedupes', () => {
    const { bhce, features } = build()
    const f = { ...bhce, tasks: [...bhce.tasks, task({ id: 't3', order: 3, dependsOn: ['gone/t1', 'fd/t1', 'fd/t3'] })] }
    expect(connections(f, features, projects).up).toEqual([{ featureId: 'fd', label: '← waits on DAWGS · Add the query option', waiting: true }])
  })
  it('uses the short label inside one project', () => {
    const { bhce } = build()
    const other = featureView({ id: 'fx', projectId: 'pc', title: 'Fix ingest', tasks: [task({ id: 't1', status: 'implementing' })] })
    const f = { ...bhce, tasks: [task({ id: 't1', status: 'blocked', dependsOn: ['fx/t1'] })] }
    const features = { fc: f, fx: other }
    expect(connections(f, features, projects).up[0].label).toBe('← waits on Fix ingest')
    const dep = featureView({ id: 'fy', projectId: 'pc', title: 'Later', tasks: [task({ id: 't1', status: 'blocked', dependsOn: ['fx/t1'] })] })
    expect(connections(other, { ...features, fy: dep }, projects).down[0].label).toBe('→ Later waits on this')
  })
})

describe('requestLines', () => {
  const asked = { id: 'r', projectId: 'pd', featureId: 'fd', targetTitle: 'Add the query option', title: 'Support a limit', state: 'pending' as const }
  it('words pending requests and a parked task, naming a feature in another project by its project', () => {
    const { bhce, features } = build()
    expect(requestLines(task({ parked: 'implementer', requested: [asked] }), bhce, features, projects))
      .toEqual([{ key: 'r', text: 'Asked DAWGS for "Support a limit"; waiting for an answer' }, { key: 'parked', text: 'Finished for now; carries on when its request is done' }])
  })
  it('names a feature in the same project by its title, and keeps targetTitle when there is no feature', () => {
    const { dawgs, features } = build()
    const sibling = featureView({ id: 'fs', projectId: 'pd', title: 'Sibling' })
    const all = { ...features, fs: sibling }
    expect(requestLines(task({ requested: [{ ...asked, featureId: 'fs' }] }), dawgs, all, projects)).toEqual([{ key: 'r', text: 'Asked Sibling for "Support a limit"; waiting for an answer' }])
    const forProject = { ...asked, featureId: undefined, targetTitle: 'a new feature in DAWGS' }
    expect(requestLines(task({ requested: [forProject] }), dawgs, all, projects)).toEqual([{ key: 'r', text: 'Asked a new feature in DAWGS for "Support a limit"; waiting for an answer' }])
  })
  it('skips a declined request and says nothing for a plain task', () => {
    const { bhce, features } = build()
    expect(requestLines(task({ requested: [{ ...asked, state: 'declined' }] }), bhce, features, projects)).toEqual([])
    expect(requestLines(task(), bhce, features, projects)).toEqual([])
  })
})

describe('waitingOn and featureLine', () => {
  it('says what the sidebar line waits on, only while running and not paused', () => {
    const { bhce, features } = build()
    expect(waitingOn(bhce, features, projects)).toEqual(['DAWGS'])
    expect(featureLine(bhce, features, projects)).toBe('task 2/2 · waiting on DAWGS')
    expect(featureLine({ ...bhce, paused: { resume: { kind: 'none' } } }, features, projects)).toBe('paused · task 2/2 · blocked')
    expect(featureLine({ ...bhce, blocked: { reason: 'setup_failed', detail: 'd', retry: 'setup' } }, features, projects)).toBe('needs you: setup failed')
  })
  it('names a parked task by its pending requests', () => {
    const f = featureView({ tasks: [task({ parked: 'implementer', requested: [
      { id: 'r', projectId: 'pd', targetTitle: 'a new feature in DAWGS', title: 'Q', state: 'pending' },
      { id: 'r2', projectId: 'pd', targetTitle: 'a new feature in DAWGS', title: 'R', state: 'pending' },
    ] })] })
    expect(featureLine(f, {}, projects)).toBe('task 1/1 · waiting on a new feature in DAWGS')
  })
  it('names a requested feature in another project by its project', () => {
    const { bhce, features } = build()
    const f = { ...bhce, tasks: [task({ id: 't1', parked: 'implementer', requested: [{ id: 'r', projectId: 'pd', featureId: 'fd', targetTitle: 'Add the query option', title: 'Q', state: 'pending' }] })] }
    expect(waitingOn(f, features, projects)).toEqual(['DAWGS'])
  })
  it('is empty when the task is not blocked or parked, or the dependency is met', () => {
    const met = build({ t3: { status: 'approved' } })
    expect(waitingOn(met.bhce, met.features, projects)).toEqual([])
    expect(featureLine(met.bhce, met.features, projects)).toBe('task 2/2 · blocked')
  })
})

describe('featureLine, phase by phase', () => {
  const four = (status2: Parameters<typeof task>[0] = {}) => featureView({ tasks: [
    task({ id: 'a', order: 1, status: 'approved' }), task({ id: 'b', order: 2, status: 'agent_review', ...status2 }),
    task({ id: 'c', order: 3 }), task({ id: 'd', order: 4 }),
  ] })
  it('names each phase', () => {
    expect(featureLine(featureView({ phase: 'requirements' }), {}, projects)).toBe('requirements')
    expect(featureLine(featureView({ phase: 'planning' }), {}, projects)).toBe('planning')
    expect(featureLine(featureView({ phase: 'plan_review' }), {}, projects)).toBe('plan review')
    expect(featureLine(featureView({ phase: 'preparing' }), {}, projects)).toBe('preparing clone')
    expect(featureLine(featureView({ phase: 'preparing', setup: { status: 'running', command: 'x', output: '' } }), {}, projects)).toBe('running setup')
  })
  it('shows the current task while running', () => {
    expect(featureLine(four(), {}, projects)).toBe('task 2/4 · agent review')
  })
  it('prefixes paused', () => {
    expect(featureLine({ ...four(), paused: { resume: { kind: 'none' } } }, {}, projects)).toBe('paused · task 2/4 · agent review')
  })
  it('blocked beats paused', () => {
    const f = featureView({ phase: 'preparing', blocked: { reason: 'setup_failed', detail: 'd', retry: 'setup' }, paused: { resume: { kind: 'none' } } })
    expect(featureLine(f, {}, projects)).toBe('needs you: setup failed')
  })
  it('done counts tasks, or says all done when some were skipped', () => {
    const done = featureView({ phase: 'done', tasks: [task({ order: 1, status: 'approved' }), task({ id: 'b', order: 2, status: 'approved' })] })
    expect(featureLine(done, {}, projects)).toBe('all 2 tasks approved')
    const skipped = featureView({ phase: 'done', tasks: [task({ order: 1, status: 'approved' }), task({ id: 'b', order: 2, status: 'skipped' })] })
    expect(featureLine(skipped, {}, projects)).toBe('all tasks done')
  })
})

describe('landingLine', () => {
  const snap = { kind: 'snapshot' as const, featureId: 'fd', title: 'Add the query option', branch: 'sennit/q' }
  it('names an upstream feature in another project by its project', () => {
    const { bhce, features } = build()
    expect(landingLine(snap, bhce, features, projects)).toBe('Uses DAWGS work on sennit/q, not in a release yet. Land DAWGS first.')
  })
  it('names one in the same project by its title, and a gone one by the title the link kept', () => {
    const { bhce, features } = build()
    const sibling = featureView({ id: 'fs', projectId: 'pc', title: 'Fix ingest' })
    expect(landingLine({ ...snap, featureId: 'fs' }, bhce, { ...features, fs: sibling }, projects))
      .toBe('Uses Fix ingest work on sennit/q, not in a release yet. Land Fix ingest first.')
    expect(landingLine({ ...snap, featureId: 'gone' }, bhce, features, projects))
      .toBe('Uses Add the query option work on sennit/q, not in a release yet. Land Add the query option first.')
  })
  it('words a stacked branch and a submodule', () => {
    const { bhce, features } = build()
    expect(landingLine({ kind: 'stack', branch: 'sennit/q' }, bhce, features, projects)).toBe('Contains sennit/q; land after it.')
    expect(landingLine({ kind: 'submodule', submodule: 'vendor/q', commit: 'bbbbbbbbbb', branch: 'sennit/q' }, bhce, features, projects))
      .toBe("The submodule vendor/q may point at bbbbbbb, which is only in Sennit's clone and your project folder's sennit/q.")
  })
})

describe('escalationSenders', () => {
  const esc = (over: Partial<EscalationAsk> = {}): EscalationAsk =>
    ({ id: 'a', at: '', kind: 'escalation', messageIds: [1], senders: ['Add the query option'], sessionId: 's', reasoning: '', suggestion: '', edits: [], ...over })
  it('names a sender in another project by its project and one in the same project by its title, once each', () => {
    const { bhce, features } = build()
    const sibling = featureView({ id: 'fs', projectId: 'pc', title: 'Fix ingest' })
    const twin = featureView({ id: 'ft', projectId: 'pd', title: 'Other DAWGS work' })
    const from = [{ featureId: 'fd', title: 'Add the query option' }, { featureId: 'fs', title: 'Fix ingest' }, { featureId: 'ft', title: 'Other DAWGS work' }]
    expect(escalationSenders(esc({ from }), bhce, { ...features, fs: sibling, ft: twin }, projects)).toEqual(['DAWGS', 'Fix ingest'])
  })
  it('falls back to the stored title for a gone feature, and to senders for an escalation saved without ids', () => {
    const { bhce, features } = build()
    expect(escalationSenders(esc({ from: [{ featureId: 'gone', title: 'Old work' }] }), bhce, features, projects)).toEqual(['Old work'])
    expect(escalationSenders(esc(), bhce, features, projects)).toEqual(['Add the query option'])
  })
})

describe('needDetail', () => {
  const declined = (over: Partial<NonNullable<NeedsYou['declined']>> = {}): NeedsYou => ({
    reason: 'request_declined', detail: 'Add the query option declined "A limit": no', retry: 'link',
    declined: { featureId: 'fd', targetTitle: 'Add the query option', title: 'A limit', note: 'no', ...over },
  })
  it('names the feature that declined: by project when elsewhere, by title in the same project', () => {
    const { bhce, features } = build()
    expect(needDetail(declined(), bhce, features, projects)).toBe('DAWGS declined "A limit": no')
    const sibling = featureView({ id: 'fs', projectId: 'pc', title: 'Fix ingest' })
    expect(needDetail(declined({ featureId: 'fs', targetTitle: 'Fix ingest' }), bhce, { ...features, fs: sibling }, projects)).toBe('Fix ingest declined "A limit": no')
  })
  it('keeps the recorded target for a gone feature or a new-feature request, and the detail for a need saved without one', () => {
    const { bhce, features } = build()
    expect(needDetail(declined({ featureId: 'gone' }), bhce, features, projects)).toBe('Add the query option declined "A limit": no')
    expect(needDetail(declined({ featureId: undefined, targetTitle: 'a new feature in DAWGS' }), bhce, features, projects))
      .toBe('a new feature in DAWGS declined "A limit": no')
    const legacy: NeedsYou = { reason: 'request_declined', detail: 'Old title declined "A limit": no', retry: 'link' }
    expect(needDetail(legacy, bhce, features, projects)).toBe('Old title declined "A limit": no')
    expect(needDetail({ reason: 'session_failed', detail: 'crashed', retry: 'implementer' }, bhce, features, projects)).toBe('crashed')
  })
})
