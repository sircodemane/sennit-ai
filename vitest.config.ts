import { configDefaults, defineConfig } from 'vitest/config'

// Web tests (web/**/*.test.tsx) opt into jsdom with a per-file
// `// @vitest-environment jsdom` comment; vitest 5 dropped environmentMatchGlobs.
export default defineConfig({
  test: {
    environment: 'node',
    // Hermetic git: ignore the developer's global/system git config, as CI does.
    setupFiles: ['test/git-env.ts'],
    // Agents' git worktrees live in .claude/worktrees; their copies of the tests aren't this checkout's.
    exclude: [...configDefaults.exclude, '.claude/**'],
    css: { include: [/\.module\.css$/], modules: { classNameStrategy: 'non-scoped' } },
  },
})
