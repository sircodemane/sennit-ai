import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { ClaudeState, EventEnvelope, NormalizedEvent, SessionSummary } from '../../shared/types.ts';
import type { Db } from '../db/db.ts';
import { PRIVATE_DIR, PRIVATE_FILE, sessionDir } from '../paths.ts';

export const RAW_LOG_CAP_BYTES = 10 * 1024 * 1024;

export type SessionMeta = Omit<SessionSummary, 'state' | 'openDecisions' | 'liveTasks'> & {
  lastClaudeState?: ClaudeState;
  wasWorking?: boolean;
  /** A turn finished since the session was last viewed. */
  unread?: boolean;
};

/** `source` says which file failed: the event log (the conversation) or the raw debug log. */
export type SessionLogOptions = { onError?(err: Error, source: 'events' | 'raw'): void };

function openAppend(file: string, onError: (err: Error) => void): fs.WriteStream {
  const stream = fs.createWriteStream(file, { flags: 'a', mode: PRIVATE_FILE });
  stream.on('error', onError);
  return stream;
}

function endStream(stream: fs.WriteStream): Promise<void> {
  return new Promise((resolve) => {
    if (stream.destroyed || stream.writableFinished) return resolve();
    stream.once('close', () => resolve());
    stream.end();
  });
}

/** Insert a session's row; the importer uses this too. */
export function insertSessionRow(db: Db, meta: SessionMeta): void {
  db.prepare(
    'INSERT INTO sessions (id, project_id, created_at, last_active_at, feature_id, task_id, role, doc) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    meta.id, meta.projectId, meta.createdAt, meta.lastActiveAt,
    meta.workflow?.featureId ?? null, meta.workflow?.taskId ?? null, meta.workflow?.role ?? null, JSON.stringify(meta),
  );
}

/** Insert already-numbered events for a session; the importer uses this too. */
export function insertEventRows(db: Db, sessionId: string, events: EventEnvelope[]): void {
  const stmt = db.prepare('INSERT INTO events (session_id, seq, at, event) VALUES (?, ?, ?, ?)');
  for (const e of events) stmt.run(sessionId, e.seq, e.at, JSON.stringify(e.event));
}

export class SessionLog {
  meta: SessionMeta;
  private readonly dir: string;
  private readonly db: Db;
  private insertEvent: ReturnType<Db['prepare']> | null = null;
  private seq: number;
  private rawStream: fs.WriteStream;
  private rawBytes: number;
  private rotation: Promise<void> | null = null;
  private rawPending: string[] = [];
  private closing: Promise<void> | null = null;
  private failure: Error | null = null;
  private rawFailed = false;
  private readonly onError: ((err: Error, source: 'events' | 'raw') => void) | undefined;

  private constructor(db: Db, dir: string, meta: SessionMeta, seq: number, rawBytes: number, opts?: SessionLogOptions) {
    this.onError = opts?.onError;
    this.db = db;
    this.dir = dir;
    this.meta = meta;
    this.seq = seq;
    this.rawBytes = rawBytes;
    this.rawStream = openAppend(path.join(dir, 'raw.jsonl'), (err) => this.failRaw(err));
  }

  private failEvents(err: Error): void {
    if (this.failure) return;
    this.failure = err;
    this.onError?.(err, 'events');
  }

  private failRaw(err: Error): void {
    if (this.rawFailed) return;
    this.rawFailed = true;
    this.onError?.(err, 'raw');
  }

  static async create(db: Db, home: string, meta: SessionMeta, opts?: SessionLogOptions): Promise<SessionLog> {
    const dir = sessionDir(home, meta.id);
    await fsp.mkdir(dir, { recursive: true, mode: PRIVATE_DIR });
    insertSessionRow(db, meta);
    return new SessionLog(db, dir, meta, 0, 0, opts);
  }

