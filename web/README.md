# Safe Harbours website (`web/`)

An [Astro 7](https://astro.build) app that runs as a **Cloudflare Worker**: public
pages rendered on demand from a database, an editing console at `/admin`, and the
contact and newsletter endpoints.

> **Live** at https://www.safeharbours.ca since 9 December 2026. The deployed database is
> the source of truth for content, not the seed files here. A merge to `main` that
> changes `web/` deploys (see Deploy, below).

- **The editing console:** [`../docs/cms.md`](../docs/cms.md) (engineering) and
  [`../docs/marketing-guide.md`](../docs/marketing-guide.md) (for editors).
- **Rules for coding agents:** [`../AGENTS.md`](../AGENTS.md).

---

## 1. Where this came from

The site was first copied from WordPress page by page, then moved in two steps:
the page chrome became Astro components, and the page bodies became **sections
stored in the database** that an editor can change. What is left of the copy:

- **The look.** The WordPress theme's CSS and JS are self-hosted under
  `public/assets/theme/` (with the Gravity Forms stylesheets under
  `public/assets/plugins/`). Components use the theme's class names, and each
  page carries the theme's body class. Those are load-bearing.
- **Per-page settings** in `_mirror/<name>.meta.json`: meta description, body
  class, stylesheet list.

Everything else under `_mirror/`, the markdown copies of the articles and the
one-off conversion scripts were removed in December 2026.

## 2. Tech stack

- **Astro 7** with **`@astrojs/cloudflare` 14** (a Worker plus static assets).
- **Cloudflare D1** (binding `DB`, database `safeharbours-jobs`) for content,
  settings and redirects; **R2** (binding `MEDIA`) for images
  editors upload.
- **Lexical** for the rich-text boxes in the editing console; **xss** to clean
  what editors save; **jose** to check Cloudflare Access sign-in tokens.
- **Resend** for email and newsletter contacts; **Cloudflare Turnstile** against spam.
- **vitest** (with jsdom) for unit tests.

## 3. Project layout

```
web/
├── astro.config.mjs        every page opts out of prerendering; see §4
├── wrangler.jsonc          the DB and MEDIA bindings
├── _mirror/                per-page settings (§1)
├── db/                     table definitions, seed content, seed script (db/README.md)
├── import/                 brings the articles over from WordPress as drafts (db/README.md)
├── public/
│   ├── assets/theme/       the WordPress theme's CSS/JS/images
│   ├── assets/plugins/, assets/includes/   stylesheets the theme's pages load
│   ├── assets/uploads/     images, with pre-made AVIF/WebP sizes
│   ├── assets/composer.js  the page editor's script (plain JS, not bundled)
│   ├── assets/forms.js     the public forms' script
│   ├── assets/a11y-overrides.css   our own CSS, loaded last
│   ├── _headers, _redirects, robots.txt
└── src/
    ├── pages/              routes: public pages, admin/, api/, media/, sitemap.xml.ts, llms.txt.ts
    ├── layouts/            ThemeLayout (public shell), AdminLayout
    ├── components/         BlockRenderer + one component per section type; chrome
    ├── lib/                the business steps and the database queries
    ├── data/               nav.ts, site.ts, image-variants.ts
    └── middleware.ts       redirects + edge caching
```

## 4. How a page renders

Every route sets `prerender = false`: pages are rendered by the Worker on each
request (and then cached at the edge, §7).

1. A page file (for example `src/pages/about-fostering.astro`) reads its ordered
   list of **sections** from D1 with `getBlocksForView(page, slot, preview)`.
   The public site reads the `published` copy; `?preview=1` (signed-in only)
   reads the `draft`.
2. It hands each one to `components/BlockRenderer.astro`, which picks the
   component for its type (`hero`, `banner`, `faqs`, `columnLists`, …).
3. `layouts/ThemeLayout.astro` wraps the result in the page shell: `<head>`,
   header, footer, tags and the consent banner. Its `name` prop selects the
   `_mirror/<name>.meta.json` settings.

Exceptions: `careers.astro` and `resources.astro` (one fixed section each, drawn
with the openings or the articles in it; `../docs/cms.md`), `resources/[slug].astro`
(an article from the `articles` table; it shows its author, reading time and a "Contents" list,
`lib/article-contents.ts`), `[...slug].astro` and `careers/[slug].astro`
(campaign and job pages from the `pages` table), `feed.ts`, `sitemap.xml.ts`
and `llms.txt.ts` (the articles as an RSS feed at `/feed`, the sitemap, and the
guide for AI agents; each reads D1 and hands the rows to `lib/feed.ts`,
`lib/sitemap.ts` or `lib/llms-txt.ts`, which write the file and are tested) and `404.astro` (the "page not found" page; the page routes
send a person there with `Astro.rewrite('/404')`, and `lib/not-found.ts` keeps
bots probing for files on a plain answer).

**A fresh database renders pages without their content.** Almost all page copy is
in D1 (the menu and the Careers and Resources pages start from the words in
`lib/starting-blocks.ts`, and a few fixed pieces of page furniture are in code); see `db/README.md` for seeding.

The section types are listed once, in `src/lib/blocks.ts`. `../docs/cms.md` explains
the list and how saving and publishing use it.

## 5. Forms & the newsletter

Five forms share one client script (the job form sends its file as a whole form; the others send JSON):

| Form | Lives in | Posts to |
|---|---|---|
| Contact | `ContactHero.astro` (tags itself `Website contact` via `data-role`) | `/api/contact` |
| Foster-parent enquiry | `HeroForm.astro` (`data-role="Recruitment: Foster Parents"`) | `/api/contact` |
| Newsletter (footer, every page) | `SiteFooter.astro` | `/api/subscribe` |
| Resources sign-up | `ResourcesIndex.astro` | `/api/subscribe` |
| Job application, with the résumé (on each job page) | `JobApplication.astro` (`data-role="Job application"`, sent as a whole form with its file) | `/api/apply` |

The job form is shown, and `/api/apply` answers, only once FileDrop takes job
applications (`FILEDROP_JOB_APPLICATIONS=on`, below); until then a job page says
to email a résumé. See section 10.

### Client side — `public/assets/forms.js`
Loaded by `ThemeLayout` on every page. It's **generic** (no per-form config):

1. **Turnstile:** finds every `.cf-turnstile` widget, sets its `data-sitekey` to
   `window.__TS_KEY` (injected by `ThemeLayout` from `PUBLIC_TURNSTILE_SITE_KEY`),
   then loads the Turnstile API, which auto-renders the widgets and injects each
   form's hidden `cf-turnstile-response` input. With no key the widget is not
   loaded and a submit says the form is unavailable.
2. **Binding `form.sh-form`:** each form declares its target via
   `data-endpoint` (`/api/contact` or `/api/subscribe`), its success message via
   `data-success`, and uses **semantic field names** (`first`, `last`, `email`,
   `phone`, `msg`, `name`, `city`). The script validates required fields +
   email/phone formats (driven by the `required` attribute and field type/name),
   formats the phone as you type, POSTs JSON, and shows inline field errors or an
   inline success state. It also tells password managers to ignore the fields
   (`data-1p-ignore` etc.) and gives autoplay videos a scroll-to-play loader.
3. **Honeypot:** a hidden field named `company` (newsletter) / `hp` (contact).
   Real users leave it empty.

### Server side — `src/pages/api/contact.ts` and `subscribe.ts`
Both are `prerender = false` (run on the Worker), read env via
`import { env } from 'cloudflare:workers'`, and follow the same gate:

1. **Honeypot** filled → silently return `{ ok: true }` (pretend success).
2. **Verify Turnstile** (`src/lib/turnstile.ts`) — POST the `token` +
   `TURNSTILE_SECRET_KEY` to `siteverify`. Fail → `400 "Verification failed…"`.
   No secret set on a deployed site → `503`, the form is refused.
3. **Read and validate** (`src/lib/form.ts`): every field is read as text and cut
   to a length (`textField`, `oneLine`); then `isValidEmail`, `isValidPhone`
   (10-digit NANP).
4. **Act:**
   - **Contact:** render a branded HTML email (`src/lib/email.ts` `renderEmail()`)
     and send it through Resend (`src/lib/resend.ts`) to `CONTACT_TO`
     (default `info@safeharbours.ca`), `reply_to` the sender, subject prefixed
     with the inquiry category. The foster-parent form's city and its four
     screening answers are in the email. **At the same time, whether or not the
     email goes,** a copy goes to FileDrop in the background (`src/lib/filedrop.ts`,
     the format in `src/lib/enquiry.ts`): `enquiry.foster_parent` for the
     foster-parent form, `enquiry.contact` for the others. It is off until
     `FILEDROP_CONNECTION_CODE` is set. FileDrop's 5xx answers and network failures
     are retried with the same id (it files each id once); if FileDrop never
     takes it, an alert with the enquiry goes to `ALERT_TO` (or `CONTACT_TO`).
     A screening answer of "yes" turns nobody away (owner, 2026-12-08).
   - **Subscribe:** `POST https://api.resend.com/contacts` to add the subscriber
     to the account's Resend Contacts (upsert by email; records a `source`
     property — "Newsletter (footer)" vs "Resources sign-up"). **If that fails**,
     it falls back to emailing the team so no signup is lost.

