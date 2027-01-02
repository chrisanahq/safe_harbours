# The editing console — architecture & operations

A self-hosted editing console that lets non-technical staff run the site — edit
pages, launch campaign landing pages, manage redirects, configure analytics /
marketing pixels, and set per-form conversions — **without WordPress, without a
third-party CMS, and without a redeploy.** It uses the D1→SSR pattern
already in the repo.

> **Marketing/editor docs:** see [`marketing-guide.md`](marketing-guide.md)
> for the plain-language, task-oriented guide. This file is the engineering view.

> **Status:** live since 9 December 2026: what is published here is what visitors
> see. File paths below are under `web/src/`,
> except `db/…` and `public/…`, which are under `web/`.

## What an editor can do (`/admin`, behind Cloudflare Access)

| Area | Route | What it manages |
|---|---|---|
| Pages | `/admin`, `/admin/edit/<page>` | The fixed site pages, composed from typed blocks |
| Menu | `/admin/edit/menu` | The top menu and the footer's links |
| Campaign pages | `/admin/pages`, `/admin/pages/<slug>` | DB-driven landing pages (catch-all route). One with a "Job details and application form" section is a job page, at `/careers/<slug>` |
| Resources | `/admin/articles`, `/admin/articles/<slug>` | Blog/resource articles |
| Search & AI | `/admin/seo` | Site-wide SEO & AI-citation overview; live panel also inside each page & article editor |
| Redirects | `/admin/redirects` | Old→new same-origin redirects |
| Report a problem | the button in the top bar | Sends what an editor writes to the support desk (`lib/support-report.ts`), which answers by email. Hidden until `SUPPORT_DESK_URL` and `SUPPORT_DESK_KEY` are set |
| Settings | `/admin/settings` | Google tag IDs, marketing pixels, form conversions, the Claude model for “Suggest edits” and what it should know |

Pages, campaign pages and articles are **draft → publish**: edits autosave to a private `draft`; the public
site reads `published`; **Publish** copies draft→published and flushes the edge
cache. The editor previews the draft via `?preview=1` (authed-only).
Redirects and settings have no draft: a change there is live once saved. Visitors
can see an old setting for up to a minute, because saving one does not flush cached
pages. A redirect works, or stops, within 5 seconds (within a minute for a closed job or a
file's address, which don't show the "page not found" page): each running copy of the Worker
keeps its list for 60 seconds, but before it follows a redirect or answers "page not
found" it reads a list older than 5 seconds again (`lib/redirects.ts`). A page that
just moved can still show at its old address for up to a minute, from the cache.

## Storage (one D1 database, binding `DB` = `safeharbours-jobs`, + R2 `MEDIA`)

| Table | Holds | Schema |
|---|---|---|
| `settings` | key/value: `ga4_id`, `gtm_id`, `marketing_pixels` (JSON), `form_conversions` (JSON), `seo_meta` (JSON), `ai_review_model`, `ai_notes` (what Claude should know, one line each) | `db/content-schema.sql` |
| `content_blocks` | fixed-page blocks, one row per (page, slot, position, state) | `db/content-schema.sql` |
| `articles` | resource articles, one row per (slug, state) | `db/content-schema.sql` |
| `pages` | campaign/landing pages, one row per (slug, state); whole page (metadata + `blocks` JSON) in the row | `db/pages-schema.sql` |
| `versions` | old versions, the 30-day trash, and copies that go live later: one row per kept copy, with who made it and when | `db/versions-schema.sql` |
| `redirects` | `from_path` (unique) → `to_path` + status | `db/redirects-schema.sql` |

R2 (`MEDIA`) stores editor-uploaded images, resized in the Worker (`/api/admin/upload`),
and under `library/` an empty object per picture whose metadata holds its name and
description.

## How it's built

