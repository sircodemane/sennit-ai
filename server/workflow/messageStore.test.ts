import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Feature, StreamMessage } from '../../shared/workflow.ts'
import type { Db } from '../db/db.ts'
import { openTestDb } from '../../test/db.ts'
import { MessageStore } from './messageStore.ts'
import { writeFeatureRows } from './store.ts'

const feature = (id: string): Feature => ({
  id, projectId: 'p1', title: id, slug: id.toLowerCase(), createdAt: 'T', updatedAt: 'T',
  phase: 'requirements', specVersion: 0, tasksEdited: false, planningSessionIds: [],
})
const msg: Omit<StreamMessage, 'id'> = { at: 'T', from: { featureId: 'A', title: 'A' }, trail: ['A'], body: { kind: 'announce', summary: 'renamed' } }

let db: Db
let store: MessageStore
beforeEach(() => {
  db = openTestDb()
  for (const id of ['A', 'B', 'C']) writeFeatureRows(db, feature(id), [])
  store = new MessageStore(db)
})
afterEach(() => db.close())

it('adds a message for several features and reads it back undelivered', () => {
  const m = store.add(msg, [{ featureId: 'B', assess: 'pending' }, { featureId: 'C', assess: 'none' }])
  expect(store.undelivered('B')).toEqual([m])
  expect(store.toAssess('B').map((x) => x.id)).toEqual([m.id])
  expect(store.toAssess('C')).toEqual([])
  expect(store.get([m.id])).toEqual([m])
})

it('keeps the sender lane and orders by id', () => {
  const a = store.add({ ...msg, from: { featureId: 'A', title: 'A', lane: 'x' } }, [{ featureId: 'B', assess: 'none' }])
  const b = store.add(msg, [{ featureId: 'B', assess: 'none' }])
  expect(store.undelivered('B')).toEqual([a, b])
})

it('delivery and assessment are independent', () => {
  const m = store.add(msg, [{ featureId: 'B', assess: 'pending' }])
  store.markDelivered('B', [m.id], { sessionId: 's1', taskId: 't2', at: 'T2' })
  expect(store.undelivered('B')).toEqual([])
  expect(store.toAssess('B')).toEqual([m])
  expect(store.deliveredTo('B', 't2')).toEqual([m])
  expect(store.deliveredTo('B', 't3')).toEqual([])
  store.claim('B', [m.id], 'as1')
  expect(store.toAssess('B')).toEqual([])
  store.release('B', 'as1')
  expect(store.toAssess('B')).toEqual([m])
  store.claim('B', [m.id], 'as2')
  store.release('B', 'other')
  expect(store.toAssess('B')).toEqual([])
  store.release('B')
  expect(store.toAssess('B')).toEqual([m])
  store.claim('B', [m.id], 'as3')
  store.finish('B', 'as3')
  store.release('B')
  expect(store.toAssess('B')).toEqual([])
})

it("a feature's recipient rows go with it; the message stays for others", () => {
  const m = store.add(msg, [{ featureId: 'B', assess: 'pending' }, { featureId: 'C', assess: 'none' }])
  db.prepare('DELETE FROM features WHERE id = ?').run('B')
  expect(store.undelivered('B')).toEqual([])
  expect(store.undelivered('C')).toEqual([m])
  db.prepare('DELETE FROM features WHERE id = ?').run('A')
  expect(store.get([m.id])).toEqual([m])
})

it('a delivered message keeps its first delivery', () => {
  const m = store.add(msg, [{ featureId: 'B', assess: 'none' }])
  store.markDelivered('B', [m.id], { sessionId: 's1', taskId: 't1', at: 'T1' })
  store.markDelivered('B', [m.id], { sessionId: 's2', taskId: 't2', at: 'T2' })
  expect(store.deliveredTo('B', 't1')).toEqual([m])
  expect(store.deliveredTo('B', 't2')).toEqual([])
})

it('claim takes only pending messages', () => {
  const m = store.add(msg, [{ featureId: 'B', assess: 'pending' }])
  const quiet = store.add(msg, [{ featureId: 'B', assess: 'none' }])
  store.claim('B', [m.id], 'as1')
  store.finish('B', 'as1')
  // A done message, or one never to assess, is not claimed again: releasing would make it pending.
  store.claim('B', [m.id, quiet.id], 'as2')
  store.release('B')
  expect(store.toAssess('B')).toEqual([])
})

it("retiring a sender's task requests takes them out of delivery and assessment, and leaves its other messages", () => {
  const request: Omit<StreamMessage, 'id'> = {
    ...msg, body: { kind: 'task_request', requestId: 'r1', fromTaskId: 't1', task: { title: 'X', now: 'n', want: 'w', doneWhen: 'd', areas: [] }, why: 'y' },
  }
  const pending = store.add(request, [{ featureId: 'B', assess: 'pending' }])
  const claimed = store.add(request, [{ featureId: 'C', assess: 'pending' }])
  store.claim('C', [claimed.id], 'as1')
  const news = store.add(msg, [{ featureId: 'B', assess: 'pending' }])
  const other = store.add({ ...request, from: { featureId: 'C', title: 'C' } }, [{ featureId: 'B', assess: 'pending' }])
  expect(store.retireRequestsFrom('A', 'T2')).toEqual(['B', 'C'])
  expect(store.retireRequestsFrom('A', 'T3')).toEqual([])
  expect(store.undelivered('B')).toEqual([news, other])
  expect(store.toAssess('B')).toEqual([news, other])
  expect(store.undelivered('C')).toEqual([])
  store.release('C')
  expect(store.toAssess('C')).toEqual([])
  expect(store.get([pending.id])).toEqual([pending])
})
