import crypto from 'node:crypto';
import type { GateAction } from '../../shared/types.ts';
import {
  ABILITY_DEFAULTS,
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
      // An ability declared in the first version starts at its default; one declared later starts at ask.
      // A stored setting is never touched.
      const insertGate = this.db.prepare(
        "INSERT OR IGNORE INTO plugin_gates (plugin_id, ability, action, set_by) VALUES (?, ?, ?, 'default')",
      );
      for (const ability of manifest.abilities) {
        insertGate.run(id, ability, number === 1 ? ABILITY_DEFAULTS[ability] : 'ask');
      }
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
    return JSON.parse(row.manifest) as PluginManifest;
  }

  setCurrent(id: string, version: number): void {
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

  setWork(id: string, w: { holderSessionId: string; baseVersion: number | null } | null): void {
    this.db
      .prepare('UPDATE plugins SET work_holder = ?, work_base = ? WHERE id = ?')
      .run(w ? w.holderSessionId : null, w ? w.baseVersion : null, id);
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
    const abilities =
      row.current_version === null ? [] : this.manifestOf(row.id, row.current_version).abilities;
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
      gates,
      abilitiesChanged: row.abilities_changed === 1,
      work: this.work(row.id) ?? null,
      updatedAt: row.updated_at,
    };
  }
}