| Piece | File(s) |
|---|---|
| D1 reads and writes. Reads for the public pages never fail a page (they return nothing on an error); reads that feed a save, a publish or an admin screen report failure, and the screen does not open (`lib/admin-load-error.ts`); writes and deletes throw and the endpoint answers with an error. One lenient read is left on the admin side: the "unpublished changes" label | `lib/content.ts`, `lib/articles.ts`, `lib/landing-pages.ts`, `lib/redirects.ts` |
| Section types: the one list (fields, starting values, save-time cleaning) | `lib/blocks.ts` (tests: `lib/blocks.test.ts`) |
| Editable-pages registry | `lib/pages.ts` |
| Block render engine | `components/BlockRenderer.astro` + the per-kind components |
| Catch-all for campaign pages | `pages/[...slug].astro` |
| Job pages: the route, the job section, Current Openings, the application form and its endpoint | `pages/careers/[slug].astro`, `lib/job-pages.ts`, `components/JobApplication.astro`, `components/CareersOpenings.astro`, `lib/job-application.ts`, `pages/api/apply.ts` (FileDrop: `lib/filedrop.ts`) |
| The Careers and Resources pages: one fixed section each, which holds the page's own words and pictures | `components/Careers.astro`, `components/ResourcesIndex.astro`, `getSectionForView` in `lib/content.ts` (tests that draw both pages: `lib/page-wording.test.ts`) |
| Shared live-preview composer (both page editors) | `public/assets/composer.js` |
| The picture library: the "Choose a picture" window and the picture boxes (all three editors), and what is behind them | `public/assets/pictures.js` (tests: `lib/pictures-window.test.ts`), `lib/pictures.ts` (the store, where a picture is used, deleting; tests: `lib/pictures.test.ts`), `lib/picture.ts` (addresses and sizes), `pages/api/admin/pictures.ts` |
| Typing on the page itself, in the preview (all three editors) | `public/assets/edit-on-page.js` (tests: `lib/edit-on-page.test.ts`) |
| Saving, publishing, leaving and the preview frame (all three editors) | `public/assets/editor-save.js` (tests: `lib/editor-save.test.ts`). Saves run one at a time; leaving waits for them |
| Old versions, throwing a draft away, the trash, and "changed since you opened it" | `lib/versions.ts` (the table), `lib/history.ts` (what restoring and deleting mean; tests on a real SQLite: `lib/history.test.ts`), `components/OldVersions.astro`, `components/RecentlyDeleted.astro`, `public/assets/versions.js`, `pages/admin/versions/[id].astro` |
| Copy, Take offline, Change the address (the buttons beside "Suggest edits" and "Old versions") | `lib/page-actions.ts` (tests on a real SQLite: `lib/page-actions.test.ts`), `components/PageActions.astro`, `public/assets/page-actions.js`, `pages/api/admin/page-actions.ts` |
| Publishing: the one way anything goes live, for a click and for a time that has come | `lib/publish.ts` |
| "Publish later" | `lib/later.ts` (tests on a real SQLite: `lib/later.test.ts`), `components/EditorHead.astro` (the top of all three editors), `public/assets/page-actions.js` (tests: `lib/publish-later-box.test.ts`), `pages/api/admin/later.ts`; the look on a visit is in `middleware.ts` |
| The formatted text box | `lib/rich-text-client.ts` (Lexical; undo, links, dividing lines), `lib/word-paste.ts` |
| Admin shell / editors | `layouts/AdminLayout.astro`, `pages/admin/**` |
| Search & AI evaluation and structured data | `lib/seo-check.ts`, `lib/seo-meta.ts`, `lib/main-page-meta.ts`, `lib/seo-audit.ts`, `lib/structured-data.ts`, `components/SeoPanel.astro`, `lib/seo-panel-client.ts`, `styles/seo-status.css`, `pages/admin/seo/index.astro`, `pages/api/admin/seo.ts` |
| “Suggest edits”: Claude's new wording for a page, as tracked changes to accept, change or discard (rules: [plans/suggest-edits.md](plans/suggest-edits.md)) | `lib/ai-edits.ts`, `lib/ai-talk.ts`, `lib/ai-notes.ts`, `lib/ai-context.ts`, `lib/ai-models.ts`, `pages/api/admin/seo/{ai-edits,ai-talk,ai-notes,ai-models}.ts`, `components/PageActions.astro` (the button), `lib/suggest-texts.ts`, `lib/suggest-edits-client.ts`, `styles/suggest-edits.css` (tests: `lib/ai-edits.test.ts`, `lib/suggest-texts.test.ts`, `lib/suggest-edits-client.test.ts`) |
| Write endpoints | `pages/api/admin/{blocks,publish,settings,seo,seo/ai-edits,seo/ai-talk,seo/ai-notes,upload,pages,pages/publish,redirects,articles,articles/publish,versions,page-actions,later}.ts` (plus `login.ts` and `logout.ts` for the local password sign-in) |
| Tag / pixel / conversion injection | `layouts/ThemeLayout.astro` |
| Consent gating | `components/ConsentBanner.astro` (Google Consent Mode v2 + a `sh-consent-granted` event) |
| Edge cache + flush | `middleware.ts`, `lib/cache.ts`, `lib/cache-key.ts` |
| Auth | `lib/admin.ts` (Cloudflare Access JWT; the password works only while Access is not configured). `middleware.ts` asks `lib/admin-gate.ts` which requests need sign-in, judged on the path as the router decoded it and on the route that matched, and refuses the rest before any admin page or endpoint runs; each of those also checks for itself |