### Turnstile keypair — the easy thing to get wrong
The **site key** (`PUBLIC_TURNSTILE_SITE_KEY`, baked into the build) and the
**secret key** (`TURNSTILE_SECRET_KEY`, a Worker secret) **must be the pair from
the same Turnstile widget**, and that widget's **Hostname Management must include
`www.safeharbours.ca`** (and any other hostname the site is served from). If the
keys are from different widgets, or the hostname isn't listed, the widget won't
render / tokens won't validate and forms silently fail. (Note: Turnstile blocks
automated browsers by design — test form submission as a real human, not headless.)

### Secrets/vars the forms need
- **Worker secrets:** `RESEND_TOKEN` (the endpoints also accept it under the name
  `RESEND_API_KEY`), `TURNSTILE_SECRET_KEY`, optional
  `CONTACT_TO` / `CONTACT_FROM`. For the copy to FileDrop: `FILEDROP_URL`
  (FileDrop's address, no path) and `FILEDROP_CONNECTION_CODE` (the `web_…`
  connection code a FileDrop administrator makes in Settings › Website
  Connections for the Safe Harbours agency; it alone tells FileDrop whose enquiry
  it is, and revoking it there stops the copies),
  optional `ALERT_TO`. For job applications: `HR_TO` (where they go, with the
  résumé; unset, `CONTACT_TO`) and `FILEDROP_JOB_APPLICATIONS=on`, set only once
  FileDrop's job applicants are live (before that FileDrop refuses every
  application, so the form stays hidden).
