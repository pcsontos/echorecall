import { defineConfig } from 'vitest/config'

// Core (framework-agnostic) + server integration tests run in plain Node — no
// Nuxt/Vite involvement (Constitution Principle IV). Component tests use a
// separate Nuxt environment config: vitest.nuxt.config.ts.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    setupFiles: ['./tests/setup.ts'],
  },
  // Integration tests import the server's error mapper (server/utils/errors.ts),
  // which references the core through the '#core' alias. The Nuxt-provided alias
  // only exists in the Nuxt env config, so resolve it here too. Scoped to an
  // exact match so it never shadows '#core/client'.
  //
  // The 005 client composables under app/ (e.g. useQueue/useQueueFile) import the
  // browser-safe '#core/client' subset for value imports (MAX_INPUT_LENGTH,
  // isKnownFormat). Their pure logic is unit/integration-tested in this node
  // env, so resolve that alias here too (exact match — never shadows '#core').
  resolve: {
    alias: [
      {
        find: /^#core\/client$/,
        replacement: import.meta.dirname + '/src/core/client.ts',
      },
      {
        find: /^#core$/,
        replacement: import.meta.dirname + '/src/core/index.ts',
      },
    ],
  },
})