### Security model (important)

Every editor-authored value that is **rendered or injected** is validated — the
strict format check *is* the XSS control, so the managers are **preset-only** (an
ID or a path, never a raw `<script>` or HTML field). Validation runs both at write
time (reject) and at inject time (drop), so a bad value can't reach the page even
if it predates the check.

| Value | Validator | Why |
|---|---|---|
| `ga4_id` / `gtm_id` | `lib/tag-ids.ts` | injected raw into an inline `<script>` |
| Marketing pixel IDs | `lib/pixel-ids.ts` | per-vendor ID format |
| Form event names | `lib/form-conversions.ts` | GA4 event-name rules |
| Redirect source and target | `lib/redirect-target.ts` (`readRedirectInput`) | **an allow-list:** plain ASCII path segments (letters, digits, `-_.~`) between single slashes, no `.`/`..` parts. The source may not be one of the site's own addresses or a fixed redirect in `public/_redirects` (one shared list, `lib/reserved-slugs.ts`), a main page, or an address where a page, article or open job is live: the redirect would hide it (`livePageAt`); the target may not be a fixed redirect's source, and its `?query`/`#fragment` holds printable ASCII without spaces. Stored exactly as checked, so one address has one spelling. The `Location` header goes through `locationFor`, which refuses anything that would leave the site. **Never `lib/sanitize.sanitizeUrl`, which allows any host → open redirect** |
| Thank-you URL | `lib/redirect-target.ts` (`isSameOriginTarget`) | same-site path only |
| Campaign slug | `lib/reserved-slugs.ts` | one part (no slash inside), stored as `normalizeSlug` returns it; can't shadow app routes / assets / redirects |
| Block bodies | `lib/blocks.ts` → `cleanBlocks` (+ `lib/sanitize.ts`) | field by field, from the one list of section types: a value identical to what the page already stores is kept exactly, a changed value is cleaned by its kind (text, formatted text, link, picture, choice), and a save that cannot be read is refused |

### Old versions and the trash

- **Kept:** every publish (the last 50 of each page or article), every draft that
  is replaced or thrown away (the last 10), and everything deleted (30 days).
  The first publish also keeps what was live before. A deleted item's old versions
  go to the trash with it, and come back or are emptied with it, so a new page at
  the same address starts with none.
- **Putting back** only ever writes the draft. An article keeps its present place
  on the Resources page, and a campaign page its "hide from search engines".
- **Publishing never depends on it:** without the `versions` table a publish goes
  through and logs an error. Deleting does depend on it, and refuses.
- **Two people on one page:** a save sends `base`, the stamp of what its editor last
  saw (`currentStamp`). If the page has been saved, published, thrown away or
  deleted elsewhere since, the save is refused (409). Each save also carries a mark
  of its own, stored after the time in a draft's `updated_at`, so an editor whose
  answer got lost is not told that someone else was there. A write that changes a row
  without saving it anew (a move, a link that follows one) gives it a new mark and
  leaves its time (`RESTAMP`).
