import type { Feature, ReviewRecord, Task } from '../../shared/workflow.ts'
import { transaction, type Db } from '../db/db.ts'

export function slugify(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '')
  return slug || 'feature'
}

/** Insert or update a feature and replace its tasks; the importer uses this too. Never REPLACE: that would cascade. */
export function writeFeatureRows(db: Db, feature: Feature, tasks: Task[], startText?: string): void {
  db.prepare(
    `INSERT INTO features (id, project_id, slug, phase, created_at, updated_at, start_text, doc) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET slug = excluded.slug, phase = excluded.phase, updated_at = excluded.updated_at, doc = excluded.doc` +
      (startText === undefined ? '' : ', start_text = excluded.start_text'),
  ).run(feature.id, feature.projectId, feature.slug, feature.phase, feature.createdAt, feature.updatedAt, startText ?? '', JSON.stringify(feature))
  db.prepare('DELETE FROM tasks WHERE feature_id = ?').run(feature.id)
  const insert = db.prepare('INSERT INTO tasks (feature_id, id, position, status, doc) VALUES (?, ?, ?, ?, ?)')
  tasks.forEach((t, i) => insert.run(feature.id, t.id, i, t.status, JSON.stringify(t)))
}

export function insertSpecRow(db: Db, featureId: string, version: number, markdown: string): void {
  db.prepare('INSERT INTO specs (feature_id, version, markdown) VALUES (?, ?, ?)').run(featureId, version, markdown)
}

export function insertReviewRow(db: Db, featureId: string, taskId: string, review: ReviewRecord): void {
  db.prepare(
    `INSERT INTO reviews (feature_id, task_id, pass, round, record) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(feature_id, task_id, pass, round) DO UPDATE SET record = excluded.record`,
  ).run(featureId, taskId, review.pass, review.round, JSON.stringify(review))
}

/** A stored task; `parked: true`, written before the kind was kept, reads as a parked implementer. */
function readTask(doc: string): Task {
  const t = JSON.parse(doc) as Omit<Task, 'parked'> & { parked?: Task['parked'] | true }
  return (t.parked === true ? { ...t, parked: 'implementer' } : t) as Task
}

export class FeatureStore {
  private readonly db: Db
  constructor(db: Db) {
    this.db = db
  }

  async loadAll(): Promise<{ feature: Feature; tasks: Task[] }[]> {
    const features = this.db.prepare('SELECT id, doc FROM features ORDER BY created_at, id').all() as { id: string; doc: string }[]
    const tasks = this.db.prepare('SELECT doc FROM tasks WHERE feature_id = ? ORDER BY position')
    return features.map((f) => ({
      feature: JSON.parse(f.doc) as Feature,
      tasks: (tasks.all(f.id) as { doc: string }[]).map((t) => readTask(t.doc)),
    }))
  }

  async create(feature: Feature, startText: string): Promise<void> {
    transaction(this.db, () => writeFeatureRows(this.db, feature, [], startText))
  }

  async save(feature: Feature, tasks: Task[]): Promise<void> {
    transaction(this.db, () => writeFeatureRows(this.db, feature, tasks))
  }

  async saveSpec(feature: Feature, markdown: string): Promise<number> {
    const version = feature.specVersion + 1
    // Upsert: a row left behind by a failed save of the feature must not block the retry.
    this.db.prepare(
      `INSERT INTO specs (feature_id, version, markdown) VALUES (?, ?, ?)
       ON CONFLICT(feature_id, version) DO UPDATE SET markdown = excluded.markdown`,
    ).run(feature.id, version, markdown)
    return version
  }

  async readSpec(feature: Feature, version: number = feature.specVersion): Promise<string | undefined> {
    const row = this.db.prepare('SELECT markdown FROM specs WHERE feature_id = ? AND version = ?').get(feature.id, version) as { markdown: string } | undefined
    return row?.markdown
  }

  async readStart(feature: Feature): Promise<string> {
    const row = this.db.prepare('SELECT start_text FROM features WHERE id = ?').get(feature.id) as { start_text: string } | undefined
    return row?.start_text ?? ''
  }

  async writeReview(feature: Feature, taskId: string, review: ReviewRecord): Promise<string> {
    insertReviewRow(this.db, feature.id, taskId, review)
    return `${taskId}-${review.pass}-${review.round}.json`
  }

  async readReviews(feature: Feature, taskId: string): Promise<ReviewRecord[]> {
    const rows = this.db.prepare('SELECT record FROM reviews WHERE feature_id = ? AND task_id = ? ORDER BY pass, round').all(feature.id, taskId) as { record: string }[]
    return rows.map((r) => JSON.parse(r.record) as ReviewRecord)
  }

  async remove(feature: Feature): Promise<void> {
    this.db.prepare('DELETE FROM features WHERE id = ?').run(feature.id)
  }
}
