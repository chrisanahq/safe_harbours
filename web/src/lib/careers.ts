// The site has one source at a time. In feed mode a missing job must never
// resurrect an older campaign with the same address.
import { escapeUTF8 } from 'entities';
import { EMPLOYMENT_TYPES, cleanDate } from './blocks';
import type { FaqItem, FaqsData, TextBlockData } from './content';
import { todayInOrg } from './dates';
import { FeedDown, fetchJobFeed } from './filedrop';
import { isClosed, JOB_KIND, jobOf, payText, type JobSection } from './job-pages';
import { getPageStrict, listPublishedJobPages, type Page, type PageBlock } from './landing-pages';
import { lastJobs, rememberJobs } from './last-jobs';
import { isRecord } from './plain-object';
import { isSlugSegment, isValidCampaignSlug } from './reserved-slugs';
import { workerSetting } from './worker-env';

/** `kept`: FileDrop is unavailable, and this is the last list it gave. */
interface JobList { pages: JobPage[]; kept: boolean }

/** A job's page. `paused`: FileDrop is unavailable, so this is the last copy we had and applying can't be checked now. */
export type JobPage = Page & { paused?: boolean };

export const usesJobFeed = () => workerSetting('FILEDROP_JOB_POSTINGS').toLowerCase() === 'on';

const townList = new Intl.ListFormat('en-CA');

// FileDrop sends plain text. Escape it before adding any rich text markup.
// FAQ questions stay plain text for the same escaping as editor questions.
// Only a pair of double asterisks tight against the phrase denotes bold.
const emphasis = /(?<!\*)\*\*([^\s*](?:[^*\r\n]*[^\s*])?)\*\*(?!\*)/g;

function lines(text: string, keepBlanks = false): string[] {
  const copy = text.split(/\r?\n/).map((line) => line.trim());
  return keepBlanks ? copy : copy.filter(Boolean);
}

function inline(text: string): string {
  return escapeUTF8(text).replace(emphasis, '<strong>$1</strong>');
}

function paragraphs(text: string): string {
  return lines(text).map((line) => `<p>${inline(line)}</p>`).join('');
}

function sections(duties: string, requirements: string, additional: string): PageBlock[] {
  // A blank line separates the qualifications from explanatory notes.
  const [qualifications, ...notes] = requirements.trim().split(/\r?\n[^\S\r\n]*\r?\n/);
  // Only adjacent Q/A lines belong together. Never fold a following notice into an answer.
  const extra = lines(additional, true);
  const disclosures: string[] = [];
  const items: FaqItem[] = [];
  for (let i = 0; i < extra.length; i++) {
    if (!extra[i]) continue;
    const question = /^Q:\s+(.+)$/.exec(extra[i]);
    const answer = /^A:\s+(.+)$/.exec(extra[i + 1] ?? '');
    if (question && answer) {
      items.push({ q: question[1].replace(emphasis, '$1'), a: paragraphs(answer[1]) });
      i++;
    } else {
      // Keep disclosures and incomplete pairs visible outside the accordion.
      disclosures.push(extra[i]);
    }
  }
  const blocks: PageBlock[] = [];
  for (const [heading, bullets, after] of [
    ['What you’ll do', lines(duties), ''],
    ['What you’ll need', lines(qualifications), paragraphs(notes.join('\n'))],
    ['Additional information', disclosures, ''],
  ] as const) {
    if (!bullets.length) continue;
    const list = bullets.map((s) => `<li>${inline(s.replace(/^[•–*-]\s+/, ''))}</li>`).join('');
    const body = '<ul>' + list + '</ul>' + after;
    blocks.push({ kind: 'textBlock', body: JSON.stringify({ heading, body } satisfies TextBlockData) });
  }
  if (items.length) blocks.push({ kind: 'faqs', body: JSON.stringify({ heading: 'Common questions', items } satisfies FaqsData) });
  return blocks;
}