- **At the same moment:** what a change is decided on is read before it is written. So
  putting back, throwing a draft away, deleting, taking offline and changing the address
  start their batch with a write that fails if the page was changed in between
  (`ifUnchanged`). Then nothing is changed, and the person is told.

### Publish later

An editor picks a day and a half hour, in Ontario time (owner, 2026-12-28: "Yes, build it").
Main pages, the menu, campaign pages and articles all have it.

- **What goes live is what was there when the time was picked.** The draft is copied into a
  row of `versions` whose `kind` is `waiting`; its `reason` is when it goes live, in UTC. Later
  changes stay in the draft ("They wait"), because the editors save while someone types.
  "Use what's here now" swaps the copy for the present draft and keeps the time.
- **There is no timer.** A visit to a public page makes the Worker look for what is due, at
  most once a minute per copy of the Worker and without keeping the visitor waiting
  (`lookForDue`). Opening an editor or a list looks too. So a page is live within a minute or
  two of its time while the site has visitors. With none it is late, and the next visit puts
  it right without having seen it.
- **Once, and never after a change of mind.** The publish is one batch that starts with a write
  that fails unless the copy still waits exactly as it was read (`onlyIfWaiting`). Two visits
  at once, a cancel, a new time or a move in between: the whole batch is undone.
- **Publishing by hand, taking offline and deleting cancel it** (in the same batch), and the
  editor says so. If the waiting text differs from the draft or from what is published
  instead, it is kept as an old version (`dropWaiting`), as it is after "Don't publish it"
  and "Use what's here now". Changing the address takes it along, with the links to that address in a
  waiting menu and in waiting "related" lists. Throwing the draft away does not cancel it.
- **One that can't go live stays,** and is tried again at each look. The list says that it is
  late, and its editor also why, for example a redirect at its address.
- **Featuring another article** clears the flag on what waits of the article that is featured
  now, so it doesn't take the place back. One that waits to become featured still will.
- **A picture in a waiting copy can't be deleted** from the library.

### Copy, take offline, change the address

Campaign pages and articles have all three; a main page can only be copied (owner,
2026-12-28), and the menu, Careers and Resources not even that. What is on screen is saved first
(`shWholePage` in `editor-save.js`), and each change is one batch.

- **Copy** makes a draft of what the editor sees. A main page becomes a campaign page,
  hidden from search. Sections a campaign page can't add come along and can be edited.
  The theme styles some pages in ways of their own, so each section of the copy
  notes which page it was (`look`, a layout setting), and the copy is drawn with that page's
  settings (`campaignLook` in `lib/blocks.ts`).
- **Take offline** removes the published row and leaves a draft, and keeps what was live
  as an old version. Refused for a form's thank-you page.
- **Change the address** renames the rows and the old versions, and takes along what
  leads to the page: older redirects (so there is never a chain), the menu, thank-you
  pages and other articles' "related" lists. The old address gets a permanent redirect
  if the page was ever live. Links inside texts are left alone: the redirect carries them.
  A menu or thank-you address that an editor's own redirect leads elsewhere stays too.
- **A redirect always wins over a page.** So a page is not made, brought back, moved to
  or published at an address that has one, now or later (`hiddenBy` in `lib/history.ts`).
- **A visitor's query** (`?gclid=…`) goes along with a redirect that has none of its own.
  An editor's own preview (`?preview=1`) is never redirected.

Write endpoints follow one pattern: validate input → `try/catch` the D1/R2 write →
`console.error` + a friendly error JSON. A write never throws uncaught.

### Editing on the page

The preview is the page's draft. Each time it loads, the editor pairs what a
component marks with `data-cms-block`, `data-cms-item` and `data-cms-field` with the
form's cards, list items and boxes (`matchPage` in `composer.js`):

- **A line of plain text** (`plain`, `text`) is made editable there. What is typed is
  put in its box in the form, which saves it as if it was typed there.
- **Formatted text** (`rich`) is edited in its box only: a click opens the box with
  the cursor at the same word.
- **While “Suggest edits” is open** the page only shows the marks: nothing can be typed on it
  (`freeze` in `lib/suggest-edits-client.ts`), or the marks would be saved with the words.
- A new component needs only those marks. A text with a `data-cms-field` must be
  drawn exactly as stored, with nothing added inside the element.