- **Build-time value** (a GitHub Actions secret): `PUBLIC_TURNSTILE_SITE_KEY`.
- In `npm run dev` with no secrets, endpoints return `{ ok: true, dev: true }`
  without sending, and Turnstile uses Cloudflare's always-pass test pair.
- **A deployed site without the keys refuses its forms.** The test pair is used
  in local development only. A build without `PUBLIC_TURNSTILE_SITE_KEY` shows no
  widget and the forms say they are unavailable; a Worker without
  `TURNSTILE_SECRET_KEY` answers `503`. Set both before any cutover.

## 6. Images

- `astro.config.mjs` uses `passthroughImageService()`: Astro does not transform images.
- Images copied from WordPress are under `public/assets/uploads/` (two more are
  under `public/assets/theme/img/`). The photos and PNGs have pre-made AVIF and
  WebP sizes beside them (`<name>-<width>.avif|webp`); the SVGs do not need any. The list
  of sizes per image is `src/data/image-variants.ts`; `src/lib/picture.ts`
  (`bgImageSet`) uses it to build CSS `image-set()` backgrounds. The script that
  made these was removed with the other one-off tools; the files and the list
  are now static. Not every size is requested by the current pages; the spare
  ones were kept (about 3.8 MB), since content is to be re-imported anyway.
- Images an editor uploads go to R2 through `/api/admin/upload`, are resized in
  the Worker, and are served from `/media/<key>`.

## 7. Redirects, headers & edge caching

- **`public/_redirects`** — Cloudflare static-asset redirects. **Only RELATIVE
  URLs are allowed here** (Workers limitation), so it holds path aliases
  (`/blog` → `/resources`) and old WordPress asset paths
  (`/wp-content/uploads/*` → `/assets/uploads/:splat`). Page slugs match the old
  WP paths 1:1, so no content-URL redirects are needed.
