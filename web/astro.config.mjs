// @ts-check
import { defineConfig, passthroughImageService } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';

// Every route sets `prerender = false`: pages are rendered by the Worker on each
// request from the database (and cached at the edge by src/middleware.ts), so an
// edit in /admin is live on publish with no rebuild. `output: 'static'` below is
// only Astro's default for a route that does not say; none relies on it.
export default defineConfig({
  site: 'https://www.safeharbours.ca',
  // Keep the component examples out of the deployed router and the CMS namespace.
  integrations: [{
    name: 'local-style-guide',
    hooks: {
      'astro:config:setup'({ command, injectRoute }) {
        if (command === 'dev') {
          injectRoute({
            pattern: '/design-system',
            entrypoint: new URL('./src/design/StyleGuide.astro', import.meta.url),
            prerender: false,
          });
        }
      },
    },
  }],
  output: 'static',
  trailingSlash: 'never',
  // Emit flat files (/our-story.html, not /our-story/index.html) so Cloudflare
  // serves no-slash URLs with a 200 instead of 308-redirecting to a trailing
  // slash — keeps the served URL matching our no-slash canonicals.
  build: { format: 'file' },
  // Astro 7 changed the default to 'jsx' (React-style whitespace rules), which
  // drops whitespace that spans a line break between elements in `.astro`
  // templates. `true` keeps Astro 6's lossless compression, so the built pages
  // stay as they were. It has no effect on content rendered with `set:html`.
  compressHTML: true,
  // imageService 'compile' transforms images at build time for prerendered
  // routes instead of using a runtime Cloudflare Images binding. Combined with
  // passthroughImageService below, this avoids requiring an IMAGES binding on
  // the Worker.
  adapter: cloudflare({ imageService: 'compile' }),
  // The sitemap is served live from D1 by src/pages/sitemap.xml.ts, NOT the
  // @astrojs/sitemap integration: that integration only sees build-time routes
  // and would miss every page and article served from the database (and go
  // stale on publish).
  // Images are served as-is from public/assets/ (with pre-made sizes beside
  // them), so no build-time image transformation is needed.
  image: { service: passthroughImageService() },
  prefetch: { prefetchAll: true },
  // The site does not use Astro sessions. Turning them off keeps the Cloudflare
  // adapter from adding a SESSION storage binding that would have to exist at
  // deploy time, and leaves the session code out of the Worker.
  session: false,
});
