// Job pages. A campaign page with a "Job details and application form" section
// (jobApplication in lib/blocks.ts) is a job page: it lives at /careers/<address>,
// is listed under Current Openings on /careers while it is open, and tells search
// engines about the job (Google's JobPosting structured data). No table of its
// own: the job is the page (owner, 2026-12-08: "Yes, campaign page + section").
//
// Pure: no Worker bindings, so it can be tested on its own.
import { escapeUTF8 } from 'entities';
import { site } from '../data/site';
import { BLOCK_SPECS, EMPLOYMENT_TYPES, cleanDate, isBlockKind, type FieldSpec, type KindAndBody as Block } from './blocks';
import { orgUtcOffset } from './dates';
import { isRecord } from './plain-object';
import { toPlainText } from './sanitize';

/** The section that makes a page a job page. */
export const JOB_KIND = 'jobApplication';

/** The job section's stored data. Every value may be missing on an older or hand-made section. */
export interface JobSection {
  title?: string;
  intro?: string;
  city?: string;
  locations?: string[];
  hours?: string;
  schedule?: string;
  general?: boolean;
  employment?: string;
  payFrom?: string;
  payTo?: string;
  payPer?: string;
  posted?: string;
  closes?: string;
  bg?: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** The page's job section, or null when the page is not a job page. A section that can't be read counts, with no details. */
export function jobOf(blocks: Block[]): JobSection | null {
  const block = blocks.find((b) => b.kind === JOB_KIND);
  if (!block) return null;
  let data: unknown;
  try {
    data = JSON.parse(block.body);
  } catch {
    return {};
  }
  if (!isRecord(data)) return {};
  const out: JobSection = {};
  for (const key of ['title', 'intro', 'city', 'hours', 'schedule', 'employment', 'payFrom', 'payTo', 'payPer', 'posted', 'closes', 'bg'] as const) {
    if (typeof data[key] === 'string') out[key] = data[key];
  }
  if (typeof data.general === 'boolean') out.general = data.general;
  if (Array.isArray(data.locations)) out.locations = data.locations.map(str).filter(Boolean);
  if (str(data.towns)) out.locations = str(data.towns).split(',').map(str).filter(Boolean);
  // The existing campaign keeps the full town list, hours and schedule in its facts section.
  const glance = blocks.find((b) => b.kind === 'largeList');
  if (glance) {
    try {
      const facts: unknown = JSON.parse(glance.body);
      if (isRecord(facts) && Array.isArray(facts.items)) {
        for (const item of facts.items) {
          if (!isRecord(item) || !str(item.text)) continue;
          const value = toPlainText(str(item.text));
          switch (str(item.heading).toLowerCase()) {
            case 'location': out.locations ??= value.split(',').map(str).filter((x) => x && x !== 'ON'); break;
            case 'hours': if (!str(out.hours)) out.hours = value; break;
            case 'schedule': if (!str(out.schedule)) out.schedule = value; break;
          }
        }
      }
    } catch { /* The original job section still works on its own. */ }
  }
  return out;
}

/** True once the closing day has passed (in the office's time zone: pass todayInOrg()). */
export function isClosed(job: JobSection, today: string): boolean {
  const closes = cleanDate(str(job.closes));
  return closes !== '' && closes < today;
}

/** The job's title, or the page's when the section has none. */
export function jobTitle(job: JobSection, pageTitle: string): string {
  return toPlainText(str(job.title)) || pageTitle;
}

/** The town as shown: "Hamilton, ON". */
export function locationText(job: JobSection): string {
  const city = toPlainText(str(job.city));
  return city ? `${city}, ON` : 'Ontario';
}

/** The commute destination stays separate from the full set of work locations. */
export function workLocations(job: JobSection): string {
  return job.locations?.length ? job.locations.join(', ') + ', ON' : locationText(job);
}

/** A pay figure as typed ("24", "$24.50", "52,000"), or null when it isn't a plain amount. */
export function payAmount(value: unknown): number | null {
  const s = str(value).replace(/^\$\s*/, '').replace(/,/g, '');
  return /^\d{1,7}(\.\d{1,2})?$/.test(s) ? Number(s) : null;
}

const money = (n: number) => `$${Number.isInteger(n) ? n.toLocaleString('en-CA') : n.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The pay range and what it is per, or null with no usable "from" figure. */
export function payRange(job: JobSection): { from: number; to: number | null; per: 'HOUR' | 'YEAR' } | null {
  const from = payAmount(job.payFrom);
  if (from === null) return null;
  const to = payAmount(job.payTo);
  return { from, to: to !== null && to > from ? to : null, per: job.payPer === 'YEAR' ? 'YEAR' : 'HOUR' };
}

/** "$24 to $25/hr" or "$24 to $25 per hour" in prose. Returns '' without usable pay. */
export function payText(job: JobSection, style: 'short' | 'long' = 'short'): string {
  const pay = payRange(job);
  if (!pay) return '';
  const amount = pay.to === null ? money(pay.from) : `${money(pay.from)} to ${money(pay.to)}`;
  if (style === 'long') return amount + (pay.per === 'YEAR' ? ' per year' : ' per hour');
  return amount + (pay.per === 'YEAR' ? '/yr' : '/hr');
}

const employmentEntry = (job: JobSection) => EMPLOYMENT_TYPES.find(([value]) => value === job.employment) ?? EMPLOYMENT_TYPES[0];

/** "Full-time and part-time". */
export function employmentText(job: JobSection): string {
  return employmentEntry(job)[1];
}

/** Google's employment types for the job: ["FULL_TIME", "PART_TIME"]. */
export function employmentTypes(job: JobSection): string[] {
  return employmentEntry(job)[0].split(',');
}

// Fields whose text is not part of the job's description: a button's label.
const NOT_DESCRIPTION = new Set(['label']);

function collectText(fields: FieldSpec[], data: Record<string, unknown>, out: string[]): void {
  for (const field of fields) {
    if (NOT_DESCRIPTION.has(field.n)) continue;
    const value = data[field.n];
    if (field.t === 'rich' && typeof value === 'string' && toPlainText(value)) out.push(value);
    else if ((field.t === 'plain' || field.t === 'text') && typeof value === 'string' && value.trim()) out.push(`<p>${escapeUTF8(value.trim())}</p>`);
    else if (field.t === 'repeater' && Array.isArray(value)) for (const item of value) if (isRecord(item)) collectText(field.item ?? [], item, out);
  }
}

/**
 * The job's full description for search engines, as HTML: the job section's
 * intro, then the text of every other section on the page, in order.
 */
export function jobDescriptionHtml(blocks: Block[]): string {
  const out: string[] = [];
  for (const block of blocks) {
    if (!isBlockKind(block.kind)) continue;
    let data: unknown;
    try {
      data = JSON.parse(block.body);
    } catch {
      continue;
    }
    if (!isRecord(data)) continue;
    const fields: FieldSpec[] = block.kind === JOB_KIND ? BLOCK_SPECS.jobApplication.fields.filter((f) => f.n === 'intro') : BLOCK_SPECS[block.kind].fields;
    collectText(fields, data, out);
  }
  return out.join('\n');
}

/**
 * Google's JobPosting for the page, or null when there is nothing it may list:
 * the job is closed (Google allows no expired postings), or it has no posting
 * date or description (both required).
 * developers.google.com/search/docs/appearance/structured-data/job-posting
 */
export function jobPostingSchema(args: { job: JobSection; pageTitle: string; blocks: Block[]; url: string; today: string; directApply: boolean }): Record<string, unknown> | null {
  const { job, blocks, url, today } = args;
  const posted = cleanDate(str(job.posted));
  const description = jobDescriptionHtml(blocks);
  const title = jobTitle(job, args.pageTitle);
  if (!posted || !description || !title || isClosed(job, today)) return null;
  const closes = cleanDate(str(job.closes));
  const types = employmentTypes(job);
  const pay = payRange(job);
  const places = (job.locations?.length ? job.locations : [job.city]).map((city) => ({
    '@type': 'Place',
    address: { '@type': 'PostalAddress', addressLocality: toPlainText(str(city)) || undefined, addressRegion: 'ON', addressCountry: 'CA' },
  }));
  return {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title,
    description,
    datePosted: posted,
    // The end of the closing day, in the office's time zone.
    ...(closes ? { validThrough: `${closes}T23:59:59${orgUtcOffset(closes)}` } : {}),
    employmentType: types.length === 1 ? types[0] : types,
    hiringOrganization: { '@type': 'Organization', name: site.legalName, sameAs: site.url },
    jobLocation: places.length === 1 ? places[0] : places,
    ...(job.hours ? { workHours: job.hours } : {}),
    ...(pay
      ? {
          baseSalary: {
            '@type': 'MonetaryAmount',
            currency: 'CAD',
            value: { '@type': 'QuantitativeValue', ...(pay.to === null ? { value: pay.from } : { minValue: pay.from, maxValue: pay.to }), unitText: pay.per },
          },
        }
      : {}),
    directApply: args.directApply,
    url,
  };
}

/** One open job for the Current Openings list. */
export interface Opening {
  slug: string;
  title: string;
  location: string;
  pay: string;
  employment: string;
  posted: string;
}

/** The open jobs among the published job pages, newest first. */
export function openings(pages: { slug: string; title: string; blocks: Block[] }[], today: string): Opening[] {
  const out: Opening[] = [];
  for (const page of pages) {
    const job = jobOf(page.blocks);
    if (!job || isClosed(job, today)) continue;
    out.push({
      slug: page.slug,
      title: jobTitle(job, page.title),
      location: workLocations(job),
      pay: payText(job),
      employment: employmentText(job),
      posted: cleanDate(str(job.posted)),
    });
  }
  return out.sort((a, b) => b.posted.localeCompare(a.posted) || a.title.localeCompare(b.title));
}
