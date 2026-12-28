/// <reference types="vitest/config" />
// Unit tests for the modules in src/lib, the middleware, and the import tool. Modules that read
// the Worker's settings get a stand-in for `cloudflare:workers`
// (test/cloudflare-workers.ts). Run with `npm test`. Astro's own Vite settings, so
// that a test can draw a page (lib/page-wording.test.ts).
import { fileURLToPath } from 'node:url';
import { getViteConfig } from 'astro/config';

export default getViteConfig(
  {
    resolve: {
      alias: { 'cloudflare:workers': fileURLToPath(new URL('./test/cloudflare-workers.ts', import.meta.url)) },
    },
    test: {
      include: ['src/**/*.test.ts', 'import/**/*.test.ts'],
      environment: 'node',
    },
  },
  { configFile: false }, // without the Cloudflare adapter, which starts a Worker of its own
);
