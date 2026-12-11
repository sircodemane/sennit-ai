import type { MessageBody, StreamMessage } from '../../shared/workflow.ts'
import { transaction, type Db } from '../db/db.ts'

type Row = { id: number; at: string; doc: string }

const toMessage = (r: Row): StreamMessage => {
  const doc = JSON.parse(r.doc) as { from: StreamMessage['from']; trail: string[]; body: MessageBody }
  return { id: r.id, at: r.at, from: doc.from, trail: doc.trail, body: doc.body }
}

const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(', ')

/** The message stream: what features tell each other, and what each recipient has been given or assessed. */
export class MessageStore {
  private db: Db
  constructor(db: Db) {
    this.db = db
  }

  /** Store a message for each recipient, in one transaction. */
  add(m: Omit<StreamMessage, 'id'>, to: { featureId: string; assess: 'none' | 'pending' }[]): StreamMessage {
    return transaction(this.db, () => {
      const doc = JSON.stringify({ from: m.from, trail: m.trail, body: m.body })
      const res = this.db
        .prepare('INSERT INTO messages (at, sender_feature, sender_lane, kind, doc) VALUES (?, ?, ?, ?, ?)')
        .run(m.at, m.from.featureId, m.from.lane ?? null, m.body.kind, doc)
      const id = Number(res.lastInsertRowid)
      const insert = this.db.prepare('INSERT INTO message_recipients (message_id, feature_id, assess) VALUES (?, ?, ?)')
      for (const r of to) insert.run(id, r.featureId, r.assess)
      return { ...m, id }
    })
  }

  private select(where: string, ...args: (string | number)[]): StreamMessage[] {
    const rows = this.db
      .prepare(
        `SELECT m.id, m.at, m.doc FROM messages m JOIN message_recipients r ON r.message_id = m.id WHERE ${where} ORDER BY m.id`,
      )
      .all(...args) as Row[]
    return rows.map(toMessage)
  }

  undelivered(featureId: string): StreamMessage[] {
    return this.select('r.feature_id = ? AND r.delivered_at IS NULL', featureId)
  }

  markDelivered(featureId: string, ids: number[], o: { sessionId: string; taskId?: string; at: string }): void {
    if (ids.length === 0) return
    this.db
      .prepare(
        `UPDATE message_recipients SET delivered_session = ?, delivered_task = ?, delivered_at = ?
         WHERE feature_id = ? AND message_id IN (${placeholders(ids.length)}) AND delivered_at IS NULL`,
      )
      .run(o.sessionId, o.taskId ?? null, o.at, featureId, ...ids)
  }

  deliveredTo(featureId: string, taskId: string): StreamMessage[] {
    return this.select('r.feature_id = ? AND r.delivered_task = ?', featureId, taskId)
  }

  toAssess(featureId: string): StreamMessage[] {
    return this.select("r.feature_id = ? AND r.assess = 'pending'", featureId)
  }

  claim(featureId: string, ids: number[], assessmentId: string): void {
    if (ids.length === 0) return
    this.db
      .prepare(
        `UPDATE message_recipients SET assess = 'assessing', assessment = ?
         WHERE feature_id = ? AND message_id IN (${placeholders(ids.length)}) AND assess = 'pending'`,
      )
      .run(assessmentId, featureId, ...ids)
  }

  finish(featureId: string, assessmentId: string): void {
    this.db
      .prepare("UPDATE message_recipients SET assess = 'done' WHERE feature_id = ? AND assessment = ? AND assess = 'assessing'")
      .run(featureId, assessmentId)
  }

  /** Put claimed messages back to pending: those of one assessment, or all of the feature's. */
  release(featureId: string, assessmentId?: string): void {
    const sql = "UPDATE message_recipients SET assess = 'pending', assessment = NULL WHERE feature_id = ? AND assess = 'assessing'"
    if (assessmentId === undefined) this.db.prepare(sql).run(featureId)
    else this.db.prepare(`${sql} AND assessment = ?`).run(featureId, assessmentId)
  }

  /**
   * The sender is gone: its task requests are never handed to a session or assessed again. They are marked delivered
   * at `at`, to no session, and assessed. Returns the features that had one still undelivered.
   */
  retireRequestsFrom(senderFeatureId: string, at: string): string[] {
    const requests = "message_id IN (SELECT id FROM messages WHERE sender_feature = ? AND kind = 'task_request')"
    return transaction(this.db, () => {
      const rows = this.db
        .prepare(`SELECT DISTINCT feature_id FROM message_recipients WHERE ${requests} AND delivered_at IS NULL ORDER BY feature_id`)
        .all(senderFeatureId) as { feature_id: string }[]
      this.db
        .prepare(
          `UPDATE message_recipients SET
             delivered_at = COALESCE(delivered_at, ?),
             assess = CASE WHEN assess IN ('pending', 'assessing') THEN 'done' ELSE assess END
           WHERE ${requests}`,
        )
        .run(at, senderFeatureId)
      return rows.map((r) => r.feature_id)
    })
  }

  get(ids: number[]): StreamMessage[] {
    if (ids.length === 0) return []
    const rows = this.db
      .prepare(`SELECT id, at, doc FROM messages WHERE id IN (${placeholders(ids.length)}) ORDER BY id`)
      .all(...ids) as Row[]
    return rows.map(toMessage)
  }
}
