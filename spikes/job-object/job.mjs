// Windows Job Object helpers through koffi (prebuilt FFI, no compiler).
import koffi from 'koffi'

const k32 = koffi.load('kernel32.dll')

// Handles are opaque pointers.
const HANDLE = koffi.pointer('HANDLE', koffi.opaque())

// x64 layout. JOBOBJECT_BASIC_LIMIT_INFORMATION is 64 bytes, IO_COUNTERS 48, the whole extended struct 144.
const JOBOBJECT_BASIC_LIMIT_INFORMATION = koffi.struct('JOBOBJECT_BASIC_LIMIT_INFORMATION', {
  PerProcessUserTimeLimit: 'int64', // LARGE_INTEGER
  PerJobUserTimeLimit: 'int64', // LARGE_INTEGER
  LimitFlags: 'uint32', // DWORD (+4 padding, added by koffi's natural alignment)
  MinimumWorkingSetSize: 'uintptr_t', // SIZE_T
  MaximumWorkingSetSize: 'uintptr_t', // SIZE_T
  ActiveProcessLimit: 'uint32', // DWORD (+4 padding)
  Affinity: 'uintptr_t', // ULONG_PTR
  PriorityClass: 'uint32', // DWORD
  SchedulingClass: 'uint32', // DWORD
})
const IO_COUNTERS = koffi.struct('IO_COUNTERS', {
  ReadOperationCount: 'uint64',
  WriteOperationCount: 'uint64',
  OtherOperationCount: 'uint64',
  ReadTransferCount: 'uint64',
  WriteTransferCount: 'uint64',
  OtherTransferCount: 'uint64',
})
const JOBOBJECT_EXTENDED_LIMIT_INFORMATION = koffi.struct('JOBOBJECT_EXTENDED_LIMIT_INFORMATION', {
  BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION,
  IoInfo: IO_COUNTERS,
  ProcessMemoryLimit: 'uintptr_t',
  JobMemoryLimit: 'uintptr_t',
  PeakProcessMemoryUsed: 'uintptr_t',
  PeakJobMemoryUsed: 'uintptr_t',
})
// JobObjectBasicProcessIdList (3): header + variable ULONG_PTR array; we read a fixed 256-entry buffer.
const MAX_IDS = 256
const JOBOBJECT_BASIC_PROCESS_ID_LIST = koffi.struct('JOBOBJECT_BASIC_PROCESS_ID_LIST', {
  NumberOfAssignedProcesses: 'uint32',
  NumberOfProcessIdsInList: 'uint32',
  ProcessIdList: koffi.array('uintptr_t', MAX_IDS),
})

export const sizes = {
  basic: koffi.sizeof(JOBOBJECT_BASIC_LIMIT_INFORMATION),
  extended: koffi.sizeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION),
}

const CreateJobObjectW = k32.func('HANDLE __stdcall CreateJobObjectW(void *lpJobAttributes, const char16_t *lpName)')
const SetInformationJobObject = k32.func('int __stdcall SetInformationJobObject(HANDLE hJob, int JobObjectInformationClass, _In_ void *lpJobObjectInformation, uint32_t cbJobObjectInformationLength)')
const QueryInformationJobObject = k32.func('int __stdcall QueryInformationJobObject(HANDLE hJob, int JobObjectInformationClass, _Out_ JOBOBJECT_BASIC_PROCESS_ID_LIST *lpJobObjectInformation, uint32_t cbJobObjectInformationLength, _Out_ uint32_t *lpReturnLength)')
const OpenProcess = k32.func('HANDLE __stdcall OpenProcess(uint32_t dwDesiredAccess, int bInheritHandle, uint32_t dwProcessId)')
const AssignProcessToJobObject = k32.func('int __stdcall AssignProcessToJobObject(HANDLE hJob, HANDLE hProcess)')
const TerminateJobObject = k32.func('int __stdcall TerminateJobObject(HANDLE hJob, uint32_t uExitCode)')
const CloseHandle = k32.func('int __stdcall CloseHandle(HANDLE hObject)')
const IsProcessInJob = k32.func('int __stdcall IsProcessInJob(HANDLE ProcessHandle, HANDLE JobHandle, _Out_ int *Result)')
const GetCurrentProcess = k32.func('HANDLE __stdcall GetCurrentProcess()')
const GetLastError = k32.func('uint32_t __stdcall GetLastError()')

const JobObjectBasicProcessIdList = 3
const JobObjectExtendedLimitInformation = 9
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
const PROCESS_TERMINATE = 0x0001
const PROCESS_SET_QUOTA = 0x0100
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

function fail(what) {
  throw new Error(`${what} failed, GetLastError=${GetLastError()}`)
}

/** A new anonymous job whose processes die when its last handle closes. */
export function createKillOnCloseJob() {
  const job = CreateJobObjectW(null, null)
  if (!job) fail('CreateJobObjectW')
  const info = {
    BasicLimitInformation: { LimitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE },
  }
  const buf = Buffer.alloc(sizes.extended)
  koffi.encode(buf, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, info)
  if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, buf, sizes.extended)) {
    CloseHandle(job)
    fail('SetInformationJobObject')
  }
  return job
}

/** Put a running process (by PID) into the job. */
export function assignPid(job, pid) {
  const proc = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid)
  if (!proc) fail(`OpenProcess(${pid})`)
  try {
    if (!AssignProcessToJobObject(job, proc)) fail(`AssignProcessToJobObject(${pid})`)
  } finally {
    CloseHandle(proc)
  }
}

/** PIDs currently in the job (includes nested children's jobs). */
export function jobPids(job) {
  const out = {}
  const len = [0]
  if (!QueryInformationJobObject(job, JobObjectBasicProcessIdList, out, koffi.sizeof(JOBOBJECT_BASIC_PROCESS_ID_LIST), len)) fail('QueryInformationJobObject')
  return Array.from(out.ProcessIdList.slice(0, out.NumberOfProcessIdsInList), Number)
}

export function closeJob(job) {
  if (!CloseHandle(job)) fail('CloseHandle')
}

export function terminateJob(job, code = 1) {
  if (!TerminateJobObject(job, code)) fail('TerminateJobObject')
}

/** Is a process (by PID, or ourselves if omitted) in any job? */
export function inAnyJob(pid) {
  const r = [0]
  if (pid === undefined) {
    if (!IsProcessInJob(GetCurrentProcess(), null, r)) fail('IsProcessInJob(self)')
    return !!r[0]
  }
  const proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
  if (!proc) fail(`OpenProcess(${pid})`)
  try {
    if (!IsProcessInJob(proc, null, r)) fail('IsProcessInJob')
    return !!r[0]
  } finally {
    CloseHandle(proc)
  }
}

export const koffiVersion = koffi.version

const QueryExtended = k32.func('int __stdcall QueryInformationJobObject(HANDLE hJob, int cls, _Out_ JOBOBJECT_EXTENDED_LIMIT_INFORMATION *info, uint32_t len, void *retLen)')
/** LimitFlags of the job this process is in (innermost), or null if none. hJob NULL = the caller's job. */
export function ownJobLimitFlags() {
  const out = {}
  if (!QueryExtended(null, JobObjectExtendedLimitInformation, out, sizes.extended, null)) return null
  return '0x' + out.BasicLimitInformation.LimitFlags.toString(16)
}
