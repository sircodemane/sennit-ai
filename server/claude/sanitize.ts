// OSC (ESC ] ... BEL|ST), CSI (ESC [ ... final), and other ESC sequences.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[ -/]*[0-~]/g
// eslint-disable-next-line no-control-regex
const C0 = /[\u0000-\u0008\u000b-\u001f\u007f]/g

/** Remove ANSI escape sequences only; keeps newlines, tabs and all printable text. */
export function stripAnsi(s: string): string {
  return s.replace(ANSI, '')
}

/** Strip ANSI sequences and C0 control characters except \n and \t. */
export function sanitizeText(s: string): string {
  return stripAnsi(s).replace(C0, '')
}
