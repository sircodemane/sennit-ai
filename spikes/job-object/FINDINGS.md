# Spike 2: Windows process cleanup with a Job Object (koffi)

Date: 2026-12-08. Windows 10 Pro 10.0.19045, x64. Node v26.13.1, npm 11.20.0, koffi 3.4.1.
Ticket: `docs/tickets/2026-12-07-child-process-outlives-sennit-windows.md`. Design: part 2 slice, "Spikes before building" item 2.

**Verdict: works, with no compiler.** Put each `claude` in its own kill-on-close job right after `spawn()`, and put the Sennit server process itself in a kill-on-close job at start-up. Every Git Bash `sleep` and orphaned grandchild died in every check, including after `taskkill /F` on Node and with a real `claude.exe`.

## Install (no compiler)

`npm install koffi` brings `koffi` plus the optional `@koromix/koffi-win32-x64` (~1.3 MB) holding the prebuilt `.node`. npm 11 skipped koffi's install script ("install-scripts not yet covered by allowScripts") and koffi still loaded from the platform package. ~3.3 MB total.

## Root cause

- On Windows, libuv puts every non-detached child in its own global job. On Node 26, Node itself is also in that job after its first spawn (`IsProcessInJob(self)` false at start-up, true after `execFileSync('cmd')`).
- That job's flags are `0x3c00`: KILL_ON_JOB_CLOSE | SILENT_BREAKAWAY_OK | BREAKAWAY_OK | DIE_ON_UNHANDLED_EXCEPTION. Because of SILENT_BREAKAWAY_OK, anything a child starts is outside the job: when Node dies only `claude.exe` dies, and Git Bash's `sleep` survives. Control runs confirm it.
- Git Bash also breaks the parent chain: an orphaned `sleep` has a dead parent PID, and a `nohup`ed `sleep` gets a new Windows PID on MSYS `exec`. `taskkill /T` can't find either. A job doesn't rely on parent links.

## kernel32 calls (lift these; full code in `job.mjs`)

```js
import koffi from 'koffi'
const k32 = koffi.load('kernel32.dll')
const HANDLE = koffi.pointer('HANDLE', koffi.opaque())

// x64 layout. sizeof(basic) = 64, sizeof(extended) = 144 (checked with koffi.sizeof)
const JOBOBJECT_BASIC_LIMIT_INFORMATION = koffi.struct('JOBOBJECT_BASIC_LIMIT_INFORMATION', {
  PerProcessUserTimeLimit: 'int64', PerJobUserTimeLimit: 'int64',
  LimitFlags: 'uint32', MinimumWorkingSetSize: 'uintptr_t', MaximumWorkingSetSize: 'uintptr_t',
  ActiveProcessLimit: 'uint32', Affinity: 'uintptr_t', PriorityClass: 'uint32', SchedulingClass: 'uint32',
})
const IO_COUNTERS = koffi.struct('IO_COUNTERS', { ReadOperationCount: 'uint64', WriteOperationCount: 'uint64',
  OtherOperationCount: 'uint64', ReadTransferCount: 'uint64', WriteTransferCount: 'uint64', OtherTransferCount: 'uint64' })
const JOBOBJECT_EXTENDED_LIMIT_INFORMATION = koffi.struct('JOBOBJECT_EXTENDED_LIMIT_INFORMATION', {
  BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION, IoInfo: IO_COUNTERS,
  ProcessMemoryLimit: 'uintptr_t', JobMemoryLimit: 'uintptr_t', PeakProcessMemoryUsed: 'uintptr_t', PeakJobMemoryUsed: 'uintptr_t',
})
const CreateJobObjectW = k32.func('HANDLE __stdcall CreateJobObjectW(void *lpJobAttributes, const char16_t *lpName)')
const SetInformationJobObject = k32.func('int __stdcall SetInformationJobObject(HANDLE hJob, int cls, _In_ void *info, uint32_t len)')
const OpenProcess = k32.func('HANDLE __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)')
const AssignProcessToJobObject = k32.func('int __stdcall AssignProcessToJobObject(HANDLE hJob, HANDLE hProcess)')
const TerminateJobObject = k32.func('int __stdcall TerminateJobObject(HANDLE hJob, uint32_t exitCode)')
const CloseHandle = k32.func('int __stdcall CloseHandle(HANDLE h)')
const JobObjectExtendedLimitInformation = 9
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
const PROCESS_TERMINATE = 0x0001, PROCESS_SET_QUOTA = 0x0100

const job = CreateJobObjectW(null, null)
const buf = Buffer.alloc(koffi.sizeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION))
koffi.encode(buf, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, { BasicLimitInformation: { LimitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE } })
SetInformationJobObject(job, JobObjectExtendedLimitInformation, buf, buf.length)
const h = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, child.pid)
AssignProcessToJobObject(job, h); CloseHandle(h)
// stop: CloseHandle(job) (or TerminateJobObject(job, 1) then CloseHandle)
```

- Never set BREAKAWAY_OK / SILENT_BREAKAWAY_OK on our jobs.
- Check every return value; `GetLastError` via koffi may be stale. An assign failure in the checks meant the child had already exited.
- Nested jobs (Windows 8+) are required and work: the child is already in libuv's job; ours becomes its innermost job, so grandchildren stay in it.
- `CloseHandle(job)` kills only if ours is the last handle: one handle per session, never inheritable.

## Checks

| # | Check | Result |
|---|---|---|
| 1 | Child + grandchildren gone after `CloseHandle(job)`; chains node → {detached node, plain node}, Git Bash → `sleep &`, bash → bash → `sleep &`, `nohup sleep & disown`; middles already exited | **Pass**, 0 survivors. Control: detached node and all 3 sleeps survived. |
| 1b | Same with Node also in its own kill-on-close job | **Pass** |
| 1c | `TerminateJobObject` with the handle open | **Pass** |
| 2 | Race: delay D before assigning, 4 runs each | spawn → assigned 3–4 ms. D = 0/1/5/20 ms all caught; 50/200 ms escaped only because the child had already exited. claude.exe takes far longer before any tool runs. |
| 3 | Holder (stand-in Sennit) killed with `taskkill /F` | no job: 3/3 survive. per-child jobs: 0. self-job at start-up: 0. self-job after an earlier spawn: 0. |
| 4 | Started from Git Bash vs PowerShell | Same everywhere. |
| 5 | Real `claude.exe` with `nohup sleep 300.x &` (haiku, `--allowedTools Bash`) | **Pass.** Bug reproduced without the job (sleep alive after Claude exited 0); with the job, gone after `CloseHandle`. |

## Suggested shape for Sennit (Windows only)

1. At server start, create one kill-on-close job, assign `process.pid`, keep the handle: covers a crash or `taskkill /F` of the server.
2. Per session: create the job before `spawn()`, assign `child.pid` right after, close it in `stop()` / on exit, even when Claude exited on its own (ticket case A). Use instead of `killTree` on Windows, or after it.
3. If koffi fails to load, fall back to `killTree` and log it.
