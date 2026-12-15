// The site has one source at a time. In feed mode a missing job must never
// resurrect an older campaign with the same address.
import { escapeUTF8 } from 'entities';
import { EMPLOYMENT_TYPES, cleanDate } from './blocks';
import { todayInOrg } from './dates';
import { oneLine } from './form';
import { fetchJobFeed } from './filedrop';
import { isClosed, JOB_KIND, jobOf, type JobSection } from './job-pages';
import { getPageStrict, listPublishedJobPages, type Page } from './landing-pages';
import { isRecord } from './plain-object';
import { isSlugSegment, isValidCampaignSlug } from './reserved-slugs';
import { workerSetting } from './worker-env';

export const usesJobFeed = () => workerSetting('FILEDROP_JOB_POSTINGS').toLowerCase() === 'on';

// FileDrop sends plain text, including the multiline copy. Only markup made
// here may reach a rich section or the structured job description.
function lines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => escapeUTF8(line.trim())).filter(Boolean);
}

function posting(row: unknown): Page {
  if (!isRecord(row) || typeof row.slug !== 'string' || !isSlugSegment(row.slug)
    || typeof row.posted !== 'string' || !cleanDate(row.posted)
    || !(row.closes === null || (typeof row.closes === 'string' && cleanDate(row.closes)))
    || !isRecord(row.advert)) throw new Error('Invalid posting');
  const ad = row.advert;
  if (typeof ad.title !== 'string' || !ad.title.trim() || typeof ad.intro !== 'string'
    || typeof ad.commute !== 'string' || !ad.commute.trim() || !Array.isArray(ad.locations)
    || !ad.locations.every((v) => typeof v === 'string' && v.trim()) || !ad.locations.includes(ad.commute)
    || typeof ad.employment !== 'string' || !EMPLOYMENT_TYPES.some(([v]) => v === ad.employment)
    || typeof ad.hours !== 'string' || typeof ad.schedule !== 'string'
    || typeof ad.duties !== 'string' || typeof ad.requirements !== 'string' || typeof ad.additional !== 'string'
    || typeof ad.payFrom !== 'number' || !Number.isSafeInteger(ad.payFrom) || ad.payFrom <= 0
    || typeof ad.payTo !== 'number' || !Number.isSafeInteger(ad.payTo) || ad.payTo < ad.payFrom
    || (ad.payPer !== 'HOUR' && ad.payPer !== 'YEAR') || typeof ad.youthWork !== 'boolean'
    || typeof ad.vacancy !== 'boolean') throw new Error('Invalid job details');
  const job: JobSection = {
    title: ad.title, intro: lines(ad.intro).map((line) => `<p>${line}</p>`).join(''),
    city: ad.commute, locations: ad.locations as string[], employment: ad.employment,
    hours: ad.hours, schedule: ad.schedule, general: !ad.youthWork, vacancy: ad.vacancy,
    payFrom: (ad.payFrom / 100).toFixed(2), payTo: (ad.payTo / 100).toFixed(2),
    payPer: ad.payPer, posted: row.posted, closes: row.closes ?? '',
  };
  const sections = [
    ['What you’ll do', ad.duties],
    ['What you’ll need', ad.requirements],
    ['Additional information', ad.additional],
  ].filter(([, text]) => text.trim()).map(([heading, text]) => ({
    kind: 'textBlock', body: JSON.stringify({ heading, body: '<ul>' + lines(text).map((s) => `<li>${s}</li>`).join('') + '</ul>' }),
  }));
  return {
    slug: row.slug, title: ad.title + ' | Safe Harbours', description: oneLine(ad.intro, 160),
    noindex: false, inNav: false, blocks: [{ kind: JOB_KIND, body: JSON.stringify(job) }, ...sections],
  };
}

// Cache only validated public copy, scoped to one connection. No cross-request
// promises or request objects. The submission check always bypasses this cache.
let recent: { url: string; connection: string; until: number; pages: Page[] } | undefined;

export async function jobPages(requestedSlug?: string, fresh = false): Promise<Page[]> {
  if (!usesJobFeed()) return listPublishedJobPages();
  const url = workerSetting('FILEDROP_URL');
  const connection = workerSetting('FILEDROP_CONNECTION_CODE');
  if (!fresh && recent && recent.url === url && recent.connection === connection && recent.until > Date.now()) {
    return recent.pages;
  }
  if (!fresh) recent = undefined;
  const data = await fetchJobFeed();
  if (!isRecord(data) || !Array.isArray(data.jobs)) {
    console.error('[careers] Invalid job feed');
    throw new Error('Invalid job feed');
  }
  const pages: Page[] = [];
  for (const row of data.jobs) {
    try {
      pages.push(posting(row));
    } catch {
      console.error('[careers] Invalid posting skipped');
      if (requestedSlug && isRecord(row) && row.slug === requestedSlug) throw new Error('Invalid posting');
    }
  }
  if (data.jobs.length !== pages.length) {
    recent = undefined;
    // A bad entry must not hide its neighbours or be mistaken for a closure.
    if (!pages.length) throw new Error('Invalid posting');
  } else {
    recent = { url, connection, until: Date.now() + 30_000, pages };
  }
  return pages;
}

export async function currentJobPage(slug: string, fresh = false): Promise<Page | null> {
  if (!isSlugSegment(slug)) return null;
  if (!usesJobFeed()) return isValidCampaignSlug(slug) ? getPageStrict(slug, 'published') : null;
  return (await jobPages(slug, fresh)).find((page) => page.slug === slug) ?? null;
}

/** Always read again at submission, including for a form left open overnight. */
export async function openJob(slug: string) {
  const page = await currentJobPage(slug, true);
  const job = page && jobOf(page.blocks);
  if (!page || !job || !(job.title?.trim() || page.title.trim()) || isClosed(job, todayInOrg())) return null;
  return { page, job };
}
