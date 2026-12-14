import { constants } from 'node:fs';
import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  abilityForCall,
  changedLine,
  describeCall,
  formatArgv,
  isSensitivePath,
  namesPath,
  normalizePluginPath,
  runsProjectCode,
  type PluginCall,
  type PluginManifest,
} from '../../shared/plugins.ts';
import type { GateAction } from '../../shared/types.ts';
import { canonicalPath } from '../paths.ts';
import type { PluginAsks } from './asks.ts';
import { CommandError } from './commands.ts';
import type { PluginCommands } from './commands.ts';
import { abilityAction, declareAbilities } from './gates.ts';
import { hooksFolder, isHookPath } from './hooks.ts';
import { PluginLocks } from './locks.ts';
import type { PluginStore } from './store.ts';

const VALUE_MAX_BYTES = 1024 * 1024;
const WRITE_MAX_BYTES = 512 * 1024;
const KNOWN_OPS: readonly string[] = [
  'files.read',
  'files.list',
  'data.get',
  'data.set',
  'files.write',
  'files.remove',
  'run',
];
const GIT_REFUSAL = 'Sennit never lets a plugin change anything inside .git';
// Opens for writing without following a link in the final part where the system can (not Windows: checked by lstat).
// Not truncating: the open file's link count is checked first.
const WRITE_FLAGS = constants.O_WRONLY | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0);
const HOOK_DETAIL = 'This file runs when you commit.';
const ODD_NAME_REFUSAL = 'Sennit never lets a plugin use a name with ":" or one ending in a dot or space';
// Paths are compared case-folded where the file system is (Windows).
const FOLD = process.platform === 'win32';

export type AbilityRequest = {
  pluginId: string;
  projectId: string;
  source: 'version' | 'work';
  call: PluginCall;
  /** Aborts when the page that made the call stops waiting; an ask it opened is then withdrawn. */
  signal?: AbortSignal;
  /** Whether the page that made the call still has this plugin open on this project; checked again before it is carried out. */
  isOpen?(): boolean;
};
export type AbilityResult = { ok: true; result: unknown } | { ok: false; error: string };

type Deps = {
  store: PluginStore;
  asks: PluginAsks;
  projectPath(projectId: string): string | undefined;
  workManifest(pluginId: string): Promise<PluginManifest | undefined>;
  /** A plugin's summary changed here (new abilities marked, a gate or a command approved): tell the pages. */
  onPluginsChanged(): void;
  commands: PluginCommands;
  /** The project's configured git hooks folder, project-relative, or null; defaults to asking git. */
  hooksFolder?(projectRoot: string): Promise<string | null>;
  /** Keeps a plugin's writes apart from its running commands, per project; a fresh set by default. */
  locks?: PluginLocks;
};

class Refusal extends Error {}

/** Carries out what a plugin asks for, after its declaration and gate allow it. Everything a plugin does reaches the person's files here. */
export class PluginAbilities {
  private readonly deps: Deps;
  private readonly locks: PluginLocks;

