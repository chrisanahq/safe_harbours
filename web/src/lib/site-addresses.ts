// The pages an editor may want to link to, offered in the link boxes. Only a
// help while typing: any other address can still be typed.
import { requireDb } from './db';
import { EDITABLE_PAGES } from './pages';

export interface SiteAddress { path: string; name: string }

/** The fixed pages, then the live campaign pages and articles. When those can't be read, the fixed pages alone. */
export async function siteAddresses(): Promise<SiteAddress[]> {
  const fixed = EDITABLE_PAGES.filter((p) => !p.preview).map((p) => ({ path: p.path, name: p.name }));
  try {
    const { results } = await requireDb()
      .prepare(
        `SELECT '/' || slug AS path, title AS name FROM pages WHERE state = 'published'
         UNION ALL SELECT '/resources/' || slug, title FROM articles WHERE state = 'published' ORDER BY name`,
      )
      .all<SiteAddress>();
    return [...fixed, ...results];
  } catch (err) {
    console.error('site-addresses: could not list the pages', err);
    return fixed;
  }
}
