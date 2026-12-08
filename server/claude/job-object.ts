// Windows Job Objects through koffi (prebuilt FFI, no compiler). A kill-on-close job kills every process in it when
// its last handle closes, including grandchildren whose parent already exited. See spikes/job-object/FINDINGS.md.
// koffi is loaded lazily and only on Windows, so macOS and Linux never touch it.
import { createRequire } from 'node:module'

export type KillOnCloseJob = { assign(pid: number): boolean; close(): void }

type Api = {
  create(): unknown
  assign(job: unknown, pid: number): boolean
  closeHandle(h: unknown): boolean
}

const JobObjectExtendedLimitInformation = 9
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
const PROCESS_TERMINATE = 0x0001
const PROCESS_SET_QUOTA = 0x0100

let api: Api | null | undefined // undefined: not tried yet
let warned = false

function warnOnce(reason: string): void {
  if (warned) return
  warned = true
  console.warn(`Sennit: Windows job objects unavailable (${reason}); falling back to taskkill for process cleanup.`)
}

function loadApi(): Api | null {
  if (api !== undefined) return api
  if (process.platform !== 'win32') return (api = null)
  try {
    // A synchronous lazy load: koffi is a CommonJS package and is only required here, on Windows.
    const koffi = createRequire(import.meta.url)('koffi')
    const k32 = koffi.load('kernel32.dll')
    koffi.pointer('HANDLE', koffi.opaque()) // registers the HANDLE type used in the signatures below
    const BASIC = koffi.struct('JOBOBJECT_BASIC_LIMIT_INFORMATION', {
      PerProcessUserTimeLimit: 'int64', PerJobUserTimeLimit: 'int64',
      LimitFlags: 'uint32', MinimumWorkingSetSize: 'uintptr_t', MaximumWorkingSetSize: 'uintptr_t',
      ActiveProcessLimit: 'uint32', Affinity: 'uintptr_t', PriorityClass: 'uint32', SchedulingClass: 'uint32',
    })
    const IO = koffi.struct('IO_COUNTERS', {
      ReadOperationCount: 'uint64', WriteOperationCount: 'uint64', OtherOperationCount: 'uint64',
      ReadTransferCount: 'uint64', WriteTransferCount: 'uint64', OtherTransferCount: 'uint64',
    })
    const EXTENDED = koffi.struct('JOBOBJECT_EXTENDED_LIMIT_INFORMATION', {
      BasicLimitInformation: BASIC, IoInfo: IO,
      ProcessMemoryLimit: 'uintptr_t', JobMemoryLimit: 'uintptr_t', PeakProcessMemoryUsed: 'uintptr_t', PeakJobMemoryUsed: 'uintptr_t',
    })
    const CreateJobObjectW = k32.func('HANDLE __stdcall CreateJobObjectW(void *lpJobAttributes, const char16_t *lpName)')
    const SetInformationJobObject = k32.func('int __stdcall SetInformationJobObject(HANDLE hJob, int cls, _In_ void *info, uint32_t len)')
    const OpenProcess = k32.func('HANDLE __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)')
    const AssignProcessToJobObject = k32.func('int __stdcall AssignProcessToJobObject(HANDLE hJob, HANDLE hProcess)')
    const CloseHandle = k32.func('int __stdcall CloseHandle(HANDLE h)')

    api = {
      create() {
        const job = CreateJobObjectW(null, null)
        if (!job) throw new Error('CreateJobObjectW failed')
        const buf = Buffer.alloc(koffi.sizeof(EXTENDED))
        koffi.encode(buf, EXTENDED, { BasicLimitInformation: { LimitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE } })
        if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, buf, buf.length)) {
          CloseHandle(job)
          throw new Error('SetInformationJobObject failed')
        }
        return job
      },
      assign(job, pid) {
        const proc = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid)
        if (!proc) return false // usually: the process has already exited
        try {
          return !!AssignProcessToJobObject(job, proc)
        } finally {
          CloseHandle(proc)
        }
      },
      closeHandle: (h) => !!CloseHandle(h),
    }
  } catch (e) {
    warnOnce((e as Error).message)
    api = null
  }
  return api
}

/** A new job that kills its processes when closed, or null off Windows or when koffi/kernel32 cannot load. */
export function createKillOnCloseJob(): KillOnCloseJob | null {
  const a = loadApi()
  if (!a) return null
  let handle: unknown
  try {
    handle = a.create()
  } catch (e) {
    warnOnce((e as Error).message)
    return null
  }
  let closed = false
  return {
    assign(pid) {
      if (closed) return false
      try {
        return a.assign(handle, pid)
      } catch {
        return false
      }
    },
    close() {
      if (closed) return
      closed = true
      try { a.closeHandle(handle) } catch { /* nothing more to do */ }
    },
  }
}

let selfJob: KillOnCloseJob | null = null

/** Put this process in a kill-on-close job whose handle lives as long as it does: a crash or `taskkill /F` takes everything it started along. */
export function putSelfInKillOnCloseJob(): boolean {
  if (selfJob) return true
  const job = createKillOnCloseJob()
  if (!job) return false
  if (!job.assign(process.pid)) {
    job.close()
    return false
  }
  selfJob = job
  return true
}
