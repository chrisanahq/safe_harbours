// The one way a main page, a campaign page or an article gets onto the live site:
// someone clicks Publish, or the time they picked has come (lib/later.ts). Nothing
// reaches visitors any other way. A copy of what goes live is kept (lib/versions.ts).
import type { Article } from './articles';
import { orgWords } from './dates';
import { requireDb } from './db';
import { hiddenBy, no, readItem, storeStatements, type Outcome, type Snapshot } from './history';
import { invalidatePageCache } from './landing-pages';
import { dropWaiting, isWaiting, keepFirstStatement, keepStatements, listWaiting, publishKeeping, waitingToBeFeatured, type ItemKind } from './versions';

/**
 * Put a copy live, all or nothing. What was to go live later no longer does: an older
 * text must not replace a newer one. `first`: writes that go before the others, to stop
 * them all (onlyIfWaiting). The caller flushes the cache (lib/cache.ts flushItem).
 */
export async function publishCopy(kind: ItemKind, item: string, copy: Snapshot, by: string, first: D1PreparedStatement[] = []): Promise<Outcome> {
  const hidden = await hiddenBy(kind, item, copy.body);
  if (hidden) return no(`Not published. ${hidden}`);
  const { live } = await readItem(kind, item);
  // One article is featured at a time. The flag is cleared on the others' drafts as well,
  // and on what waits of the one that is featured now: left there, it would take the place
  // back the next time one is published. One that waits to become featured still will, so
  // it keeps the flag, in its draft too.
  const takesPlace = kind === 'article' && (copy.body as Article).featured;
  const willTakeIt = takesPlace ? await waitingToBeFeatured() : '[]';
  await publishKeeping(
    [
      ...first,
      ...(live ? [await keepFirstStatement({ kind, item, ...live })] : []),
      ...dropWaiting(kind, item, copy.body, by),
      ...keepStatements({ kind, item, reason: 'published', ...copy, by }),
      ...(takesPlace
        ? [requireDb().prepare(`UPDATE versions SET body = json_set(body, '$.featured', json('false')) WHERE ${isWaiting('article')}
             AND item IN (SELECT 'article/' || slug FROM articles WHERE state = 'published' AND featured = 1 AND slug != ?)`).bind(item)]
        : []),
    ],
    [
      ...storeStatements('published', kind, item, copy.body),
      ...(takesPlace ? [requireDb().prepare('UPDATE articles SET featured = 0 WHERE slug != ? AND featured = 1 AND slug NOT IN (SELECT value FROM json_each(?))').bind(item, willTakeIt)] : []),
    ],
  );
  if (kind === 'campaign') invalidatePageCache(item);
  return { ok: true, item };
}

/**
 * Publish the draft. A failed read throws, and with no draft nothing is published, so
 * neither can ever replace the live page with nothing. `cancelled`: when something else was
 * to go live, in words. The editor may have been opened before that time was picked.
 */
export async function publishDraft(kind: ItemKind, item: string, by: string): Promise<Outcome & { cancelled?: string }> {
  const [{ draft }, waiting] = await Promise.all([readItem(kind, item), listWaiting()]);
  if (!draft) return no('There is no draft to publish.');
  const outcome = await publishCopy(kind, item, draft, by);
  const due = waiting.find((w) => w.kind === kind && w.item === item)?.due;
  return outcome.ok && due ? { ...outcome, cancelled: orgWords(new Date(due)) } : outcome;
}