  constructor(deps: Deps) {
    this.deps = deps;
    this.locks = deps.locks ?? new PluginLocks();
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

    // Refuse what is wrong by the call's text alone before the gate, so the person is never asked about it.
    const call = req.call;
    if ((call.op === 'files.read' || call.op === 'files.list') && lexicallyOutside(await canonicalPath(projectRoot), call.path)) {
      throw new Refusal('outside the project');
    }
    let bytes: Buffer | undefined;
    // The project-relative paths a write or delete names: as written, and where it lands on disk.
    let changing: string[] = [];
    if (call.op === 'files.write' || call.op === 'files.remove') {
      const root = await canonicalPath(projectRoot);
      if (lexicallyOutside(root, call.path)) throw new Refusal('outside the project');
      const target = path.resolve(root, call.path);
      if (insideGit(root, target)) throw new Refusal(GIT_REFUSAL);
      if (hasOddName(call.path)) throw new Refusal(ODD_NAME_REFUSAL);
      if (path.relative(root, target) === '') throw new Refusal('the project folder itself cannot be changed');
      if (call.op === 'files.write') {
        bytes = typeof call.content === 'string' ? Buffer.from(call.content, 'utf8') : Buffer.from(call.content.base64, 'base64');
        if (bytes.length > WRITE_MAX_BYTES) throw new Refusal('file too large (512 KB at most)');
      }
      // And what is wrong by the disk as it stands (a link, a short name of .git); checked again when carried out.
      const { real, stat } = await this.changeable(projectRoot, call.path);
      if (call.op === 'files.write' && stat !== undefined) refuseOtherLinks(call.path, stat);
      changing = [path.relative(root, target), path.relative(root, real)];
    }

    const manifest = await this.manifestFor(req);
    const ability = abilityForCall(req.call);
    const action = abilityAction(store, req.pluginId, manifest.abilities, ability);
    if (action === 'undeclared') throw new Refusal(`${ability} is not declared`);
    if (call.op === 'run') return this.runCommand(req, call.command, plugin.name, manifest, action, projectRoot);
    if (action === 'block') throw new Refusal(`blocked by your setting for ${ability}`);
    // A git hook runs on the person's next commit, outside any gate: writing one asks whatever the gate, and only once.
    const hook = changing.length > 0 && (await this.touchesHook(projectRoot, changing));
    if (action === 'ask' || hook) {
      const answer = await asks.ask({
        pluginId: req.pluginId,
        projectId: req.projectId,
        pluginName: plugin.name,
        ability,
        what: describeCall(req.call),
        detail: hook ? HOOK_DETAIL : null,
        allowAlways: !hook,
      }, req.signal);
      if (!answer.allow) throw new Refusal('denied');
      if (answer.always && !hook) {
        store.setGate(req.pluginId, ability, 'allow', 'person');
        this.deps.onPluginsChanged();
      }
    }
    // A write or delete waits for this plugin's commands running in this project, so none sees a file change unasked.
    const release = changing.length > 0 ? await this.locks.acquire(req.pluginId, req.projectId, true) : undefined;
    try {
      refuseUnlessOpen(req);
      return await this.execute(req, projectRoot, bytes, hook);
    } finally {
      release?.();
    }
  }

  /**
   * A command is known by its program and arguments: one Sennit has not approved asks first even at allow, and
   * always approves it and sets the gate to allow. Block refuses every command without asking.
   */
  private async runCommand(
    req: AbilityRequest,
    name: string,
    pluginName: string,
    manifest: PluginManifest,
    action: GateAction,
    projectRoot: string,
  ): Promise<unknown> {
    const { store, asks } = this.deps;
    // Own keys only, so a name such as "constructor" never reaches the object's prototype.
    const argv = Object.hasOwn(manifest.commands, name) ? manifest.commands[name] : undefined;
    if (argv === undefined) throw new Refusal(`no command named "${name}"`);
    if (action === 'block') throw new Refusal('blocked by your setting for commands');
    // An unapproved command, or any at ask, needs one allow; changes it depends on need one more each time they come.
    let mustAsk = !store.isCommandApproved(req.pluginId, argv) || action === 'ask';
    for (;;) {
      // Held from this check until the process exits, so no write by this plugin here lands in between. Never held
      // while an ask is open: the check after it covers what changed meanwhile.
      const release = await this.locks.acquire(req.pluginId, req.projectId, false);
      let seen: number;
      let relevant: { path: string }[];
      try {
        // Read under the lock each round: what a word names depends on the disk (links, 8.3 names), which an ask's
        // wait can change.
        const words = await inProjectWords(projectRoot, argv);
        // Read before the ask opens, so a change made while it waits is still unseen afterwards.
        seen = store.latestChangeSeq();
        relevant = this.relevantChanges(req, argv, words);
        if (!mustAsk && relevant.length === 0) {
          // A page gone while an ask waited would leave the command running with nothing to stop it.
          refuseUnlessOpen(req);
          return await this.deps.commands.run(req.pluginId, argv, projectRoot, req.signal);
        }
      } catch (e) {
        if (e instanceof CommandError) throw new Refusal(e.message);
        throw e;
      } finally {
        release();
      }
      const approved = store.isCommandApproved(req.pluginId, argv);
      const shown = `${name} (${formatArgv(argv)})`;
      const answer = await asks.ask({
        pluginId: req.pluginId,
        projectId: req.projectId,
        pluginName,
        ability: 'commands',
        what: approved ? `run ${shown}` : `run a new command, ${shown}`,
        detail: relevant.length > 0 ? changedLine(relevant.map((c) => c.path)) : null,
        allowAlways: true,
      }, req.signal);
      if (!answer.allow) throw new Refusal('denied');
      store.markCommandAllowed(req.pluginId, req.projectId, argv, seen);
      if (answer.always) {
        store.approveCommand(req.pluginId, argv);
        store.setGate(req.pluginId, 'commands', 'allow', 'person');
        this.deps.onPluginsChanged();
      }
      mustAsk = false;
    }
  }

