// Default search title and description for each fixed main page, combining the
// page's built-in title (seo-meta.ts) with the mirrored WordPress metadata
// (_mirror/<key>.meta.json). Shared by ThemeLayout, the main-page editor, and
// the /admin/seo overview so what editors see matches what visitors receive.
import { site } from '../data/site';
import { getSeoEntry, MAIN_PAGE_DEFAULTS, SITE_DESC, type SeoMetaMap } from './seo-meta';

interface MirrorMeta {
  title?: string;
  description?: string;
}

const mirrorMetas = import.meta.glob('../../_mirror/*.meta.json', { import: 'default', eager: true }) as Record<string, MirrorMeta>;

/** The built-in fallback title and description for a fixed main page (before any /admin override). */
export function mainPageFallback(pageKey: string): { title: string; description: string; noindex: boolean } {
  const def = Object.hasOwn(MAIN_PAGE_DEFAULTS, pageKey) ? MAIN_PAGE_DEFAULTS[pageKey] : undefined;
  const mirror = mirrorMetas[`../../_mirror/${pageKey}.meta.json`];
  const title = def?.title ?? mirror?.title ?? site.name;
  // Only a page with its own _mirror/<pageKey>.meta.json inherits that description;
  // pages like `our-impact` have none and must not copy `our-story`'s description.
  const description = (mirror?.description ?? '').trim();
  return { title, description, noindex: def?.noindex === true };
}

/** The effective title and description visitors see for a main page, given `seo_meta`. */
export function resolvedMainPageMeta(
  pageKey: string,
  seoMeta: SeoMetaMap,
): {
  title: string;
  description: string;
  usingSiteFallbackDesc: boolean;
  defaultTitle: string;
  defaultDescription: string;
  customTitle: string;
  customDescription: string;
  focusPhrase: string;
  noindex: boolean;
} {
  const fallback = mainPageFallback(pageKey);
  const custom = getSeoEntry(seoMeta, 'page', pageKey);
  const customTitle = custom.title ?? '';
  const customDescription = custom.description ?? '';
  const rawDesc = customDescription || fallback.description;
  return {
    title: customTitle || fallback.title,
    description: rawDesc || SITE_DESC,
    usingSiteFallbackDesc: rawDesc === '',
    defaultTitle: fallback.title,
    defaultDescription: fallback.description,
    customTitle,
    customDescription,
    focusPhrase: custom.focusPhrase ?? '',
    noindex: fallback.noindex,
  };
}
