# Safe Harbours

A rebuild of the website for **Safe Harbours Family Treatment Homes**, an Ontario
treatment foster care agency, as an [Astro 7](https://astro.build) app for
Cloudflare Workers.

**This site is live** at https://www.safeharbours.ca since 9 December 2026, when it
replaced the original WordPress site. Its content lives in the deployed database
and is changed in the editing console; the seed files here are an older copy, for
local work only. How the switch was made, and the way back while WordPress is
kept (until about 8 January 2027), is in
[`docs/plans/wordpress-migration.md`](./docs/plans/wordpress-migration.md).

## What is in here

| Folder | What it is |
|---|---|
| [`web/`](./web) | The site: public pages rendered on demand from a database (Cloudflare D1), an editing console at `/admin`, and the contact and newsletter endpoints. |
| [`docs/`](./docs) | Guides and plans (below). |

## Documentation

- **[`web/README.md`](./web/README.md)** — how the site is put together. Start here.
- **[`docs/cms.md`](./docs/cms.md)** — the editing console: storage, the list of section types, how saving and publishing work.
- **[`docs/marketing-guide.md`](./docs/marketing-guide.md)** — the plain-language guide for people who edit the site.
- **[`docs/plans/`](./docs/plans)** — design records with the owner's decisions.
- **[`docs/archive/`](./docs/archive)** — finished or abandoned plans, kept for history. Not current.
- **[`AGENTS.md`](./AGENTS.md)** — working rules for coding agents in this repository.

## Quick start

```bash
cd web
npm ci --ignore-scripts
cp .dev.vars.example .dev.vars      # set ADMIN_TOKEN to anything for local sign-in
db/seed-remote.sh --local           # table definitions + sample content, local database only
npm run dev                         # http://localhost:4321  (admin at /admin)
npm test                            # unit tests
```

`web/db/README.md` explains the seed script. Without the seed step the pages render
without their content.

## Deploys

A push to `main` that changes `web/` runs `.github/workflows/deploy.yml`, which
builds and runs `wrangler deploy`. **Deploys are
on:** a merge to `main` that changes `web/` reaches visitors within minutes.