function posting(row: unknown): Page {
  if (!isRecord(row) || typeof row.slug !== 'string' || !isSlugSegment(row.slug)
    || typeof row.posted !== 'string' || !cleanDate(row.posted)
    || !(row.closes === null || (typeof row.closes === 'string' && cleanDate(row.closes)))
    || !isRecord(row.advert)) throw new Error('Invalid posting');
  const ad = row.advert;
  if (typeof ad.title !== 'string' || !ad.title.trim() || typeof ad.intro !== 'string' || !ad.intro.trim()
    || typeof ad.commute !== 'string' || !ad.commute.trim() || !Array.isArray(ad.locations)
    || !ad.locations.every((v) => typeof v === 'string' && v.trim()) || !ad.locations.includes(ad.commute)
    || typeof ad.employment !== 'string' || !EMPLOYMENT_TYPES.some(([v]) => v === ad.employment)
    || typeof ad.hours !== 'string' || typeof ad.schedule !== 'string'
    || typeof ad.duties !== 'string' || typeof ad.requirements !== 'string' || typeof ad.additional !== 'string'
    || typeof ad.payFrom !== 'number' || !Number.isSafeInteger(ad.payFrom) || ad.payFrom <= 0
    || typeof ad.payTo !== 'number' || !Number.isSafeInteger(ad.payTo) || ad.payTo < ad.payFrom
    || (ad.payPer !== 'HOUR' && ad.payPer !== 'YEAR') || typeof ad.youthWork !== 'boolean'
    || typeof ad.vacancy !== 'boolean') throw new Error('Invalid job details');
  const vacancy = ad.vacancy ? 'We’re hiring for an existing vacancy.' : 'This posting is for future opportunities. There is no current vacancy.';
  const job = {
    title: ad.title, intro: paragraphs(vacancy + '\n' + ad.intro),
    city: ad.commute, locations: ad.locations as string[], employment: ad.employment,
    hours: ad.hours, schedule: ad.schedule, general: !ad.youthWork,
    payFrom: (ad.payFrom / 100).toFixed(2), payTo: (ad.payTo / 100).toFixed(2),
    payPer: ad.payPer, posted: row.posted, closes: row.closes ?? '',
  } satisfies JobSection;
  // Use the same plain title as the heading. Astro escapes both meta attributes.
  const role = ad.vacancy ? `the ${job.title} role` : `future ${job.title} roles`;
  const towns = townList.format(job.locations.map((town) => town.trim()));
  const pay = payText(job, 'long');
  return {
    slug: row.slug, title: ad.title + ' | Safe Harbours',
    description: `Apply for ${role} in ${towns}${pay ? ' at ' + pay : ''}.`.replace(/\s+/g, ' '),
    noindex: false, inNav: false,
    blocks: [{ kind: JOB_KIND, body: JSON.stringify(job) }, ...sections(ad.duties, ad.requirements, ad.additional)],
  };
}

// Cache only validated public copy, scoped to one connection. No cross-request
// promises or request objects. The submission check always bypasses this cache.
let recent: { url: string; connection: string; until: number; read: JobList } | undefined;

/**
 * The jobs to show. While FileDrop is paused or can't be reached they are the last
 * ones it gave, marked `paused`; never for the check made when someone applies
 * (`fresh`, in openJob).
 */
export async function jobPages(): Promise<JobPage[]> {
  return usesJobFeed() ? (await readJobs()).pages : listPublishedJobPages();
}

async function readJobs(requestedSlug?: string, fresh = false): Promise<JobList> {
  const url = workerSetting('FILEDROP_URL');
  const connection = workerSetting('FILEDROP_CONNECTION_CODE');
  if (!fresh && recent?.url === url && recent.connection === connection && recent.until > Date.now()) {
    return recent.read;
  }
  if (!fresh) recent = undefined;
  let data: unknown;
  try {
    data = await fetchJobFeed();
  } catch (err) {
    const kept = !fresh && err instanceof FeedDown ? await lastJobs(url, connection) : null;
    if (!kept) throw err;
    const pages = kept.flatMap((row) => { try { return [{ ...posting(row), paused: true }]; } catch { return []; } });
    const read = { pages, kept: true };
    recent = { url, connection, until: Date.now() + 30_000, read };
    return read;
  }
  if (!isRecord(data) || !Array.isArray(data.jobs)) {
    console.error('[careers] Invalid job feed');
    throw new Error('Invalid job feed');
  }
  const pages: Page[] = [];
  const rows: unknown[] = [];
  for (const row of data.jobs) {
    try {
      pages.push(posting(row));
      rows.push(row);
    } catch {
      console.error('[careers] Invalid posting skipped');
      if (requestedSlug && isRecord(row) && row.slug === requestedSlug) throw new Error('Invalid posting');
    }
  }
  const read = { pages, kept: false };
  if (data.jobs.length !== pages.length) {
    recent = undefined;
    // A bad entry must not hide its neighbours or be mistaken for a closure.
    if (!pages.length) throw new Error('Invalid posting');
  } else {
    recent = { url, connection, until: Date.now() + 30_000, read };
  }
  rememberJobs(url, connection, rows);
  return read;
}

export async function currentJobPage(slug: string, fresh = false): Promise<JobPage | null> {
  if (!isSlugSegment(slug)) return null;
  if (!usesJobFeed()) return isValidCampaignSlug(slug) ? getPageStrict(slug, 'published') : null;
  const { pages, kept } = await readJobs(slug, fresh);
  const page = pages.find((p) => p.slug === slug);
  // The kept list may be from before this job was posted: unavailable, not closed.
  if (!page && kept) throw new FeedDown('Job listings unavailable');
  return page ?? null;
}

/** Always read again at submission, including for a form left open overnight. */
export async function openJob(slug: string) {
  const page = await currentJobPage(slug, true);
  const job = page && jobOf(page.blocks);
  if (!page || !job || !(job.title?.trim() || page.title.trim()) || isClosed(job, todayInOrg())) return null;
  return { page, job };
}