  /**
   * What this plugin changed in this project since the command was last allowed here that the command depends on:
   * everything for a command that runs project code, else scripts, build files, hooks and paths it names.
   */
  private relevantChanges(req: AbilityRequest, argv: string[], words: string[]): { path: string }[] {
    const { store } = this.deps;
    const changes = store.changesAfter(req.pluginId, req.projectId, store.commandAllowedAt(req.pluginId, req.projectId, argv));
    const relevant = runsProjectCode(argv) ? changes : changes.filter((c) => c.sensitive || namesPath(words, c.path, FOLD));
    // Sensitive files first (the ask lists at most 10), each group in the order changed, so decoys cannot push one out.
    return [...relevant.filter((c) => c.sensitive), ...relevant.filter((c) => !c.sensitive)];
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

  /** `hook`: a write or delete of a git hook, recorded as sensitive. */
  private async execute(req: AbilityRequest, projectRoot: string, bytes: Buffer | undefined, hook: boolean): Promise<unknown> {
    const call = req.call;
    switch (call.op) {
      case 'files.write': {
        const { real, stat } = await this.changeable(projectRoot, call.path);
        if (stat?.isDirectory()) throw new Refusal(`${call.path} is a folder`);
        const dir = path.dirname(real);
        await this.fileOp(call.path, () => fs.mkdir(dir, { recursive: true }));
        // The folders now exist: check their real path once more before the file goes in.
        const file = path.join(await this.changeableFolder(projectRoot, dir), path.basename(real));
        const handle = await this.fileOp(call.path, () => fs.open(file, WRITE_FLAGS));
        try {
          refuseOtherLinks(call.path, await handle.stat());
          // Recorded before the bytes land: a change recorded for a write that then fails is harmless.
          await this.recordChange(req, projectRoot, file, hook);
          await handle.truncate(0);
          await handle.writeFile(bytes ?? Buffer.alloc(0));
        } finally {
          await handle.close();
        }
        return null;
      }
      case 'files.remove': {
        const { real, stat } = await this.changeable(projectRoot, call.path);
        if (stat === undefined) throw new Refusal(`not found: ${call.path}`);
        if (stat.isDirectory()) throw new Refusal(`${call.path} is a folder`);
        await this.recordChange(req, projectRoot, real, hook);
        await this.fileOp(call.path, () => fs.unlink(real));
        return null;
      }
      case 'run':
        throw new Error('run is carried out by runCommand');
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

  /**
   * Notes a file this plugin writes or deletes, by its project-relative name on disk, so a command depending on it
   * asks again. A script, build file or hook (`hook`) is sensitive.
   */
  private async recordChange(req: AbilityRequest, projectRoot: string, file: string, hook: boolean): Promise<void> {
    const rel = normalizePluginPath(path.relative(await canonicalPath(projectRoot), file), false);
    this.deps.store.recordChange(req.pluginId, req.projectId, rel, hook || isSensitivePath(rel, FOLD));
  }

  /** Whether any of `rels` (project-relative) is a git hook or hook config; asks git for the hooks folder once. */
  private async touchesHook(projectRoot: string, rels: string[]): Promise<boolean> {
    let hooks: string | null;
    try {
      hooks = await (this.deps.hooksFolder ?? hooksFolder)(projectRoot);
    } catch {
      hooks = null; // finding the hooks folder never blocks an ordinary write
    }
    return rels.some((rel) => isHookPath(rel, hooks, FOLD));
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

  /**
   * Where a write or delete of `requested` lands: its folder's real path (inside the project and outside any .git)
   * with the final part appended unresolved, and that part's lstat (undefined when missing). A link there, dangling
   * or not, is refused: a plugin never writes through one. An existing final part is checked again by its real name,
   * which expands a Windows 8.3 short name (GIT~1 for .git); the folder's real path already has them expanded.
   */
  private async changeable(projectRoot: string, requested: string): Promise<{ real: string; stat: Stats | undefined }> {
    const root = await canonicalPath(projectRoot);
    const target = path.resolve(root, requested);
    const folder = await this.changeableFolder(projectRoot, path.dirname(target));
    let real = path.join(folder, path.basename(target));
    const check = (p: string) => {
      if (escapes(root, p) || path.relative(root, p) === '') throw new Refusal('outside the project');
      if (insideGit(root, p)) throw new Refusal(GIT_REFUSAL);
    };
    check(real);
    let stat: Stats | undefined;
    try {
      stat = await fs.lstat(real);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e;
    }
    if (stat?.isSymbolicLink()) throw new Refusal(`${requested} is a link; plugins cannot write through links`);
    if (stat !== undefined) {
      try {
        real = await fs.realpath(real);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        stat = undefined; // gone since the lstat
      }
      check(real);
    }
    return { real, stat };
  }

  /** The real path of `folder` (absolute), refused when it leads outside the project or into a .git folder. */
  private async changeableFolder(projectRoot: string, folder: string): Promise<string> {
    const root = await canonicalPath(projectRoot);
    const real = await this.inside(root, folder);
    if (insideGit(root, real)) throw new Refusal(GIT_REFUSAL);
    return real;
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

/**
 * A command's words, each read as a path in the project and given in the form a change is recorded under: resolved
 * against the project's real path, with links and 8.3 short names expanded, project-relative and `/` separated. A
 * word that leads outside the project (or is no path at all) is kept as it is.
 */
async function inProjectWords(projectRoot: string, argv: string[]): Promise<string[]> {
  const root = await canonicalPath(projectRoot);
  return Promise.all(
    argv.map(async (word) => {
      // A UNC path would reach out to the network: never looked up.
      if (/^[\\/]{2}/.test(word)) return word;
      let real: string;
      try {
        real = await realOrNearest(path.resolve(root, withoutDroppedEnds(word)));
      } catch {
        return word;
      }
      if (escapes(root, real) || path.relative(root, real) === '') return word;
      return normalizePluginPath(path.relative(root, real), false);
    }),
  );
}

/**
 * On Windows a name's trailing dots and spaces are dropped (`tool.js.` runs `tool.js`), so a word is read without
 * them, part by part. `.` and `..` stay, and a part that is only dots and spaces is kept as it is.
 */
function withoutDroppedEnds(word: string): string {
  if (process.platform !== 'win32') return word;
  return word.replace(/[^\\/]+/g, (part) => {
    if (part === '.' || part === '..') return part;
    const stripped = part.replace(/[. ]+$/, '');
    return stripped === '' ? part : stripped;
  });
}

/** The real path of `p`, or of its nearest existing parent with the rest appended. */
async function realOrNearest(p: string): Promise<string> {
  let existing = p;
  const rest: string[] = [];
  for (;;) {
    try {
      return path.join(await fs.realpath(existing), ...rest);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e;
      const parent = path.dirname(existing);
      if (parent === existing) return p;
      rest.unshift(path.basename(existing));
      existing = parent;
    }
  }
}

/**
 * Whether a path has a part Windows reads as another name: one with `:` (an NTFS stream, `x::$DATA` is `x`) or ending
 * in a dot or space (dropped, so `a.sh.` is `a.sh`). Refused on every system, like the .git names.
 */
function hasOddName(requested: string): boolean {
  return requested
    .split(/[\\/]/)
    .some((part) => part !== '.' && part !== '..' && (part.includes(':') || /[. ]$/.test(part)));
}

function refuseUnlessOpen(req: AbilityRequest): void {
  if (req.isOpen && !req.isOpen()) throw new Refusal('the plugin is not open in this page');
}

/**
 * A file with more than one hard link is the same file under other names, perhaps outside the project (pnpm links
 * node_modules to its store this way): a write would change them all. Deleting this one name is harmless.
 */
function refuseOtherLinks(requested: string, stat: Stats): void {
  if (!stat.isDirectory() && stat.nlink > 1) throw new Refusal(`${requested} has other links; plugins cannot write through links`);
}

/** Whether `p` lies outside `root`, by their text alone (case-folded on Windows). */
function escapes(root: string, p: string): boolean {
  const fold = (s: string) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const relative = path.relative(fold(root), fold(p));
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

// Characters some file systems ignore in a name (HFS+ drops them), so ".g‌it" can name the .git folder.
const IGNORABLE = /[­​-‏‪-‮⁠-⁯﻿]/g;

/**
 * Whether a folder segment names .git: in any letter case, and also as Windows reads it, where trailing dots and
 * spaces are dropped and `.git::$INDEX_ALLOCATION` is the folder itself. Checked the same way on every system.
 */
function isGitName(segment: string): boolean {
  const name = segment.normalize('NFC').replace(IGNORABLE, '').split(':')[0].replace(/[. ]+$/, '');
  return name.toLowerCase() === '.git';
}

/** Whether `p`, inside the project's real `root`, has a .git segment below the root. */
function insideGit(root: string, p: string): boolean {
  return path.relative(root, p).split(/[\\/]/).some(isGitName);
}

/** Whether `requested`, resolved against the project's real `root`, leads outside it before any link is followed. */
function lexicallyOutside(root: string, requested: string): boolean {
  return escapes(root, path.resolve(root, requested));
}
