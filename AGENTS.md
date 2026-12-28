# Safe Harbours website: rules for coding agents

These are the rules specific to this repository. On the owner's workstation the
machine-wide rules in `~/.agents/AGENTS.md` apply as well, and the commands below
that start with `~/.agents/bin/` exist only there; elsewhere, run the plain
command (`npm test`, `npm run build`).

## What this is

- www.safeharbours.ca. **It is live** since 9 December 2026, when it replaced
  WordPress. The deployed database is the source of truth for content; the seed
  files in `web/db/` are an older copy for local work. A merge to `main` that
  touches `web/` reaches visitors within minutes.
- The repository is **public**. Keep staff names and email addresses, webhook
  addresses and anything secret out of code, docs, commits, issues and pull requests.

## Parts

| Part | Owns | May use |
|---|---|---|
| `web/` | The public pages, the editing console (`/admin`), the form endpoints. Database tables `content_blocks`, `articles`, `pages`, `redirects`, `settings`, `versions`; the `MEDIA` storage bucket. | Nothing else. |

There is one program and one D1 database (`safeharbours-jobs`; the name dates
from a retired job board, whose unused `postings` and `sync_meta` tables may
still be in it);
do not add another service without the owner's word.

Inside `web/src`: `pages/` reads the request and answers; `lib/` holds the business
steps and the queries; `components/` and `layouts/` draw. `lib/` never imports
from `pages/` or `components/`.

## Rules

- **Never push to `main`.** A push that touches `web/` deploys (when deploys are on). Work on a branch
  cut from `origin/main`, open one pull request, and merge only on the owner's word.
- **This is not a release-batch project.** There is no `candidate` branch. Build
  once at the end of the work, through `~/.agents/bin/heavy-run`.
- **Database structure changes need the owner's sign-off first**: any change to
  a table, column, index, constraint or anything else the machine-wide rule
  lists. Table definitions live in `web/db/*-schema.sql` and are applied by hand,
  never by a deploy.
- **`web/db/seed-remote.sh` deletes content** (every section of each seeded page,
  and every article) before inserting the seed set. Use `--local`. Never run it
  with `--remote` without the owner's word.
- **Section types live in one list**, `web/src/lib/blocks.ts`. To add one: add it
  to the list, add its component and its line in `components/BlockRenderer.astro`,
  and add it to a palette in `lib/pages.ts` so editors can pick it. Do not
  describe section types anywhere else. See `docs/cms.md`.
- **A read that feeds a save, a publish or an editor must report failure**
  (`getBlocksStrict`, `getPageStrict`, `getArticleStrict` and the `…ForEditing`
  readers, and the `…Strict` list and settings readers). An admin screen whose
  read fails answers with `notLoaded` (`lib/admin-load-error.ts`) instead of
  opening empty. Hold new and changed code to this. Two lenient reads are left
  in `/admin`: the "unpublished changes" label, and the pages that link boxes suggest.
- **The admin area has one sign-in gate**, in `src/middleware.ts`
  (`lib/admin-gate.ts`). A new admin page or endpoint still starts with its own
  `isAuthed` check; the gate is the backstop, not a reason to leave it out.
- **Run the tests** (`~/.agents/bin/heavy-run npm test` in `web/`) before a pull
  request. `lib/composer.test.ts` runs
  the real editor script; if you change `public/assets/composer.js` or
  `lib/blocks.ts`, it must still pass.
- **Check pages in a browser** when a change can affect how a page looks or how
  the editor behaves. On the owner's workstation use T3's preview tools: a
  headless browser started from the shell cannot load local pages there.
- `astro dev` and `astro preview` keep running in the background when started
  without a terminal. Stop them with `npx astro dev stop` / `npx astro preview stop`.
- The page look comes from the WordPress theme's CSS and JS under
  `web/public/assets/theme`. Body classes and class names in components are
  load-bearing: measure before and after when you touch them.
