// Unit tests for the modules in src/lib, the middleware, and the import tool. Modules
// that read the Worker's settings get a stand-in for `cloudflare:workers`
// (test/cloudflare-workers.ts); `astro:middleware` is Astro's own module by its real
// name. Run with `npm test`.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      'cloudflare:workers': fileURLToPath(new URL('./test/cloudflare-workers.ts', import.meta.url)),
      'astro:middleware': 'astro/virtual-modules/middleware.js',
    },
  },
  test: {
    include: ['src/**/*.test.ts', 'import/**/*.test.ts'],
    environment: 'node',
  },
});
