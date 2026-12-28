import type { KnipConfig } from 'knip'

// Dead code, checked by `pnpm check:unused`. The Nuxt plugin follows the auto-imports through the
// files that `nuxt prepare` generates in .nuxt/.
export default {
  // Agent skills copied from another repository: their files are not part of the app.
  ignore: ['.agents/**'],
  // `h3` comes with Nuxt, in the version Nitro uses; the component tests mock API routes with it.
  ignoreIssues: { 'tests/component/**': ['unlisted'] },
  ignoreDependencies: [
    // Run by the editor, with .prettierrc; the constitution names it.
    'prettier',
    // Run by `nuxt typecheck`.
    'vue-tsc',
    // Read by @nuxt/icon for the `i-lucide-…` names, never imported.
    '@iconify-json/lucide',
  ],
  // Graphviz, a system program that only `pnpm graph` needs (see README.md).
  ignoreBinaries: ['dot'],
} satisfies KnipConfig
