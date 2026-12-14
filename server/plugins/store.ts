import crypto from 'node:crypto';
import type { GateAction } from '../../shared/types.ts';
import {
  type Ability,
  type PluginFile,
  type PluginManifest,
  type PluginSummary,
  type PluginVersionInfo,
} from '../../shared/plugins.ts';
import { transaction, type Db } from '../db/db.ts';

type PluginRow = {
  id: string;
  name: string;
  description: string;
  current_version: number | null;
  abilities_changed: number;
  work_holder: string | null;
  work_base: number | null;
  updated_at: string;
};

export class PluginStore {
  private db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  create(name: string, description: string): PluginSummary {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO plugins (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, name, description, now, now);
    return this.get(id)!;
  }

  list(): PluginSummary[] {
    const rows = this.db.prepare('SELECT * FROM plugins ORDER BY name, id').all() as PluginRow[];
    return rows.map((r) => this.summary(r));
  }

  get(id: string): PluginSummary | undefined {
    const row = this.db.prepare('SELECT * FROM plugins WHERE id = ?').get(id) as PluginRow | undefined;
    return row ? this.summary(row) : undefined;
  }

  saveVersion(id: string, manifest: PluginManifest, files: PluginFile[], note: string): number {
    return transaction(this.db, () => {
      const last = this.db
        .prepare('SELECT MAX(number) AS n FROM plugin_versions WHERE plugin_id = ?')
        .get(id) as { n: number | null };
      const number = (last.n ?? 0) + 1;
      const now = new Date().toISOString();
      this.db
        .prepare('INSERT INTO plugin_versions (plugin_id, number, manifest, note, saved_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, number, JSON.stringify(manifest), note, now);
      const insertFile = this.db.prepare(
        'INSERT INTO plugin_files (plugin_id, number, path, content) VALUES (?, ?, ?, ?)',
      );
      for (const f of files) insertFile.run(id, number, f.path, Buffer.from(f.base64, 'base64'));
      this.db
        .prepare('UPDATE plugins SET current_version = ?, updated_at = ? WHERE id = ?')
        .run(number, now, id);
      return number;
    });
  }

  versions(id: string): PluginVersionInfo[] {
    const rows = this.db
      .prepare('SELECT number, manifest, note, saved_at FROM plugin_versions WHERE plugin_id = ? ORDER BY number DESC')
      .all(id) as { number: number; manifest: string; note: string; saved_at: string }[];
    return rows.map((r) => ({
      number: r.number,
      note: r.note,
      savedAt: r.saved_at,
      abilities: (JSON.parse(r.manifest) as PluginManifest).abilities,
    }));
  }

  files(id: string, version: number): PluginFile[] {
    const rows = this.db
      .prepare('SELECT path, content FROM plugin_files WHERE plugin_id = ? AND number = ? ORDER BY path')
      .all(id, version) as { path: string; content: Uint8Array }[];
    return rows.map((r) => ({ path: r.path, base64: Buffer.from(r.content).toString('base64') }));
  }

  manifestOf(id: string, version: number): PluginManifest {
    const row = this.db
      .prepare('SELECT manifest FROM plugin_versions WHERE plugin_id = ? AND number = ?')
      .get(id, version) as { manifest: string } | undefined;
    if (!row) throw new Error(`plugin ${id} has no version ${version}`);
    const stored = JSON.parse(row.manifest) as Omit<PluginManifest, 'commands'> & { commands?: PluginManifest['commands'] };
    return { ...stored, commands: stored.commands ?? {} };
  }

  setCurrent(id: string, version: number): void {
    const exists = this.db
      .prepare('SELECT 1 AS x FROM plugin_versions WHERE plugin_id = ? AND number = ?')
      .get(id, version);
    if (!exists) throw new Error(`plugin ${id} has no version ${version}`);
    this.db
      .prepare('UPDATE plugins SET current_version = ?, updated_at = ? WHERE id = ?')
      .run(version, new Date().toISOString(), id);
  }

  gate(id: string, ability: Ability): GateAction | undefined {
    const row = this.db
      .prepare('SELECT action FROM plugin_gates WHERE plugin_id = ? AND ability = ?')
      .get(id, ability) as { action: GateAction } | undefined;
    return row?.action;
  }

  setGate(id: string, ability: Ability, action: GateAction, by: 'default' | 'person'): void {
    this.db
      .prepare(
        `INSERT INTO plugin_gates (plugin_id, ability, action, set_by) VALUES (?, ?, ?, ?)
         ON CONFLICT(plugin_id, ability) DO UPDATE SET action = excluded.action, set_by = excluded.set_by`,
      )
      .run(id, ability, action, by);
  }

  markAbilitiesChanged(id: string, changed: boolean): void {
    this.db.prepare('UPDATE plugins SET abilities_changed = ? WHERE id = ?').run(changed ? 1 : 0, id);
  }

  work(id: string): { holderSessionId: string; baseVersion: number | null } | undefined {
    const row = this.db
      .prepare('SELECT work_holder, work_base FROM plugins WHERE id = ?')
      .get(id) as { work_holder: string | null; work_base: number | null } | undefined;
    if (!row || row.work_holder === null) return undefined;
    return { holderSessionId: row.work_holder, baseVersion: row.work_base };
  }

  setWork(id: string, w: { holderSessionId: string; baseVersion: number | null }): void {
    this.db
      .prepare('UPDATE plugins SET work_holder = ?, work_base = ? WHERE id = ?')
      .run(w.holderSessionId, w.baseVersion, id);
  }

  /** Lets go of the work folder. Its base stays: the edits in it still start from that version, whoever takes it next. */
  releaseWork(id: string): void {
    this.db.prepare('UPDATE plugins SET work_holder = NULL WHERE id = ?').run(id);
  }

  /** The version the work folder's edits start from, held or not; null when none is known. */
  workBase(id: string): number | null {
    const row = this.db.prepare('SELECT work_base FROM plugins WHERE id = ?').get(id) as { work_base: number | null } | undefined;
    return row?.work_base ?? null;
  }

  isCommandApproved(id: string, argv: string[]): boolean {
    const row = this.db
      .prepare('SELECT 1 AS x FROM plugin_commands WHERE plugin_id = ? AND argv = ?')
      .get(id, JSON.stringify(argv));
    return row !== undefined;
  }

  approveCommand(id: string, argv: string[]): void {
    this.db
      .prepare('INSERT OR IGNORE INTO plugin_commands (plugin_id, argv, approved_at) VALUES (?, ?, ?)')
      .run(id, JSON.stringify(argv), new Date().toISOString());
  }

  /** Notes that this plugin wrote or deleted a file in a project; its seq comes from a counter that never goes down (even when plugins are removed), so changes order without a clock. */
  recordChange(id: string, projectId: string, rel: string, sensitive: boolean): void {
    transaction(this.db, () => {
      this.db.prepare('UPDATE plugin_change_counter SET seq = seq + 1').run();
      this.db
        .prepare(
          `INSERT INTO plugin_changes (plugin_id, project_id, path, sensitive, seq)
           VALUES (?, ?, ?, ?, (SELECT seq FROM plugin_change_counter))
           ON CONFLICT(plugin_id, project_id, path) DO UPDATE SET sensitive = excluded.sensitive, seq = excluded.seq`,
        )
        .run(id, projectId, rel, sensitive ? 1 : 0);
    });
  }

  /** This plugin's changes in a project after `seq`, oldest first. */
  changesAfter(id: string, projectId: string, seq: number): { path: string; sensitive: boolean }[] {
    const rows = this.db
      .prepare('SELECT path, sensitive FROM plugin_changes WHERE plugin_id = ? AND project_id = ? AND seq > ? ORDER BY seq')
      .all(id, projectId, seq) as { path: string; sensitive: number }[];
    return rows.map((r) => ({ path: r.path, sensitive: r.sensitive === 1 }));
  }

  latestChangeSeq(): number {
    const row = this.db.prepare('SELECT seq AS n FROM plugin_change_counter').get() as { n: number };
    return row.n;
  }

  /** The change sequence number the command was last allowed at in this project; 0 when never. */
  commandAllowedAt(id: string, projectId: string, argv: string[]): number {
    const row = this.db
      .prepare('SELECT seq FROM plugin_command_allows WHERE plugin_id = ? AND project_id = ? AND argv = ?')
      .get(id, projectId, JSON.stringify(argv)) as { seq: number } | undefined;
    return row?.seq ?? 0;
  }

  markCommandAllowed(id: string, projectId: string, argv: string[], seq: number): void {
    this.db
      .prepare(
        `INSERT INTO plugin_command_allows (plugin_id, project_id, argv, seq) VALUES (?, ?, ?, ?)
         ON CONFLICT(plugin_id, project_id, argv) DO UPDATE SET seq = MAX(seq, excluded.seq)`,
      )
      .run(id, projectId, JSON.stringify(argv), seq);
  }

  dataGet(id: string, projectId: string, key: string): unknown {
    const row = this.db
      .prepare('SELECT value FROM plugin_data WHERE plugin_id = ? AND project_id = ? AND key = ?')
      .get(id, projectId, key) as { value: string } | undefined;
    return row === undefined ? undefined : JSON.parse(row.value);
  }

  dataSet(id: string, projectId: string, key: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO plugin_data (plugin_id, project_id, key, value) VALUES (?, ?, ?, ?)
         ON CONFLICT(plugin_id, project_id, key) DO UPDATE SET value = excluded.value`,
      )
      .run(id, projectId, key, JSON.stringify(value));
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM plugins WHERE id = ?').run(id);
  }

  private summary(row: PluginRow): PluginSummary {
    const manifest = row.current_version === null ? undefined : this.manifestOf(row.id, row.current_version);
    const abilities = manifest?.abilities ?? [];
    const commands = Object.entries(manifest?.commands ?? {}).map(([name, argv]) => ({
      name,
      argv,
      approved: this.isCommandApproved(row.id, argv),
    }));
    const gates: Partial<Record<Ability, GateAction>> = {};
    const rows = this.db
      .prepare('SELECT ability, action FROM plugin_gates WHERE plugin_id = ?')
      .all(row.id) as { ability: Ability; action: GateAction }[];
    for (const g of rows) gates[g.ability] = g.action;
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      currentVersion: row.current_version,
      abilities,
      commands,
      gates,
      abilitiesChanged: row.abilities_changed === 1,
      work: this.work(row.id) ?? null,
      updatedAt: row.updated_at,
    };
  }
}
