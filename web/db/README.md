# CMS content & database (D1)

The site's editable content lives in **Cloudflare D1** (binding `DB`, database
`safeharbours-jobs`; the name dates from a retired job board). The public
pages **read** these tables on each render; only the editing console (`/admin` and
its `/api/admin/*` endpoints) **writes** them.

## Tables

| Table            | What it holds                                                        | Defined in |
| ---------------- | -------------------------------------------------------------------- | ---------- |
| `content_blocks` | Every fixed page's copy, as ordered typed sections. Looked up by `(page, slot, state)`. | `content-schema.sql` |
| `articles`       | Resource articles. One row per `(slug, state)`.                      | `content-schema.sql` |
| `settings`       | Site-wide key/values (tag ids, pixels, form conversions).            | `content-schema.sql` |
| `pages`          | Campaign pages. One row per `(slug, state)`.                         | `content-schema.sql`, `pages-schema.sql` |
| `versions`       | Old versions, the 30-day trash, and copies that go live later.       | `content-schema.sql`, `versions-schema.sql` |
| `redirects`      | Old address → new address.                                           | `content-schema.sql`, `redirects-schema.sql` |

(`pages`, `redirects` and `versions` are defined in two files; both use `CREATE TABLE IF NOT
EXISTS`, so applying either is safe. A deployed database may also still hold
`postings` and `sync_meta`, left by the retired SharePoint job sync. Nothing
reads them. Dropping them is a structure change and needs the owner's sign-off.)

**Draft / published model:** each section, article and campaign page exists as a
`published` row (live) and optionally a `draft` row (in-progress edit in the
admin). Publishing copies the draft over the published row. The public site
only ever reads `state='published'`.

## ⚠️ A fresh database renders blank pages

All page copy is in D1, not in the code. **A new environment has no content
until it is seeded** — every page would render empty. Seeding is a required
launch step, not an optional one.

## Seeding

```sh
db/seed-remote.sh --local    # the local development database
db/seed-remote.sh --remote   # the deployed database on Cloudflare
```

The script applies `content-schema.sql` (creates tables) then every
`db/seed-*.sql` in turn. The seed files hold the copy captured from the
WordPress site in 2026 and are **edited by hand**; the scripts that first
generated them were removed in December 2026.

**Re-running it deletes editors' work.** Use it on a fresh database, or when you
mean to reset content to the seed set:

- The schema uses `CREATE TABLE IF NOT EXISTS` / `INSERT OR IGNORE`, so that part
  is harmless.
- Each **page** seed deletes all of its own page's rows, drafts and published
  alike (`DELETE FROM content_blocks WHERE page='…'`; the Our Impact seed limits
  itself to that page's `main` slot), before inserting.
- `seed-articles.sql` does `DELETE FROM articles` before inserting.

The script has no default: it stops unless you pass `--local` or `--remote`.

## Seed coverage

| Seed file            | Page(s)                              |
| -------------------- | ------------------------------------ |
| `seed-home.sql`      | Home (`/`)                           |
| `seed-our-story.sql` | Our Story                            |
| `seed-about.sql`     | About Fostering                      |
| `seed-become.sql`    | Become a Foster Parent               |
| `seed-impact.sql`    | Our Impact                           |
| `seed-program.sql`   | Program Description                  |
| `seed-complaints.sql`| Complaints Process                   |
| `seed-book.sql`      | Book an Appointment                  |
| `seed-contact.sql`   | Contact Us                           |
| `seed-thank-you.sql` | Thank You (fostering)                |
| `seed-textpages.sql` | Privacy Policy + Terms & Conditions  |
| `seed-articles.sql`  | The 12 resource articles captured in June 2026 (the import below brings the rest) |
| `seed-job-pages.sql` | The WordPress job page, as an unpublished job page (a campaign page). Adds it only when no page has its address, so it never undoes an editor's work |

## Bringing the articles over from WordPress

`web/import/wordpress.ts` reads the live WordPress site's public interface (no
sign-in) and writes every resource article as a **draft**:

```bash
cd web
node import/wordpress.ts --out ../import-articles.sql     # fetches; downloads new pictures
npx wrangler d1 execute safeharbours-jobs --local --file=../import-articles.sql
```

- **Drafts only.** The published copy of an article changes when someone presses
  Publish in `/admin/articles`.
- **It replaces every article's draft, including changes made to that draft in
  the editing console.** Until go-live, WordPress is where articles are written:
  make changes in the console only after the last import.
- **What comes from WordPress:** title, text, date, picture, card summary (its
  first 20 words, as the site's own are), category, and the order on
  `/resources` (newest first; the newest is featured, as on the live site). The
  text goes through the editor's own cleaner (`sanitizeRich`) as the last step,
  so pasted styling is dropped and only what the editor allows is kept. Links to
  the WordPress site become links here; an article linked at the site's root
  moves to `/resources/<slug>`.
- **What is kept from here:** the related articles an editor already chose. An
  article with none gets the three newest others.
- **Pictures:** each article's picture is downloaded into
  `public/assets/uploads/<year>/<month>/` if it is not there yet, and must be
  committed. Pictures inside an article's text are not imported (the editor has
  no place for them); the import says so if it meets one.
- The import prints a warning for anything it reshaped or left out (a top
  heading, a call-out box, a wrapper, a picture, an address it can't serve). Read
  them.

Running it again downloads only new pictures and replaces the drafts (see
above). Run it once more just before go-live to pick up what was published since.
Pointing it at the deployed database (`--remote`) needs the owner's word.

## The live database

Live since 9 December 2026. The seed files hold a copy captured in June 2026, and
editors have changed the live content since. **Never seed or import into the
deployed database now**: both would replace what editors wrote.