  static async open(db: Db, home: string, id: string, opts?: SessionLogOptions): Promise<SessionLog> {
    const row = db.prepare('SELECT doc FROM sessions WHERE id = ?').get(id) as { doc: string } | undefined;
    if (!row) throw new Error(`Session ${id} is not in the store`);
    const meta = JSON.parse(row.doc) as SessionMeta;
    const last = db.prepare('SELECT MAX(seq) AS seq FROM events WHERE session_id = ?').get(id) as { seq: number | null };
    const dir = sessionDir(home, id);
    await fsp.mkdir(dir, { recursive: true, mode: PRIVATE_DIR });
    let rawBytes = 0;
    try {
      rawBytes = (await fsp.stat(path.join(dir, 'raw.jsonl'))).size;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    return new SessionLog(db, dir, meta, last.seq ?? 0, rawBytes, opts);
  }

  static listIds(db: Db): string[] {
    return (db.prepare('SELECT id FROM sessions ORDER BY created_at, rowid').all() as Array<{ id: string }>).map((r) => r.id);
  }

  async saveMeta(patch: Partial<SessionMeta>): Promise<void> {
    this.meta = { ...this.meta, ...patch };
    const m = this.meta;
    this.db.prepare('UPDATE sessions SET last_active_at = ?, feature_id = ?, task_id = ?, role = ?, doc = ? WHERE id = ?').run(
      m.lastActiveAt, m.workflow?.featureId ?? null, m.workflow?.taskId ?? null, m.workflow?.role ?? null, JSON.stringify(m), m.id,
    );
  }

  /** The seq of the last event appended (0 for an empty log). */
  get lastSeq(): number {
    return this.seq;
  }

  append(event: NormalizedEvent): EventEnvelope {
    if (this.closing) throw new Error('session log is closed');
    if (this.failure) throw this.failure;
    const envelope: EventEnvelope = { seq: this.seq + 1, at: new Date().toISOString(), event };
    try {
      this.insertEvent ??= this.db.prepare('INSERT INTO events (session_id, seq, at, event) VALUES (?, ?, ?, ?)');
      this.insertEvent.run(this.meta.id, envelope.seq, envelope.at, JSON.stringify(event));
    } catch (err) {
      this.failEvents(err as Error);
      throw err;
    }
    this.seq = envelope.seq;
    return envelope;
  }

  async readAll(): Promise<EventEnvelope[]> {
    const rows = this.db.prepare('SELECT seq, at, event FROM events WHERE session_id = ? ORDER BY seq').all(this.meta.id) as Array<{ seq: number; at: string; event: string }>;
    return rows.map((r) => ({ seq: r.seq, at: r.at, event: JSON.parse(r.event) as NormalizedEvent }));
  }

  /** The latest event of any of these types, found with one query rather than reading the log. */
  lastEventOf(types: NormalizedEvent['type'][]): EventEnvelope | undefined {
    if (types.length === 0) return undefined;
    const marks = types.map(() => '?').join(', ');
    const row = this.db.prepare(
      `SELECT seq, at, event FROM events WHERE session_id = ? AND json_extract(event, '$.type') IN (${marks}) ORDER BY seq DESC LIMIT 1`,
    ).get(this.meta.id, ...types) as { seq: number; at: string; event: string } | undefined;
    return row && { seq: row.seq, at: row.at, event: JSON.parse(row.event) as NormalizedEvent };
  }

  raw(dir: 'in' | 'out', frame: unknown): void {
    if (this.closing || this.rawFailed) return; // debug log: silently best-effort
    this.writeRaw(JSON.stringify({ dir, at: new Date().toISOString(), frame }) + '\n');
  }

  private writeRaw(line: string): void {
    if (this.rotation) {
      this.rawPending.push(line);
      return;
    }
    this.rawStream.write(line);
    this.rawBytes += Buffer.byteLength(line);
    if (this.rawBytes >= RAW_LOG_CAP_BYTES) this.rotation = this.rotateRaw();
  }

  // Frames arriving mid-rotation are queued and replayed into the new file, so none are lost.
  private async rotateRaw(): Promise<void> {
    const current = path.join(this.dir, 'raw.jsonl');
    const old = path.join(this.dir, 'raw.1.jsonl');
    try {
      await endStream(this.rawStream);
      await fsp.rm(old, { force: true });
      await fsp.rename(current, old);
    } catch (err) {
      this.onError?.(err as Error, 'raw'); // report, then keep logging rather than losing frames
    }
    this.rawBytes = 0;
    this.rawStream = openAppend(current, (e) => this.failRaw(e));
    const pending = this.rawPending;
    this.rawPending = [];
    this.rotation = null;
    for (const line of pending) this.writeRaw(line);
  }

  close(): Promise<void> {
    this.closing ??= (async () => {
      while (this.rotation) await this.rotation;
      await endStream(this.rawStream);
    })();
    return this.closing;
  }

  async delete(): Promise<void> {
    await this.close().catch(() => {}); // a failed flush must not stop the session being removed
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(this.meta.id); // its events cascade
    // Only the raw logs are Sennit's to remove; an old-layout meta.json / events.jsonl stays for the person to keep.
    await fsp.rm(path.join(this.dir, 'raw.jsonl'), { force: true });
    await fsp.rm(path.join(this.dir, 'raw.1.jsonl'), { force: true });
    try {
      await fsp.rmdir(this.dir);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOTEMPTY' && code !== 'ENOENT') throw err;
    }
  }
}
