-- Old versions, the 30-day trash, and copies that go live later (lib/versions.ts). One row per copy kept.
-- Owner's sign-off 2026-12-27: docs/plans/editor-like-wordpress.md.
-- Apply to LOCAL D1:   npx wrangler d1 execute safeharbours-jobs --local  --file=db/versions-schema.sql
-- Apply to REMOTE D1:  npx wrangler d1 execute safeharbours-jobs --remote --file=db/versions-schema.sql
-- (The same table also lives in db/content-schema.sql so a fresh DB gets it.)
-- To undo: DROP TABLE versions; nothing else depends on it.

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
