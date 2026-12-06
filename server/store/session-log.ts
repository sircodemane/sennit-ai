import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { ClaudeState, EventEnvelope, NormalizedEvent, SessionSummary } from '../../shared/types.ts';
import { PRIVATE_DIR, PRIVATE_FILE, sessionDir } from '../paths.ts';
import { readJson, writeJsonAtomic } from './json-file.ts';

export const RAW_LOG_CAP_BYTES = 10 * 1024 * 1024;

export type SessionMeta = Omit<SessionSummary, 'state' | 'openDecisions' | 'backgroundTasks'> & {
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

function parseLines<T>(text: string): T[] {
  const out: T[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      // truncated or corrupt line (e.g. crash mid-write): skip
    }
  }
  return out;
}

async function readIfExists(file: string): Promise<string> {
  try {
    return await fsp.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  }
}

export class SessionLog {
  meta: SessionMeta;
  private readonly dir: string;
  private events: fs.WriteStream;
  private seq: number;
  private rawStream: fs.WriteStream;
  private rawBytes: number;
  private rotation: Promise<void> | null = null;
  private rawPending: string[] = [];
  private closing: Promise<void> | null = null;
  private failure: Error | null = null;
  private rawFailed = false;
  private readonly onError: ((err: Error, source: 'events' | 'raw') => void) | undefined;

  private constructor(dir: string, meta: SessionMeta, seq: number, rawBytes: number, opts?: SessionLogOptions) {
    this.onError = opts?.onError;
    this.dir = dir;
    this.meta = meta;
    this.seq = seq;
    this.rawBytes = rawBytes;
    this.events = openAppend(path.join(dir, 'events.jsonl'), (err) => this.failEvents(err));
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

  static async create(home: string, meta: SessionMeta, opts?: SessionLogOptions): Promise<SessionLog> {
    const dir = sessionDir(home, meta.id);
    await fsp.mkdir(dir, { recursive: true, mode: PRIVATE_DIR });
    await writeJsonAtomic(path.join(dir, 'meta.json'), meta);
    return new SessionLog(dir, meta, 0, 0, opts);
  }

  static async open(home: string, id: string, opts?: SessionLogOptions): Promise<SessionLog> {
    const dir = sessionDir(home, id);
    const meta = await readJson<SessionMeta | null>(path.join(dir, 'meta.json'), null);
    if (!meta) throw new Error(`Session ${id} has no meta.json`);
    const eventsFile = path.join(dir, 'events.jsonl');
    const text = await readIfExists(eventsFile);
    if (text && !text.endsWith('\n')) await fsp.appendFile(eventsFile, '\n'); // end a truncated line so new ones start clean
    const seq = parseLines<EventEnvelope>(text).reduce((max, e) => Math.max(max, e.seq), 0);
    let rawBytes = 0;
    try {
      rawBytes = (await fsp.stat(path.join(dir, 'raw.jsonl'))).size;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    return new SessionLog(dir, meta, seq, rawBytes, opts);
  }

  static async listIds(home: string): Promise<string[]> {
    try {
      const entries = await fsp.readdir(path.join(home, 'sessions'), { withFileTypes: true });
      return entries.filter((e) => e.isDirectory()).map((e) => e.name);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
  }

  async saveMeta(patch: Partial<SessionMeta>): Promise<void> {
    this.meta = { ...this.meta, ...patch };
    await writeJsonAtomic(path.join(this.dir, 'meta.json'), this.meta);
  }

  /** The seq of the last event appended (0 for an empty log). */
  get lastSeq(): number {
    return this.seq;
  }

  append(event: NormalizedEvent): EventEnvelope {
    if (this.closing) throw new Error('session log is closed');
    if (this.failure) throw this.failure;
    const envelope: EventEnvelope = { seq: ++this.seq, at: new Date().toISOString(), event };
    this.events.write(JSON.stringify(envelope) + '\n');
    return envelope;
  }

  async readAll(): Promise<EventEnvelope[]> {
    if (this.failure) throw this.failure;
    await new Promise<void>((resolve) => this.events.write('', () => resolve()));
    if (this.failure) throw this.failure;
    return parseLines<EventEnvelope>(await readIfExists(path.join(this.dir, 'events.jsonl')));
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
      await Promise.all([endStream(this.events), endStream(this.rawStream)]);
      if (this.failure) throw this.failure;
    })();
    return this.closing;
  }

  async delete(): Promise<void> {
    await this.close().catch(() => {}); // a failed flush must not stop the folder being removed
    await fsp.rm(this.dir, { recursive: true, force: true });
  }
}
