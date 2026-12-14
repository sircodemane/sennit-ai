import fs from 'node:fs/promises';
import path from 'node:path';
import {
  abilityForCall,
  describeCall,
  type PluginCall,
  type PluginManifest,
} from '../../shared/plugins.ts';
import { canonicalPath } from '../paths.ts';
import type { PluginAsks } from './asks.ts';
import { abilityAction, declareAbilities } from './gates.ts';
import type { PluginStore } from './store.ts';

const VALUE_MAX_BYTES = 1024 * 1024;
const KNOWN_OPS: readonly string[] = ['files.read', 'files.list', 'data.get', 'data.set'];

export type AbilityRequest = {
  pluginId: string;
  projectId: string;
  source: 'version' | 'work';
  call: PluginCall;
  /** Aborts when the page that made the call stops waiting; an ask it opened is then withdrawn. */
  signal?: AbortSignal;
};
export type AbilityResult = { ok: true; result: unknown } | { ok: false; error: string };

type Deps = {
  store: PluginStore;
  asks: PluginAsks;
  projectPath(projectId: string): string | undefined;
  workManifest(pluginId: string): Promise<PluginManifest | undefined>;
  /** A plugin's summary changed here (new abilities marked): tell the pages. */
  onPluginsChanged(): void;
};

class Refusal extends Error {}

/** Carries out what a plugin asks for, after its declaration and gate allow it. Everything a plugin does reaches the person's files here. */
export class PluginAbilities {
  private readonly deps: Deps;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  async call(req: AbilityRequest): Promise<AbilityResult> {
    try {
      return { ok: true, result: await this.run(req) };
    } catch (e) {
      if (e instanceof Refusal) return { ok: false, error: e.message };
      throw e;
    }
  }

  private async run(req: AbilityRequest): Promise<unknown> {
    const { store, asks } = this.deps;
    const plugin = store.get(req.pluginId);
    if (!plugin) throw new Refusal('plugin not found');
    const op: string = req.call.op;
    if (!KNOWN_OPS.includes(op)) throw new Refusal('not available yet');
    const projectRoot = this.deps.projectPath(req.projectId);
    if (projectRoot === undefined) throw new Refusal('project not found');

    // Refuse a path that leads outside by its text alone before the gate, so the person is never asked about it.
    const call = req.call;
    if ((call.op === 'files.read' || call.op === 'files.list') && lexicallyOutside(await canonicalPath(projectRoot), call.path)) {
      throw new Refusal('outside the project');
    }

    const manifest = await this.manifestFor(req);
    const ability = abilityForCall(req.call);
    const action = abilityAction(store, req.pluginId, manifest.abilities, ability);
    if (action === 'undeclared') throw new Refusal(`${ability} is not declared`);
    if (action === 'block') throw new Refusal(`blocked by your setting for ${ability}`);
    if (action === 'ask') {
      const answer = await asks.ask({
        pluginId: req.pluginId,
        pluginName: plugin.name,
        ability,
        what: describeCall(req.call),
      }, req.signal);
      if (!answer.allow) throw new Refusal('denied');
      if (answer.always) store.setGate(req.pluginId, ability, 'allow', 'person');
    }
    return this.execute(req, projectRoot);
  }

  private async manifestFor(req: AbilityRequest): Promise<PluginManifest> {
    const { store } = this.deps;
    if (req.source === 'work') {
      const manifest = await this.deps.workManifest(req.pluginId);
      if (!manifest) throw new Refusal('the work folder has no valid sennit-plugin.json');
      // A draft's abilities start at their defaults; one declared after the first save is new to the person.
      if (declareAbilities(store, req.pluginId, manifest.abilities).length > 0) {
        store.markAbilitiesChanged(req.pluginId, true);
        this.deps.onPluginsChanged();
      }
      return manifest;
    }
    const current = store.get(req.pluginId)?.currentVersion;
    if (current == null) throw new Refusal('nothing saved yet');
    return store.manifestOf(req.pluginId, current);
  }

  private async execute(req: AbilityRequest, projectRoot: string): Promise<unknown> {
    const call = req.call;
    switch (call.op) {
      case 'files.read': {
        const real = await this.inside(projectRoot, call.path);
        const bytes = await this.fileOp(call.path, () => fs.readFile(real));
        try {
          return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch {
          return { base64: bytes.toString('base64') };
        }
      }
      case 'files.list': {
        const real = await this.inside(projectRoot, call.path);
        const entries = await this.fileOp(call.path, () => fs.readdir(real, { withFileTypes: true }));
        return entries
          .map((e) => ({ name: e.name, kind: e.isDirectory() ? 'folder' : 'file' }))
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      }
      case 'data.get':
        return this.deps.store.dataGet(req.pluginId, req.projectId, call.key) ?? null;
      case 'data.set': {
        let text: string | undefined;
        try {
          text = JSON.stringify(call.value);
        } catch {
          text = undefined;
        }
        if (text === undefined || Buffer.byteLength(text) > VALUE_MAX_BYTES) {
          throw new Refusal('value too large');
        }
        this.deps.store.dataSet(req.pluginId, req.projectId, call.key, call.value);
        return null;
      }
    }
  }

  private async fileOp<T>(requested: string, op: () => Promise<T>): Promise<T> {
    try {
      return await op();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') throw new Refusal(`not found: ${requested}`);
      if (code === 'EISDIR') throw new Refusal(`${requested} is a folder`);
      if (code === 'ENOTDIR') throw new Refusal(`${requested} is not a folder`);
      throw e;
    }
  }

  /** The real path of `requested` inside the project, or a refusal when it leads outside (by `..`, an absolute path or a link). */
  private async inside(projectRoot: string, requested: string): Promise<string> {
    const root = await canonicalPath(projectRoot);
    const target = path.resolve(root, requested);
    // Refuse a lexical escape before touching the disk (a UNC path would reach out to the network).
    if (lexicallyOutside(root, requested)) throw new Refusal('outside the project');
    // Real path of the target, or of its nearest existing parent with the rest appended.
    let existing = target;
    const rest: string[] = [];
    for (;;) {
      try {
        existing = await fs.realpath(existing);
        break;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e;
        const parent = path.dirname(existing);
        if (parent === existing) break;
        rest.unshift(path.basename(existing));
        existing = parent;
      }
    }
    const real = path.join(existing, ...rest);
    if (escapes(root, real)) throw new Refusal('outside the project');
    return real;
  }
}

/** Whether `p` lies outside `root`, by their text alone (case-folded on Windows). */
function escapes(root: string, p: string): boolean {
  const fold = (s: string) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const relative = path.relative(fold(root), fold(p));
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

/** Whether `requested`, resolved against the project's real `root`, leads outside it before any link is followed. */
function lexicallyOutside(root: string, requested: string): boolean {
  return escapes(root, path.resolve(root, requested));
}
