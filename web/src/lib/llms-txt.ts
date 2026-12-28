// What /llms.txt says: a plain-text guide to the site for AI agents
// (format: https://llmstxt.org). Kept apart from the endpoint (pages/llms.txt.ts,
// which reads D1) so it can be tested.
import { site } from '../data/site';
import type { Article } from './articles';
import { oneLine } from './form';
import { openings } from './job-pages';
import type { Page } from './landing-pages';
import { isReservedSlug, isSlugSegment } from './reserved-slugs';

const origin = site.url.replace(/\/$/, '');
const a = site.address;

// The fixed pages, in the order a visitor would want them, each with one line on what it holds.
const MAIN_PAGES: [key: string, name: string, path: string, about: string][] = [
  ['home', 'Home', '/', 'Become a foster parent in Ontario — training, on-call support, and case management.'],
  ['about-fostering', 'About Fostering', '/about-fostering', 'What foster care is, trauma-informed care, and common questions.'],
  ['become-a-foster-parent', 'Become a Foster Parent', '/become-a-foster-parent', 'The application process, requirements, and how Safe Harbours supports caregivers.'],
  ['book-an-appointment', 'Book an Appointment', '/book-an-appointment', 'Book a time to talk with the team about fostering.'],
  ['our-story', 'Our Story', '/our-story', "The agency's founding, purpose, values, and team."],
  ['our-impact', 'Our Impact', '/our-impact', "Stories, numbers, and outcomes from the agency's work."],
  ['program-description', 'Program Description', '/program-description', 'The treatment foster care program model, services, and staffing.'],
  ['complaints', 'Complaints', '/program-description/complaints', 'The complaints policy and process.'],
  ['careers', 'Careers', '/careers', 'Working at Safe Harbours and current openings.'],
  ['resources', 'Resources', '/resources', 'Guides and articles on fostering in Ontario.'],
  ['contact-us', 'Contact Us', '/contact-us', 'Phone, email, address, and a contact form.'],
];

/**
 * One markdown list line. Brackets and backticks in the name would break the link
 * text, and a trailing backslash would escape its closing bracket, so they go.
 * A name left empty falls back to `fallback`, then to the address.
 */
export function llmsItem(name: string, url: string, about = '', fallback = ''): string {
  const clean = (v: string) => oneLine(v, 200).replace(/[[\]`]/g, '').trim().replace(/\\+$/, '').trim();
  const text = clean(name) || clean(fallback) || url;
  const note = oneLine(about, 300).trim();
  return `- [${text}](${url})${note ? `: ${note}` : ''}`;
}

export interface LlmsInput {
  /** Published articles, in the order the Resources section should list them. */
  articles: Pick<Article, 'slug' | 'title' | 'excerpt'>[];
  /** Published job pages; closed ones and ones hidden from search engines are left out here. */
  jobPages: Pick<Page, 'slug' | 'title' | 'blocks' | 'noindex'>[];
  /** Published non-job campaign pages that are open to search engines. */
  campaignPages?: Pick<Page, 'slug' | 'title' | 'description' | 'noindex'>[];
  /** Optional custom descriptions for fixed main pages, keyed by page key (from settings.seo_meta). */
  mainDescriptions?: Record<string, string>;
  /** Today in the office's time zone ('YYYY-MM-DD'), to leave out closed jobs. */
  today: string;
  feed?: boolean;
}

export function llmsTxt({ articles, jobPages, campaignPages = [], mainDescriptions = {}, today, feed }: LlmsInput): string {
  // As in the sitemap: a job page hidden from search engines stays out of this list too.
  const jobs = openings(jobPages.filter((p) => !p.noindex && (feed ? isSlugSegment(p.slug) : !isReservedSlug(p.slug))), today);
  const campaigns = campaignPages.filter((p) => !p.noindex && !isReservedSlug(p.slug));

  const lines = [
    `# ${site.name}`,
    '',
    `> ${site.name} (${site.legalName}) is an Ontario treatment foster care agency based in ${a.city}. We recruit, train, and support foster parents — with on-call support, a dedicated case management team, and a staff-supported model (Child and Youth Workers and a child psychologist) for children with complex needs.`,
    '',
    `Contact: phone ${site.phone} · email ${site.email} · ${a.street}, 1st Floor, ${a.city}, ${a.region}, ${a.postal}. Serving ${a.region}, Canada.`,
    '',
    '## Main pages',
    '',
    ...MAIN_PAGES.map(([key, name, path, about]) =>
      llmsItem(name, path === '/' ? `${origin}/` : `${origin}${path}`, (Object.hasOwn(mainDescriptions, key) && mainDescriptions[key]) || about),
    ),
  ];
  if (campaigns.length > 0) {
    lines.push(
      '',
      '## Additional pages',
      '',
      ...campaigns.map((p) => llmsItem(p.title, `${origin}/${encodeURIComponent(p.slug)}`, p.description, p.slug)),
    );
  }
  if (jobs.length > 0) {
    lines.push('', '## Current openings', '', ...jobs.map((j) => llmsItem(j.title, `${origin}/careers/${encodeURIComponent(j.slug)}`, j.location, j.slug)));
  }
  if (articles.length > 0) {
    lines.push('', '## Resources & articles', '', ...articles.map((x) => llmsItem(x.title, `${origin}/resources/${encodeURIComponent(x.slug)}`, x.excerpt, x.slug)));
  }
  lines.push(
    '',
    '## Optional',
    '',
    llmsItem('Privacy Policy', `${origin}/privacy-policy`),
    llmsItem('Terms & Conditions', `${origin}/terms-conditions`),
    llmsItem('Sitemap', `${origin}/sitemap.xml`),
    '',
  );
  return lines.join('\n');
}
