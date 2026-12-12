import { spawn } from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { fakeLaunch, readTranscript, tmpHome } from '../helpers.ts';
import { waitFor } from '../wait.ts';

/** The environment without Claude's own variables, which are set when the suite runs from a Claude session (in Sennit or not). */
function outerEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k];
  return env;
}

function run(launch: ReturnType<typeof fakeLaunch>, args: string[] = [], env: Record<string, string> = {}, cwd?: string) {
  const child = spawn(launch.command, [...launch.prefixArgs, ...args], {
    env: { ...outerEnv(), ...launch.env, ...env },
    ...(cwd ? { cwd } : {}),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const frames: any[] = [];
  readline.createInterface({ input: child.stdout }).on('line', (l) => {
    frames.push(JSON.parse(l));
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  child.stdin.on('error', () => {});
  const exited = new Promise<number | null>((r) => child.on('close', r));
  const send = (f: unknown) => child.stdin.write(JSON.stringify(f) + '\n');
  /** Waits until the frames so far satisfy `pred`; the test's timeout is the budget. */
  const until = async (pred: (f: any[]) => boolean) => {
    await waitFor(() => pred(frames), 'the frames the test expects');
  };
  const init = () => send({ type: 'control_request', request_id: 'i1', request: { subtype: 'initialize', hooks: {} } });
  return { child, frames, send, until, exited, init, stderr: () => stderr };
}

describe('fake claude', () => {
  it('plays hello.json', async () => {
    const launch = fakeLaunch('hello.json');
    const p = run(launch, ['-p', '--model', 'haiku'], { CLAUDECODE: '1' });
    p.init();
    p.send({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'yo' } });
    await p.until((f) => f.some((x) => x.type === 'result'));
    p.child.stdin.end();
    expect(await p.exited).toBe(0);

    const initReply = p.frames.find((f) => f.type === 'control_response');
    expect(initReply.response.request_id).toBe('i1');
    expect(initReply.response.response.hook_on_failure_supported).toBe(true);
    const sysInit = p.frames.find((f) => f.type === 'system' && f.subtype === 'init');
    expect(sysInit).toMatchObject({ session_id: 'fake-session-1', model: 'haiku', permissionMode: 'default' });
    expect(p.frames.find((f) => f.type === 'command_lifecycle')).toMatchObject({ command_uuid: 'u1', state: 'queued' });
    const asst = p.frames.find((f) => f.type === 'assistant');
    expect(asst.message.content[0].text).toBe('hi');
    expect(asst.session_id).toBe('fake-session-1');

    const t = await readTranscript(launch.transcript);
    expect(t[0].argv).toEqual(['-p', '--model', 'haiku']);
    expect(t[0].env).toEqual({ CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: null, CLAUDECODE: '1' });
    expect(t.map((x) => x.type).slice(1)).toEqual(['control_request', 'user', undefined]);
    expect(t.at(-1)).toEqual({ eof: true }); // the host closed stdin
  });

  it('uses the --resume id as session id', async () => {
    const p = run(fakeLaunch('hello.json'), ['--resume', 'abc']);
    p.init();
    await p.until((f) => f.some((x) => x.subtype === 'init'));
    expect(p.frames.find((f) => f.subtype === 'init').session_id).toBe('abc');
    p.child.stdin.end();
    await p.exited;
  });

  it('runs hooks, permission requests, cancel, interrupt, stderr and exit', async () => {
    const home = await tmpHome();
    try {
      const file = path.join(home.dir, 's.json');
      await fs.writeFile(file, JSON.stringify({
        steps: [
          { expect: 'user' },
          { hook: { tool_name: 'Bash', tool_input: { command: 'git push' }, tool_use_id: 'tu1' } },
          { canUseTool: { tool_name: 'Bash', input: { command: 'git push' }, tool_use_id: 'tu1' }, as: 'p1' },
          { expect: 'interrupt' },
          { cancel: 'p1' },
          { sleep: 10 },
          { stderr: 'boom' },
          { exit: 1 },
        ],
      }));
      const p = run(fakeLaunch(file));
      p.init();
      p.send({ type: 'user', message: { role: 'user', content: 'go' } });
      await p.until((f) => f.some((x) => x.request?.subtype === 'hook_callback'));
      const hook = p.frames.find((f) => f.request?.subtype === 'hook_callback');
      expect(hook.request).toMatchObject({ callback_id: 'gate', input: { hook_event_name: 'PreToolUse', tool_name: 'Bash' } });
      // The unnamed hook step waits for its response before the next step runs.
      expect(p.frames.some((f) => f.request?.subtype === 'can_use_tool')).toBe(false);
      p.send({ type: 'control_response', response: { subtype: 'success', request_id: hook.request_id, response: {} } });
      await p.until((f) => f.some((x) => x.request?.subtype === 'can_use_tool'));
      p.send({ type: 'control_request', request_id: 'x1', request: { subtype: 'interrupt' } });
      expect(await p.exited).toBe(1);
      const perm = p.frames.find((f) => f.request?.subtype === 'can_use_tool');
      expect(p.frames.find((f) => f.type === 'control_response' && f.response.request_id === 'x1').response.response)
        .toEqual({ still_queued: [] });
      expect(p.frames.find((f) => f.type === 'control_cancel_request')).toEqual({ type: 'control_cancel_request', request_id: perm.request_id });
      expect(p.stderr()).toContain('boom');
    } finally { await home.cleanup(); }
  });

  async function withScenario(steps: unknown[], fn: (file: string) => Promise<void>) {
    const home = await tmpHome();
    try {
      const file = path.join(home.dir, 'inline.json');
      await fs.writeFile(file, JSON.stringify({ sessionId: 's9', steps }));
      await fn(file);
    } finally { await home.cleanup(); }
  }

  it('waits for a named request with { await } and honours callback_id', async () => {
    await withScenario([
      { hook: { tool_name: 'Bash' }, as: 'h', callback_id: 'custom' },
      { await: 'h' },
      { emit: { type: 'system', subtype: 'after_await' } },
    ], async (file) => {
      const p = run(fakeLaunch(file));
      p.init();
      await p.until((f) => f.some((x) => x.request?.subtype === 'hook_callback'));
      const hook = p.frames.find((f) => f.request?.subtype === 'hook_callback');
      expect(hook.request.callback_id).toBe('custom');
      // The fake handles frames in order: once it has acknowledged this one, it has had its chance to run past the await.
      p.send({ type: 'control_request', request_id: 'barrier', request: { subtype: 'set_model' } });
      await p.until((f) => f.some((x) => x.response?.request_id === 'barrier'));
      expect(p.frames.some((f) => f.subtype === 'after_await')).toBe(false);
      p.send({ type: 'control_response', response: { subtype: 'success', request_id: hook.request_id, response: {} } });
      await p.until((f) => f.some((x) => x.subtype === 'after_await'));
      p.child.stdin.end();
      expect(await p.exited).toBe(0);
    });
  });

  it('adds uuid and session_id to emitted frames', async () => {
    await withScenario([{ emit: { type: 'system', subtype: 'x' } }, { emit: { type: 'system', subtype: 'y', uuid: 'mine' } }], async (file) => {
      const p = run(fakeLaunch(file));
      p.init();
      await p.until((f) => f.some((x) => x.subtype === 'y'));
      const x = p.frames.find((f) => f.subtype === 'x');
      expect(x.session_id).toBe('s9');
      expect(typeof x.uuid).toBe('string');
      expect(p.frames.find((f) => f.subtype === 'y').uuid).toBe('mine');
      p.child.stdin.end();
      await p.exited;
    });
  });

  it('exits 3 on EOF while waiting for a user frame', async () => {
    await withScenario([{ expect: 'user' }], async (file) => {
      const p = run(fakeLaunch(file));
      p.init();
      await p.until((f) => f.some((x) => x.subtype === 'init'));
      p.child.stdin.end();
      expect(await p.exited).toBe(3);
      expect(p.stderr()).toContain('stdin closed');
    });
  });

  it('exits 3 on EOF while waiting for a response', async () => {
    await withScenario([{ hook: { tool_name: 'Bash' } }], async (file) => {
      const p = run(fakeLaunch(file));
      p.init();
      await p.until((f) => f.some((x) => x.request?.subtype === 'hook_callback'));
      p.child.stdin.end();
      expect(await p.exited).toBe(3);
    });
  });

  it('EOF during sleep does not cut the script short', async () => {
    await withScenario([{ sleep: 100 }, { stderr: 'boom' }, { exit: 1 }], async (file) => {
      const p = run(fakeLaunch(file));
      p.init();
      await p.until((f) => f.some((x) => x.subtype === 'init'));
      p.child.stdin.end();
      expect(await p.exited).toBe(1);
      expect(p.stderr()).toContain('boom');
    });
  });

  it('noInitReply records initialize but never answers it, and still runs the steps', async () => {
    const launch = fakeLaunch('no-init-reply.json');
    const p = run(launch);
    p.init();
    await waitFor(async () => (await readTranscript(launch.transcript).catch(() => [])).length >= 2, 'the initialize request in the transcript');
    // The fake handles frames in order: once it has acknowledged this one, it has had its chance to answer initialize.
    p.send({ type: 'control_request', request_id: 'barrier', request: { subtype: 'set_model' } });
    await p.until((f) => f.some((x) => x.response?.request_id === 'barrier'));
    expect(p.frames.map((f) => f.response?.request_id)).toEqual(['barrier']);
    const t = await readTranscript(launch.transcript);
    expect(t[1].request.subtype).toBe('initialize');
    p.child.stdin.end();
    await waitFor(async () => (await readTranscript(launch.transcript)).some((f) => f.eof), 'the fake to see stdin close');
    expect(p.child.exitCode).toBeNull(); // the sleep step keeps it alive past EOF
    p.child.kill();
    await p.exited;
  });

  it('answers an early interrupt immediately and later expect:interrupt consumes it', async () => {
    await withScenario([{ expect: 'user' }, { expect: 'interrupt' }, { emit: { type: 'system', subtype: 'after_interrupt' } }], async (file) => {
      const p = run(fakeLaunch(file));
      p.init();
      p.send({ type: 'control_request', request_id: 'x1', request: { subtype: 'interrupt' } });
      await p.until((f) => f.some((x) => x.response?.request_id === 'x1'));
      expect(p.frames.find((f) => f.response?.request_id === 'x1').response.response).toEqual({ still_queued: [] });
      expect(p.frames.some((f) => f.subtype === 'after_interrupt')).toBe(false);
      p.send({ type: 'user', message: { role: 'user', content: 'go' } });
      await p.until((f) => f.some((x) => x.subtype === 'after_interrupt'));
      p.child.stdin.end();
      expect(await p.exited).toBe(0);
    });
  });

  it('reports queued on arrival, started when a step takes the message, and scripted lifecycle after', async () => {
    await withScenario([{ expect: 'user' }, { lifecycle: 'completed' }], async (file) => {
      const p = run(fakeLaunch(file));
      p.init();
      p.send({ type: 'user', uuid: 'u7', message: { role: 'user', content: 'go' } });
      await p.until((f) => f.filter((x) => x.type === 'command_lifecycle').length === 3);
      const states = p.frames.filter((f) => f.type === 'command_lifecycle').map((f) => [f.command_uuid, f.state]);
      expect(states).toEqual([['u7', 'queued'], ['u7', 'started'], ['u7', 'completed']]);
      expect(p.frames.find((f) => f.state === 'started')).toMatchObject({ session_id: 's9' });
      p.child.stdin.end();
      await p.exited;
    });
  });

  it('exits 3 on a lifecycle step with no user uuid', async () => {
    await withScenario([{ lifecycle: 'started' }], async (file) => {
      const p = run(fakeLaunch(file));
      p.init();
      expect(await p.exited).toBe(3);
    });
  });

  it('runs an sh step in its cwd, records the outcome, and carries on after a failure', async () => {
    const work = await tmpHome();
    try {
      await withScenario([
        { sh: `node -e "require('fs').writeFileSync('made.txt','x')"` },
        { sh: 'node -e "process.exit(4)"' },
        { emit: { type: 'system', subtype: 'after_sh' } },
      ], async (file) => {
        const launch = fakeLaunch(file);
        try {
          const p = run(launch, [], {}, work.dir);
          p.init();
          await p.until((f) => f.some((x) => x.subtype === 'after_sh'));
          expect(await fs.readFile(path.join(work.dir, 'made.txt'), 'utf8')).toBe('x');
          const t = await readTranscript(launch.transcript);
          expect(t.filter((x) => 'sh' in x)).toEqual([
            { sh: `node -e "require('fs').writeFileSync('made.txt','x')"`, ok: true },
            { sh: 'node -e "process.exit(4)"', ok: false },
          ]);
          p.child.stdin.end();
          expect(await p.exited).toBe(0);
        } finally { await fs.rm(launch.transcript, { force: true }); }
      });
    } finally { await work.cleanup(); }
  });

  it('substitutes $ENV: values in steps, an all-digit value as a number', async () => {
    await withScenario([
      { mcp: { method: 'tools/call', params: { name: 'request_task', arguments: { featureId: '$ENV:FAKE_X', n: '$ENV:FAKE_N', list: [{ id: '$ENV:FAKE_N' }], kept: 'x $ENV:FAKE_X' } } }, as: 'm' },
    ], async (file) => {
      const p = run(fakeLaunch(file, { FAKE_X: 'f-123', FAKE_N: '42' }));
      p.init();
      await p.until((f) => f.some((x) => x.request?.subtype === 'mcp_message'));
      const args = p.frames.find((f) => f.request?.subtype === 'mcp_message').request.message.params.arguments;
      expect(args).toEqual({ featureId: 'f-123', n: 42, list: [{ id: 42 }], kept: 'x $ENV:FAKE_X' });
      p.child.stdin.end();
      expect(await p.exited).toBe(0);
    });
  });

  it('exits 3 when an mcp step gets an isError reply, unless the step allows it', async () => {
    const call = { mcp: { method: 'tools/call', params: { name: 'finish_task', arguments: {} } } };
    const answer = async (p: ReturnType<typeof run>, n: number, isError: boolean) => {
      await p.until((f) => f.filter((x) => x.request?.subtype === 'mcp_message').length >= n);
      const req = p.frames.filter((f) => f.request?.subtype === 'mcp_message')[n - 1];
      const result = isError ? { isError: true, content: [{ type: 'text', text: 'no such task' }] } : { content: [{ type: 'text', text: 'ok' }] };
      p.send({ type: 'control_response', response: { subtype: 'success', request_id: req.request_id, response: { mcp_response: { jsonrpc: '2.0', id: req.request.message.id, result } } } });
    };
    await withScenario([call], async (file) => {
      const p = run(fakeLaunch(file));
      p.init();
      await answer(p, 1, true);
      expect(await p.exited).toBe(3);
      expect(p.stderr()).toContain('no such task');
    });
    await withScenario([{ ...call, as: 'm' }, { await: 'm' }], async (file) => {
      const p = run(fakeLaunch(file));
      p.init();
      await answer(p, 1, true);
      expect(await p.exited).toBe(3);
    });
    await withScenario([{ ...call, allowError: true }, call, { emit: { type: 'system', subtype: 'after_calls' } }], async (file) => {
      const p = run(fakeLaunch(file));
      p.init();
      await answer(p, 1, true);
      await answer(p, 2, false);
      await p.until((f) => f.some((x) => x.subtype === 'after_calls'));
      p.child.stdin.end();
      expect(await p.exited).toBe(0);
    });
  });

  it('exits 3 when a $ENV: value names an unset variable', async () => {
    await withScenario([{ emit: { type: 'system', subtype: 'x', value: '$ENV:FAKE_UNSET_FOR_TEST' } }], async (file) => {
      const p = run(fakeLaunch(file));
      p.init();
      expect(await p.exited).toBe(3);
      expect(p.stderr()).toContain('FAKE_UNSET_FOR_TEST');
    });
  });

  it('exits 3 on a malformed scenario', async () => {
    const home = await tmpHome();
    try {
      const file = path.join(home.dir, 'bad.json');
      await fs.writeFile(file, '{ nope');
      const p = run(fakeLaunch(file));
      expect(await p.exited).toBe(3);
      expect(p.stderr()).toContain('cannot load scenario');
    } finally { await home.cleanup(); }
  });

  it('exits 3 when the first frame is not initialize', async () => {
    const p = run(fakeLaunch('hello.json'));
    p.send({ type: 'user', message: { role: 'user', content: 'x' } });
    expect(await p.exited).toBe(3);
  });
});
