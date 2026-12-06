// The one list of shell tools: which splitter(s) each uses, and which rule tools may carry a pattern.
export const SHELL_TOOLS: Record<string, 'bash' | 'powershell' | 'both'> = {
  Bash: 'bash',
  PowerShell: 'powershell',
  Monitor: 'both',
};

/** A gate rule's `tool` that can carry a command pattern: the `shell` group or a shell tool name. */
export function isShellRuleTool(tool: string): boolean {
  return tool === 'shell' || Object.hasOwn(SHELL_TOOLS, tool);
}