- **Apex → www** is a cross-host redirect, which `_redirects` can't do — it's a
  **Cloudflare zone Redirect Rule** (configured in the dashboard, not in the repo).
- **`public/_headers`** — cache headers for static assets: `immutable` (1 year)
  for `/_astro/*` (content-hashed bundles) and `/assets/uploads/*`; shorter for
  theme CSS/JS. `_headers` only applies to **static** assets, not Worker-rendered
  responses — those are handled in middleware (below).

### Edge caching (`src/middleware.ts`)

Public pages are server-rendered on demand and read their copy from D1.
Cloudflare does **not** cache Worker-generated responses automatically, so the
middleware caches them itself with the **Cache API** (`caches.default`):

- On a public `GET`, it serves a stored copy if present, otherwise renders and
  stores the `200 text/html` response for **`s-maxage=60`** (per data centre).
  Repeat hits are served from the edge with **no D1 read**.
- **Never cached:** `/admin` and `/api` (`private, no-store`), `/media` (caches
  itself), anything with a `Set-Cookie`, and — importantly — **any request from
  a signed-in editor**. The admin preview loads the public URL with `?preview=1`
  to render the *draft*, so caching it would both show editors stale drafts and
  leak unpublished drafts to the public. The sign-in is verified, and only when a
  sign-in cookie (`sh_admin` or Access's `CF_Authorization`) is present: a
  made-up cookie, or `?preview` from someone not signed in, gets the cached
  published page like any other visit.
- **Sent with every page and endpoint** (`middleware.ts`):
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`,
  `Referrer-Policy: strict-origin-when-cross-origin`. There is no
  Content-Security-Policy yet; the pages use inline scripts and Tag Manager, so
  one needs its own piece of work.
- A cached hit must be **copied into a fresh `Response`** before returning —
  Cache API responses have immutable headers (see Gotchas, below).
- An **`x-edge-cache: HIT|MISS`** header is added so caching is observable
  (`cf-cache-status` is *not* emitted for Cache API hits).

**Flush on publish** (`src/lib/cache.ts`): publishing a page or an article, or
deleting an article or a campaign page, calls `flushPublicPages()`, which does a per-data-centre
`caches.default.delete()` for the affected URLs and, if `CF_PURGE_TOKEN` +
`CF_ZONE_ID` are set as Worker secrets, a global Cloudflare purge-by-URL. Without
the token, global staleness is bounded by the 60 s TTL.

> **Zone setting:** Cloudflare's **Browser Cache TTL** (Caching → Configuration) is
> "4 hours" on this zone, and a page read back from the Cache API carries it
> (`max-age=14400`). The middleware therefore sets its own `Cache-Control` on a hit
> as well as on a miss, so a publish reaches returning visitors. **"Respect
> Existing Headers"** is still the better setting, if someone is in the dashboard.

## 8. CSS

### Design system

Run `npm run dev` in `web/` and open [/design-system](http://localhost:4321/design-system)
to inspect colours, type and spacing and try the components with a keyboard.
Astro adds this route only during development. The examples need no database
and send no enquiries.

- [PRODUCT.md](../PRODUCT.md) describes visitors and their needs.
  [DESIGN.md](../DESIGN.md) documents the palette, type, sizing and components.
- [tokens.css](src/styles/tokens.css) supplies the CSS custom properties on
  public pages and in the console. Cached public pages are refreshed when
  these tokens, the theme CSS or the overrides change. Use role pairs such as `--sh-action` and
  `--sh-on-action` together. Keep editor-specific statuses in `AdminLayout`.
- Reuse [ActionLink](src/components/ActionLink.astro) for navigation styled as
  an action and [TextField](src/components/TextField.astro) inside `.sh-form`.
  Add new examples to [StyleGuide](src/design/StyleGuide.astro).
- When a token changes, update its documentation and the Impeccable panel
  data in `.impeccable/design.json`. Review the examples before running
  `impeccable design-sidecar stamp` from the repository root. Run `npm test`
  in `web/` to check references, brand colours and rendered components.
- The project Codex hooks use the Impeccable skill under `~/.agents/skills`
  when installed. The commands here use `impeccable` as shorthand for
  `~/.agents/skills/impeccable/scripts/impeccable`. Run `impeccable hooks on`
  locally for setup and restart the session. Approve the hooks in `/hooks`
  if prompted. Check with
  `impeccable hooks status` and `impeccable doctor`. Keep local consent private.

### Existing styles

- **`public/assets/theme/build/app.css`** — the WordPress theme CSS (Foundation
  plus the theme), already stripped of rules the captured pages did not use. Do
  not strip it again: content in the database can use classes that appear
  nowhere in the source.
  The article rules (contents list, author and reading time, author card) and
  the "page not found" rules were synced from the live theme in December 2026,
  with the three-quarter column the article layout needs.
- **`public/assets/a11y-overrides.css`** — our hand-authored CSS, loaded last.
- **`src/styles/wp-inline-head.html`** — the WordPress inline `<head>` CSS.
- **Linting:** `npm run lint:css` (stylelint) covers the public stylesheets, `a11y-overrides.css` and the
  `<style>` blocks in `.astro` files, except the files listed in
  `.stylelintignore`. It does not cover `src/styles/admin-editor.css`.

## 9. Local development, tests, build, deploy

### Local
```bash
cd web
npm ci --ignore-scripts
cp .dev.vars.example .dev.vars   # set ADMIN_TOKEN to anything
db/seed-remote.sh --local        # local database only; deletes local drafts
npm run dev                      # http://localhost:4321, admin at /admin
```
Started by a coding agent, `astro dev` detaches and keeps running in the
background; a script can ask for the same with `astro dev --background`. Stop it
with `npx astro dev stop`.

### Checks
```bash
npm test          # unit tests (vitest); includes a run of the real editor script
npm run lint      # astro check + eslint + stylelint
npm run build
npx wrangler deploy --config dist/server/wrangler.json --dry-run   # bundles, uploads nothing
```

### Deploy
A push to `main` that changes anything under `web/` (or the workflow file itself)
runs `.github/workflows/deploy.yml`: `npm ci --ignore-scripts`,
`npm run build`, `npx wrangler deploy --config dist/server/wrangler.json`.

- **On** since the go-live of 9 December 2026: a merge reaches visitors within minutes.
- **GitHub Actions secrets:** `CLOUDFLARE_API_TOKEN` (Workers Scripts: Edit),
  `CLOUDFLARE_ACCOUNT_ID`, `PUBLIC_TURNSTILE_SITE_KEY`.
- **In the Cloudflare dashboard, store every setting as type Secret, never Text.** A
  deploy erases a Text one, and its log is public (`.github/hide-values.sed` hides the
  values there).
- **Worker secrets** (`npx wrangler secret put …`): `RESEND_TOKEN`,
  `TURNSTILE_SECRET_KEY`; optional `CONTACT_TO`, `CONTACT_FROM`; for the copy of
  each enquiry to FileDrop `FILEDROP_URL` and `FILEDROP_CONNECTION_CODE` (set both, or
  neither: a code without an address sends an alert on every enquiry), optional
  `ALERT_TO`; for job applications `HR_TO` and, once FileDrop's job applicants
  are live, `FILEDROP_JOB_APPLICATIONS=on`; for “Suggest edits” `ANTHROPIC_API_KEY`; for “Report a problem” in the editing console `SUPPORT_DESK_URL` and `SUPPORT_DESK_KEY` (`src/lib/support-report.ts`; the button shows once both are set); for the editing console `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`; optional `CF_PURGE_TOKEN`
  and `CF_ZONE_ID` for a global cache purge on publish. Leave `ADMIN_TOKEN` unset
  in production: it is the local sign-in password. (It is refused once both
  Access settings are present, but a Worker with the password and without Access
  is protected by that password alone.)
- **Table definitions are not applied by a deploy.** See `db/README.md`.
- `web/package.json` pins `wrangler` to the version `@cloudflare/vite-plugin`
  uses; bump the two together.

## 10. Careers

`/careers` is one section whose words and pictures editors change
(`components/Careers.astro`), around a "Current openings" block
(`components/CareersOpenings.astro`) that lists the open job pages, newest
first, or, with none open, asks people to email a résumé.

By default a **job page** is a campaign page with a "Job details and application form"
section (`jobApplication`; `lib/job-pages.ts`, `components/JobApplication.astro`).
It lives at `/careers/<address>` (`pages/careers/[slug].astro`; its plain
`/<address>` redirects there), lists itself under Current Openings until its
closing day, and gives Google its `JobPosting` details. The form posts to
`/api/apply`: HR gets an email with the résumé attached, and FileDrop gets the
application and then the résumé (`lib/filedrop.ts`, FileDrop's plan for job
applicants, section 11). The WordPress job page is seeded as an unpublished
draft (`db/seed-job-pages.sql`).

### Publishing jobs from FileDrop

1. In FileDrop, open Job Applicants → Job Postings for the connected agency.
   Publish and check each current role before switching. Keep the address
   `child-and-youth-worker`, list Hamilton, Grimsby and Stoney Creek, and
   choose Hamilton for the commute. For older imports, correct the existing
   qualification bullet in the editor to require commuting to Hamilton.
   Transfer the towns, hours and schedule into the job details, verify pay
   and employment, and remove the separate “The job at a glance” list. Confirm hours, pay and the deadline with HR.
2. Check that the existing website connection can read `GET /api/website/jobs`.
   Set `FILEDROP_JOB_POSTINGS=on` on the website server. The public pages use
   only that feed, retaining public copy for up to 30 seconds per worker. While FileDrop is
   paused for a release or can't be reached, they show the last list it gave, for up to a day
   (`lib/last-jobs.ts`), and a job page offers email instead of the form. The connection code stays on the server. Never put it in
   browser code. Application delivery still has its own switch.
3. Verify the openings list and the job link. Check that a draft stays private
   and a closed posting disappears. Before emailing or forwarding a résumé,
   the server checks again. A closed position returns 410 and a link to other
   openings. That check never uses the kept list: an outage returns 503 and allows a retry.
4. To switch back, first reconcile the published campaign pages with HR so
   closed ads stay closed. Then unset `FILEDROP_JOB_POSTINGS`.

#### Matching the Child and Youth Worker page

The [example posting](test/child-and-youth-worker.ts) contains the public
copy for each FileDrop field. Use the youth work questions and enter pay in
dollars ($24 to $25 hourly). FileDrop supplies the posting date. Confirm the
vacancy choice with HR. The website puts that statement first automatically,
so leave it out of **About this role**.

- **About this role** uses one paragraph per line. Wrap a phrase in
  `**` for bold text, as in `Applying takes **about 10 minutes**.`
  This works in paragraphs, bullets and answers. Questions use plain text.
- **Responsibilities** and **Qualifications** each take one bullet per
  line. Keep the bullets together. In Qualifications, leave a blank line after the last bullet.
  The lines that follow appear as paragraphs for notes such as First Aid
  or background checks.
- **Additional information and disclosures** keeps ordinary lines visible
  as bullets. For expandable answers, put a question and its answer on
  consecutive lines, starting with `Q: ` and `A: ` respectively. Keep each
  answer on one line. Other lines appear above the questions so disclosures
  stay visible. For example,

  ```text
  Q: Can I work part-time?
  A: Yes. We offer both full-time and part-time positions.
  ```

The FileDrop preview shows the plain text. Check the formatted website
page before switching. The page supplies its own Apply now link and form.

The site used to show a job board copied from SharePoint lists by a separate
Worker (`jobs-sync/`). Those lists are gone, and the Worker, its deploy workflow
and the board's pages were removed in December 2026.

## 11. Gotchas

- **No `node:fs` at render time.** Anything read from disk must be inlined at
  build (`import.meta.glob`, `?raw`) or kept in a data file.
- **Theme class names and body classes are load-bearing.** Measure before and
  after when you touch them.
- **Turnstile:** the site key and the secret must be a pair from the same widget (§5).
- **Cache API responses have immutable headers, and the runtime enforces it but
  local development does not.** Returning a `caches.default.match()` response
  directly throws "Can't modify immutable headers" the moment a header is set
  downstream: a production-only failure that passes lint, build and `astro dev`.
  Always copy a cached response into a new `Response` first (see
  `src/middleware.ts`).
- **Seeding deletes.** The articles seed deletes every article, and each page's seed file deletes that page's rows, drafts
  included, before inserting. Never run it against a database editors have worked in.