- While a section that was added, moved or removed is still being saved, the page
  shown is out of date. It is paired again once it has been redrawn.

### Pictures

- **One address is all that is stored.** Every size of a picture can be worked out from
  it (`lib/picture.ts`): `/media/uploads/<id>-<width>.jpg` for an upload,
  `/assets/uploads/…` for a file of the site. A section keeps the picture as JSON with
  its sizes and description, a background as `url('…')`, an article only the address.
- **The library** lists every upload and every picture the site came with
  (`data/site-pictures.ts`). A description written there is offered the next time the
  picture is used; each use keeps its own.
- **Deleting** is for uploads only, and refused while a page, campaign page or article
  uses the picture, live, in a draft or waiting to go live. Old versions and the trash do not stop it: the
  window says how many would have a gap.
- **Some sections show a picture until another is chosen** (`shows` in `lib/blocks.ts`,
  `STANDARD_PICTURES` in `lib/picture.ts`). "Missing" shows it; an empty picture is a
  choice, and shows none.
- **In article text** a picture is `<figure><img></figure>`, from this site only
  (`sanitizeArticle`). `withPictures` adds its sizes when the page is drawn. It goes
  below the paragraph or list step the cursor is in and never cuts a text in two
  (`lib/rich-text-picture.ts`). Text in sections holds no pictures.

### The menu

- The top menu and the footer's links are one section of the fixed page `menu`
  (`lib/menu.ts`, `lib/pages.ts`), so they have a draft, Publish and old versions like
  any page. Publishing does not flush every page: each shows the new menu within the
  60 seconds it may be kept.
- An item is words and a link, and may sit under the item above it (one level). It
  moves along with that item, and becomes an item of its own when that one is removed.
  The theme draws the last top item as the yellow button. The social links are in
  `data/nav.ts`.
- An item that leads to a campaign page or article that isn't live is left out, with
  what sits under it (`offlineAmong`). A link to an older address of the page counts too:
  redirects are followed first, from a list at most 5 seconds old.
- `/admin/menu-preview` is what the editor's preview shows, drawn 1200 px wide and
  shrunk to fit, because the menu folds away on anything narrower.

### Pages that start from the words in the code

A page whose words were once in the code starts from them until it is first published
(`lib/starting-blocks.ts`): the site and the editor read the same thing, nothing has to
be written to the database, and the first publish keeps it as an old version. Visitors
also get it if the database can't be read.

### Section types live in one list

`lib/blocks.ts` lists every section type: its name, the fields an editor can
change and what each holds, and what a new section starts with. The editor
script (`public/assets/composer.js`) receives that list from the admin pages and
draws its forms from it; the save endpoints clean with it; `lib/pages.ts` takes
its `BlockKind` type from it. To add a section type: add it to the list, add its
component and its line in `components/BlockRenderer.astro`, and add it to a
palette in `lib/pages.ts`. `npm test` fails if a type has no renderer or uses a
field kind the editor script cannot draw, and `lib/composer.test.ts` runs the real
editor script over every seeded page to check that an unedited page is saved back
exactly as stored.

Saving follows these rules (`cleanBlocks`, with the editor script for rule 4):

1. A field whose value is identical to what the page already stores (draft or
   published) is kept exactly. Re-saving a page cannot change content nobody touched.
2. A field an editor changed is cleaned by its kind. A link typed short
   (`example.org`, `contact-us`) is completed; one that can't be used is left out,
   and the save's `notes` tell the editor which.
3. A value that is not one of the type's fields (a background, a variant class)
   is a layout setting: it is kept only while it matches what is stored, or what
   a new section starts with. It can never be introduced by a save.

4. A field the section never had stays missing unless an editor touches it. The
   editor form tracks this, per section and per list item (`data-absent` in
   `composer.js`): it shows such a field as an empty box or unticked switch but
   does not send it back until it is changed. Sections render a missing value
   their own way (a banner without `shorten` is narrow), so "missing" is content
   too. The server does not guess: whatever the form sends is a choice.
5. A section this code cannot interpret (an unknown type, or data it cannot
   read) is kept only if it is exactly what is stored; the editor shows it
   locked. Anything else of that sort refuses the whole save.

