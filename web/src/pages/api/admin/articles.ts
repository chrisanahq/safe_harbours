import type { APIRoute } from 'astro';
import { editorOf, isAuthed } from '../../../lib/admin';
import { articleStatement, saveArticleDraft, getArticleStrict, firstIndexOrder, uniqueSlug, slugify, type Article } from '../../../lib/articles';
import { clearSeoMetaKeyStatement } from '../../../lib/content';
import { requireDb } from '../../../lib/db';
import { sanitizeArticle, toPlainText, sanitizeUrl } from '../../../lib/sanitize';
import { changedElsewhere, deleteItem, newStamp } from '../../../lib/history';
import { flushItem } from '../../../lib/cache';
import { todayInOrg } from '../../../lib/dates';
import { json, str } from '../../../lib/json-response';

// Article authoring writes. The admin editor posts JSON (same-origin, so safe
// from cross-site forms). Everything is sanitized per field before it touches D1.
export const prerender = false;

/**
 * `storedBodies`: the article text already stored (draft and published). The
 * editor re-sends the text on every save; when it matches what is stored it is
 * kept exactly, so changing a title or a date cannot alter the article itself.
 * Changed text is cleaned to the allowlist.
 */
function cleanArticle(slug: string, raw: Record<string, unknown>, storedBodies: string[]): Article {
  const body = str(raw.body);
  const related = Array.isArray(raw.related) ? raw.related.filter((x): x is string => typeof x === 'string') : [];
  const io = raw.indexOrder;
  const order = typeof io === 'number' ? io : io === null || io === undefined || io === '' ? null : Number(io);
  return {
    slug,
    title: toPlainText(str(raw.title)),
    heroImage: sanitizeUrl(str(raw.heroImage)),
    thumbnail: sanitizeUrl(str(raw.thumbnail)),
    excerpt: toPlainText(str(raw.excerpt)),
    author: toPlainText(str(raw.author)) || 'Safe Harbours',
    date: new Date(str(raw.date) || todayInOrg()),
    category: toPlainText(str(raw.category)),
    related,
    indexOrder: order !== null && Number.isNaN(order) ? null : order,
    featured: raw.featured === true,
    body: storedBodies.includes(body) ? body : sanitizeArticle(body),
  };
}

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json({ ok: false, error: 'Invalid JSON' }, 400);
  }
  if (typeof raw !== 'object' || raw === null) return json({ ok: false, error: 'Invalid JSON' }, 400);
  const payload: Record<string, unknown> = raw as Record<string, unknown>;
  const action = str(payload.action);

  if (action === 'create') {
    const title = toPlainText(str(payload.title)) || 'Untitled article';
    // Today in Ontario, not in UTC: after 7 or 8 in the evening UTC is already tomorrow.
    const today = todayInOrg();
    try {
      const slug = await uniqueSlug(slugify(title));
      // First in the list, as a new post is in WordPress. Left blank, a published
      // article would not be on the Resources page at all.
      const indexOrder = await firstIndexOrder();
      const fresh: Article = {
        slug,
        title,
        heroImage: '',
        thumbnail: '',
        excerpt: '',
        author: 'Safe Harbours',
        date: new Date(today),
        category: '',
        related: [],
        indexOrder,
        featured: false,
        body: '<p></p>',
      };
      // Clear any stale focus phrase left behind by a previously deleted article at this slug.
      await requireDb().batch([articleStatement('draft', fresh), clearSeoMetaKeyStatement('article', slug)]);
      return json({ ok: true, slug });
    } catch (err) {
      console.error('admin/articles: create failed', err);
      return json({ ok: false, error: 'Could not create the article. Please try again.' }, 500);
    }
  }

  if (action === 'save') {
    const slug = str(payload.slug);
    if (!slug) return json({ ok: false, error: 'Missing slug' }, 400);
    const base = newStamp(payload.saveId);
    try {
      const changed = await changedElsewhere('article', slug, payload);
      if (changed) return json({ ok: false, error: changed }, 409);
      // Strict reads: if the stored text cannot be read the save is refused, rather
      // than cleaning an untouched article as if it were new.
      const [draft, published] = await Promise.all([getArticleStrict(slug, 'draft'), getArticleStrict(slug, 'published')]);
      const storedBodies = [draft?.body, published?.body].filter((b): b is string => typeof b === 'string');
      await saveArticleDraft(cleanArticle(slug, payload, storedBodies), base);
    } catch (err) {
      console.error('admin/articles: save failed', err);
      return json({ ok: false, error: 'Could not save. Please try again.' }, 500);
    }
    return json({ ok: true, base });
  }

  if (action === 'delete') {
    const slug = str(payload.slug);
    if (!slug) return json({ ok: false, error: 'Missing slug' }, 400);
    try {
      const outcome = await deleteItem('article', slug, await editorOf(request));
      if (!outcome.ok) return json(outcome, 409);
      await flushItem(new URL(request.url).origin, 'article', slug);
    } catch (err) {
      console.error('admin/articles: delete failed', err);
      return json({ ok: false, error: 'Could not delete. Please try again.' }, 500);
    }
    return json({ ok: true });
  }

  return json({ ok: false, error: 'Unknown action' }, 400);
};
