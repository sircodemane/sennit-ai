import { defineConfig } from 'vitest/config'

// Web tests (web/**/*.test.tsx) opt into jsdom with a per-file
// `// @vitest-environment jsdom` comment; vitest 5 dropped environmentMatchGlobs.
export default defineConfig({
  test: {
    environment: 'node',
    css: { include: [/\.module\.css$/], modules: { classNameStrategy: 'non-scoped' } },
  },
})
