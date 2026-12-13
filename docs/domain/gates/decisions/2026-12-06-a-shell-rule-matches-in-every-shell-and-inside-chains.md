---
status: active
decided-by: user
summary: A shell rule applies to every tool that runs shell commands, in each shell's own syntax, and to commands inside chains and substitutions.
terms: Tool gate, Tool group, Pattern, Gate rule
---

# A shell rule matches in every shell and inside chains

Context: the overview spec (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, § How Sennit talks to agents, "Tool gates must match every shell tool") and the part 1 spec (`2026-12-06-sennit-part1-foundation-design.md`, § Tool gates, "Matching shell commands"). The code is `server/gates/split-bash.ts`, `server/gates/split-powershell.ts` and the matching in `server/gates/engine.ts`.

Decision: a rule on the shell tool group is tried against every tool that runs shell commands, which on Windows includes both Bash and PowerShell, each read in its own syntax. A rule matches a command wherever it sits: after `&&`, in a pipeline, inside a substitution or a subshell, behind a wrapper such as `sudo`, with options before the subcommand, and under any path or `.exe` form of the program.

Why: a gate that only catches the plain form of a command is trivially stepped around, and on Windows an agent can run `git merge` through either shell. Matching the whole of what runs costs a large parser for each shell, and it still cannot see into a script file the agent writes first.
