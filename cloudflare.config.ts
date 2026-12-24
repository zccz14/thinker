import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'thinker',
    entrypoint: './src/index.ts',
    compatibilityDate: '2026-10-25',
    compatibilityFlags: ['nodejs_compat'],

    observability: {
      logs: {
        enabled: true,
        invocationLogs: false,
      },
    },

    assets: {
      runWorkerFirst: ['/api/*', '/.well-known/*'],
      notFoundHandling: 'single-page-application',
    },

    domains: ['thinker.ntnl.io'],

    env: {
      DB: bindings.d1({
        id: '526c32cf-e1b0-4c98-a00f-5854323944c0',
        name: 'thinker',
      }),
      ASSETS: bindings.assets(),

      PUBLIC_ORIGIN: bindings.text('https://thinker.ntnl.io'),
      NORM_BASE_URL: bindings.text(process.env.NORM_BASE_URL?.trim() || 'https://norm.ntnl.io'),

      // Reproducible build attestation injected at CI release time.
      ATTEST_COMMIT: bindings.text(process.env.ATTEST_COMMIT?.trim() || ''),
      ATTEST_SOURCE_SHA256: bindings.text(process.env.ATTEST_SOURCE_SHA256?.trim() || ''),
      ATTEST_ASSETS_SHA256: bindings.text(process.env.ATTEST_ASSETS_SHA256?.trim() || ''),
      ATTEST_BUILT_AT: bindings.text(process.env.ATTEST_BUILT_AT?.trim() || ''),
      ATTEST_RUN_URL: bindings.text(process.env.ATTEST_RUN_URL?.trim() || ''),
    },
  },
});