Reads that feed a save, a publish or the editor itself report failure instead of
returning "nothing" (`getBlocksStrict`, `getPageStrict`, `getArticleStrict`); the
lenient versions the public pages use are thin wrappers around them. A failed
read therefore refuses the save, stops the publish, or keeps the editor from
opening, and can never be mistaken for an empty page. Publish answers "There is
no draft to publish" rather than success when there is none, and the editor does
not publish if the save before it failed.

Articles follow the same idea: text identical to what is stored is kept exactly,
and the editor only reports a change when the content changed (clicking into a
field is not an edit).

**Careers and Resources** are pages with a single fixed section (`single` in
`lib/pages.ts`), so an editor changes words and pictures but can't lose the job
list, the articles, the search or the sign-up form: the components always draw
those. Until the first publish the words come from `lib/starting-blocks.ts`. A
stored section that can't be read counts as none, so the page still opens. `part`
on a field puts a heading above it in a long form like these.

`richSection` ("Custom section") remains only so an older database row still
renders. It is locked in the editor and no longer seeded: the four that existed
became `columnLists`, `reasonsBanner` and `introBand`.

### Edge caching & "live on publish"

Public pages are SSR (`prerender = false`) and read from D1, so an `/admin` edit is
live the moment it's published — no redeploy. The middleware edge-caches the
`200 text/html` responses (`s-maxage=60`, per data centre) so a warm hit costs no
render and no D1 read; **publish flushes** the affected path
(`lib/cache.ts` → `flushPublicPages`). The cache key is built by `lib/cache-key.ts`
(shared by the middleware and the flush so they can't drift) and strips tracking
params so campaign URLs share one entry. See `web/README.md` → *Edge caching* for
the perf/cost trade.

## Run it locally

```bash
cd web
cp .dev.vars.example .dev.vars          # set ADMIN_TOKEN to anything (local password path)
# apply schema + seed to the LOCAL D1 (does not touch production):
npx wrangler d1 execute safeharbours-jobs --local --file=db/content-schema.sql
npx wrangler d1 execute safeharbours-jobs --local --file=db/pages-schema.sql
npx wrangler d1 execute safeharbours-jobs --local --file=db/redirects-schema.sql
db/seed-remote.sh --local               # seed the page content (deletes local drafts)
npm run dev                             # auth + D1 (use astro preview for the edge Cache API)
```

Sign in at `/admin` with your `ADMIN_TOKEN` (locally). Production uses Cloudflare
Access, with a Microsoft work account or an emailed code (owner, 2026-12-28: keep both);
who may come in is the Access rule "Website editors", by email address. Once both Access settings
(`CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`) are present the password is refused,
at sign-in and on every request, even if an `ADMIN_TOKEN` secret is still set.
With neither Access nor a password configured, nobody can sign in. The password
cookie holds the password itself and does not expire before the browser closes,
so treat the password as a stopgap for local work, not as production sign-in.

## Deploying changes

- **Worker code** deploys on a push to `main` that changes `web/` (`.github/workflows/deploy.yml`),
  which reaches visitors within minutes.
- **New D1 tables/columns are NOT applied by CI** — apply the migration to
  production manually (additive `CREATE TABLE IF NOT EXISTS`, so it's idempotent
  and won't touch existing data):

  ```bash
  cd web && npx wrangler d1 execute safeharbours-jobs --remote --file=db/<schema>.sql
  ```

  Read the remote schema first (`SELECT name FROM sqlite_master WHERE type='table'`)
  to see what's needed. Settings keys (`marketing_pixels`, `form_conversions`)
  auto-create on first save, so they need no migration.

## What's deliberately NOT built

- **A/B testing.** At this traffic the binding constraint is statistical power, not
  tooling, and a variant-keyed edge cache adds correctness risk for little near-term
  value. Use two campaign pages and compare them in Google Analytics by the page each
  form was sent from (event names are per kind of form, not per page). Revisit when traffic justifies the formal framework.
- **Campaign pages in the main nav.** They're standalone + out-of-nav by default
  (`in_nav` column exists but isn't wired into navigation yet).
