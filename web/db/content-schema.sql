-- Storage for the editable content (binding: DB): settings, the fixed pages'
-- sections, articles, campaign pages and redirects. The public site READS these
-- tables on each render; only the /admin routes WRITE them.

-- Site-wide key/value settings (Google tag ids, etc.). Edited in /admin.
CREATE TABLE IF NOT EXISTS settings (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL DEFAULT ''
);

-- Editable content blocks, grouped by (page, slot) and ordered by `position`.
-- `kind` selects how the block renders: heading | text | html.
CREATE TABLE IF NOT EXISTS content_blocks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  page       TEXT NOT NULL,                 -- e.g. "our-story"
  slot       TEXT NOT NULL,                 -- e.g. "top"
  kind       TEXT NOT NULL DEFAULT 'text',  -- heading | text | html | hero | zigzag
  body       TEXT NOT NULL DEFAULT '',
  position   INTEGER NOT NULL DEFAULT 0,
  state      TEXT NOT NULL DEFAULT 'published', -- 'published' (live) | 'draft' (editing)
  updated_at TEXT NOT NULL DEFAULT ''       -- ISO datetime of last write
);

CREATE INDEX IF NOT EXISTS idx_blocks_slot ON content_blocks(page, slot, state, position);

-- Resource articles. One row per (slug, state): a published row is live, a draft
-- row is in-progress editing (same draft/published model as content_blocks).
-- Authored from /admin/articles; read by /resources + /resources/[slug] in SSR.
CREATE TABLE IF NOT EXISTS articles (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  slug        TEXT NOT NULL,
  state       TEXT NOT NULL DEFAULT 'published', -- 'published' (live) | 'draft' (editing)
  title       TEXT NOT NULL DEFAULT '',
  hero_image  TEXT NOT NULL DEFAULT '',
  thumbnail   TEXT NOT NULL DEFAULT '',
  excerpt     TEXT NOT NULL DEFAULT '',
  author      TEXT NOT NULL DEFAULT 'Safe Harbours',
  date        TEXT NOT NULL DEFAULT '',           -- ISO date (yyyy-mm-dd)
  category    TEXT NOT NULL DEFAULT '',
  related     TEXT NOT NULL DEFAULT '[]',         -- JSON array of slugs
  index_order INTEGER,                            -- position on /resources (null = off-index)
  featured    INTEGER NOT NULL DEFAULT 0,         -- 0/1: the index "Featured Post"
  body        TEXT NOT NULL DEFAULT '',           -- article HTML
  updated_at  TEXT NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_articles_slug_state ON articles(slug, state);
CREATE INDEX IF NOT EXISTS idx_articles_state ON articles(state, index_order);

-- DB-driven campaign / landing pages. Same draft/published model as articles:
-- one row per (slug, state). The whole page lives in the row — `blocks` is a JSON
-- array of {kind, body} rendered through the existing block engine (BlockRenderer)
-- by the catch-all route src/pages/[...slug].astro. Authored from /admin/pages.
-- New pages default to noindex + out-of-nav so a half-built campaign page can't
-- leak into search or the site nav before it's ready.
CREATE TABLE IF NOT EXISTS pages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  slug        TEXT NOT NULL,
  state       TEXT NOT NULL DEFAULT 'published',  -- 'published' (live) | 'draft' (editing)
  title       TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  blocks      TEXT NOT NULL DEFAULT '[]',         -- JSON array of {kind, body}
  noindex     INTEGER NOT NULL DEFAULT 1,         -- 1 = emit <meta robots noindex>
  in_nav      INTEGER NOT NULL DEFAULT 0,         -- 1 = eligible for site nav (not wired yet)
  updated_at  TEXT NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_pages_slug_state ON pages(slug, state);
CREATE INDEX IF NOT EXISTS idx_pages_state ON pages(state);

-- DB-driven redirects, applied in the middleware before the cache lookup so a
-- retired/moved URL 301s straight from the edge. `from_path` is a normalised
-- same-origin path (leading slash, no trailing slash); `to_path` is validated
-- same-origin at write time (NOT via lib/sanitize.sanitizeUrl, which allows any
-- external host → open redirect). Cycles are rejected at write time.
CREATE TABLE IF NOT EXISTS redirects (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  from_path  TEXT NOT NULL UNIQUE,
  to_path    TEXT NOT NULL,
  status     INTEGER NOT NULL DEFAULT 301,  -- 301 (permanent) | 302 (temporary)
  updated_at TEXT NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_redirects_from ON redirects(from_path);

-- Old versions of pages and articles, the 30-day trash, and copies that go live later.
-- Written when something is published, restored or deleted, or a time is picked; read in
-- /admin, and about once a minute on a visit to see what is due (lib/versions.ts).
CREATE TABLE IF NOT EXISTS versions (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  kind    TEXT NOT NULL,             -- 'page' (a fixed page) | 'campaign' | 'article' | 'waiting' (to go live later)
  item    TEXT NOT NULL,             -- the page's key, or the slug; for 'waiting' its kind too: 'article/my-article'
  reason  TEXT NOT NULL,             -- 'published' | 'draft' (kept before it was replaced) | 'deleted' (the trash); for 'waiting' when it goes live (ISO, UTC)
  title   TEXT NOT NULL DEFAULT '',
  body    TEXT NOT NULL,             -- JSON: the whole page or article as it was
  made_at TEXT NOT NULL,             -- ISO datetime
  made_by TEXT NOT NULL DEFAULT ''   -- the editor's sign-in email ('' before this existed, or with the local password)
);

CREATE INDEX IF NOT EXISTS idx_versions_item ON versions(kind, item, reason, id);

-- Seed the known setting keys (empty = not configured). Page content is seeded
-- separately, by the db/seed-*.sql files (see db/README.md).
INSERT OR IGNORE INTO settings (k, v) VALUES ('ga4_id', ''), ('gtm_id', ''), ('marketing_pixels', '{}'), ('form_conversions', '{}');
