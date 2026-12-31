// The ONE list of page-section types ("blocks"): what each is called, which
// fields an editor can change, what kind of value each field holds, and what a
// freshly added section starts with.
//
// Three things read this list, so they cannot drift apart:
//   • the editor (public/assets/composer.js gets it as JSON from the admin pages)
//     draws the form for each section from `fields` and adds sections from `defaults`;
//   • the save endpoints clean what the editor sends, field by field (cleanBlocks);
//   • lib/pages.ts takes its BlockKind type from the keys.
// components/BlockRenderer.astro maps each kind to its component; the test in
// blocks.test.ts fails if a kind here has no renderer.
//
// This module must stay free of `cloudflare:workers` so it can be unit-tested.
import { findPage, themeOf } from './pages';
import { pictureImg, STANDARD_PICTURES } from './picture';
import { isRecord } from './plain-object';
import { completeUrl, sanitizeRich, sanitizeUrl, toPlainText } from './sanitize';

/**
 * What a field holds, and so how it is cleaned when an editor changes it:
 *   plain    one line of text            → text only
 *   text     a longer piece of text      → text only (a taller box; line breaks are not kept)
 *   rich     formatted text (the editor) → the allowed tags (lib/sanitize.ts)
 *   url      a link address              → http(s), mailto, tel, or a site path; with `hosts`, https on those sites only.
 *                                          One that can't be used is left out and reported back to the editor.
 *   toggle   on / off                    → true or false
 *   date     a day (the browser's date box) → YYYY-MM-DD, or '' when blank or not a real day
 *   select   one of `opts`               → one of `opts`
 *   image    an uploaded picture         → the uploader's fields, site paths only
 *   bgimage  an uploaded background      → url('/…') only
 *   repeater a list of items             → each item cleaned by `item`
 */
export type FieldType = 'plain' | 'text' | 'rich' | 'url' | 'toggle' | 'date' | 'select' | 'image' | 'bgimage' | 'repeater';

export interface FieldSpec {
  /** Field name in the stored JSON. */
  n: string;
  /** Kind of value. */
  t: FieldType;
  /** Label shown to editors. */
  l: string;
  /** The part of the page this field and the ones after it are in: a heading above it in the form. */
  part?: string;
  /** select: [value, label] pairs. */
  opts?: [string, string][];
  /** url: the only sites the address may point at (an embedded map or scheduler). */
  hosts?: string[];
  /** url with `hosts`: the address must start with this path (Google only lets its embed addresses be shown in a page). */
  path?: string;
  /** rich: also offer a bullet-list button. */
  lists?: boolean;
  /** image, bgimage: the picture the section shows while none was chosen (lib/picture.ts). */
  shows?: string;
  /** repeater: the word after "+ Add". */
  addLabel?: string;
  /** repeater: the fields of one item. */
  item?: FieldSpec[];
  /** Semantic role for Search & AI analysis (lib/seo-check.ts), kept on the one list of section types. */
  seo?: 'h1' | 'h2' | 'quote' | 'faq-q' | 'faq-a';
  /** url: sibling label field that must be non-empty for this link to render as an anchor. */
  linkNeeds?: string;
  /** Sibling field whose non-empty text hides this field on the rendered page (e.g. ContactHero). */
  hiddenWhen?: string;
  /** Words "Suggest edits" may read but not change: a name, a quote, contact details, a button, a fact of a job. */
  fixed?: true;
}

export interface BlockSpec {
  /** Name shown to editors. */
  label: string;
  /** The fields an editor can change. Anything else in a stored section is a layout setting. */
  fields: FieldSpec[];
  /** What a newly added section starts with. */
  defaults: Record<string, unknown>;
  /** Shown in the editor but not editable there (a layout the form cannot represent). */
  locked?: boolean;
  /** The main page this section belongs to, when the theme styles it there only (campaignLook). */
  look?: string;
}

/** What a job is: the values are Google's employment types, comma-separated (lib/job-pages.ts). */
export const EMPLOYMENT_TYPES: [string, string][] = [
  ['FULL_TIME,PART_TIME', 'Full-time and part-time'],
  ['FULL_TIME', 'Full-time'],
  ['PART_TIME', 'Part-time'],
  ['CONTRACTOR', 'Contract'],
  ['TEMPORARY', 'Temporary'],
];

/** What the pay figures are per: the values are Google's units. */
export const PAY_UNITS: [string, string][] = [
  ['HOUR', 'an hour'],
  ['YEAR', 'a year'],
];

const CARD_STYLES: [string, string][] = [
  ['navy', 'Navy'],
  ['darknavy', 'Dark navy'],
  ['pink', 'Pink'],
  ['lightpink', 'Light pink'],
];

export const BLOCK_SPECS = {
  hero: {
    label: 'Hero',
    fields: [
      { n: 'lead', t: 'plain', l: 'Small line above the title' },
      { n: 'heading', t: 'plain', l: 'Title', seo: 'h1' },
      { n: 'intro', t: 'rich', l: 'Intro text' },
      { n: 'bg', t: 'bgimage', l: 'Photo behind the title' },
    ],
    defaults: { lead: '', heading: 'New heading', intro: '<p></p>', bg: '' },
  },
  heading: {
    label: 'Heading',
    fields: [{ n: 'text', t: 'plain', l: 'Heading', seo: 'h2' }],
    defaults: { text: 'Section title' },
  },
  text: {
    label: 'Text',
    fields: [{ n: 'html', t: 'rich', l: 'Text' }],
    defaults: { html: '<p>Write something…</p>' },
  },
  imageText: {
    label: 'Image + text',
    fields: [
      { n: 'reverse', t: 'toggle', l: 'Image on right' },
      { n: 'heading', t: 'plain', l: 'Heading', seo: 'h2' },
      { n: 'body', t: 'rich', l: 'Text' },
      { n: 'img', t: 'image', l: 'Image' },
    ],
    defaults: { reverse: false, heading: 'New section', body: '<p></p>', img: {} },
  },
  cta: {
    label: 'Call to action',
    fields: [
      { n: 'heading', t: 'plain', l: 'Heading', seo: 'h2' },
      { n: 'body', t: 'rich', l: 'Text' },
      { n: 'label', t: 'plain', l: 'Button label', fixed: true },
      { n: 'href', t: 'url', l: 'Button link', linkNeeds: 'label' },
      { n: 'img', t: 'image', l: 'Picture', shows: STANDARD_PICTURES.cta.src },
    ],
    defaults: { heading: 'Ready to get started?', body: '<p></p>', label: 'Get started', href: '/contact-us' },
  },
  banner: {
    label: 'Banner',
    fields: [
      { n: 'heading', t: 'plain', l: 'Heading', seo: 'h2' },
      { n: 'body', t: 'rich', l: 'Text' },
      { n: 'shorten', t: 'toggle', l: 'Narrow band' },
    ],
    defaults: { heading: 'New heading', body: '<p></p>', shorten: true },
  },
  valueCards: {
    label: 'Value cards',
    fields: [
      { n: 'heading', t: 'plain', l: 'Section heading', seo: 'h2' },
      {
        n: 'cards',
        t: 'repeater',
        l: 'Cards',
        addLabel: 'card',
        item: [
          { n: 'img', t: 'image', l: 'Icon' },
          { n: 'title', t: 'plain', l: 'Title' },
          { n: 'text', t: 'rich', l: 'Text' },
          { n: 'style', t: 'select', l: 'Colour', opts: CARD_STYLES },
        ],
      },
    ],
    defaults: { heading: 'Our Values', cards: [{ img: {}, title: 'Title', text: '<p></p>', style: 'navy' }] },
  },
  imageBlock: {
    label: 'Large image + text',
    fields: [
      { n: 'img', t: 'image', l: 'Image' },
      { n: 'heading', t: 'plain', l: 'Heading', seo: 'h2' },
      { n: 'body', t: 'rich', l: 'Text' },
    ],
    defaults: { img: {}, heading: 'New heading', body: '<p></p>' },
  },
  team: {
    label: 'Team',
    fields: [
      { n: 'heading', t: 'plain', l: 'Section heading', seo: 'h2' },
      {
        n: 'members',
        t: 'repeater',
        l: 'Team members',
        addLabel: 'member',
        item: [
          { n: 'bg', t: 'bgimage', l: 'Photo' },
          { n: 'name', t: 'plain', l: 'Name', fixed: true },
          { n: 'role', t: 'plain', l: 'Role', fixed: true },
        ],
      },
      { n: 'label', t: 'plain', l: 'Button label', fixed: true },
      { n: 'href', t: 'url', l: 'Button link', linkNeeds: 'label' },
    ],
    defaults: { heading: 'Our Team', members: [{ bg: '', name: 'Name', role: 'Role' }], label: '', href: '' },
  },
  testimonials: {
    label: 'Testimonials',
    fields: [
      { n: 'heading', t: 'plain', l: 'Section heading (optional)', seo: 'h2' },
      {
        n: 'items',
        t: 'repeater',
        l: 'Quotes',
        addLabel: 'quote',
        item: [
          { n: 'quote', t: 'plain', l: 'Quote', seo: 'quote', fixed: true },
          { n: 'author', t: 'plain', l: 'Name', fixed: true },
          { n: 'role', t: 'plain', l: 'Role', fixed: true },
        ],
      },
    ],
    defaults: { heading: '', items: [{ quote: '', author: 'Name', role: 'Role' }] },
  },
  logos: {
    label: 'Logos',
    fields: [
      { n: 'heading', t: 'plain', l: 'Section heading', seo: 'h2' },
      { n: 'logos', t: 'repeater', l: 'Logos', addLabel: 'logo', item: [{ n: 'img', t: 'image', l: 'Logo' }] },
    ],
    defaults: { heading: 'Referral Partners', logos: [{ img: {} }] },
  },
  heroForm: {
    label: 'Hero with form',
    fields: [
      { n: 'heading', t: 'plain', l: 'Title', seo: 'h1' },
      { n: 'intro', t: 'rich', l: 'Intro text' },
      { n: 'bg', t: 'bgimage', l: 'Photo behind the title' },
    ],
    defaults: { heading: 'New heading', intro: '<p></p>', bg: '' },
  },
  steps: {
    label: 'How it works (steps)',
    fields: [
      { n: 'heading', t: 'plain', l: 'Section heading', seo: 'h2' },
      {
        n: 'steps',
        t: 'repeater',
        l: 'Steps',
        addLabel: 'step',
        item: [
          { n: 'reverse', t: 'toggle', l: 'Image on right' },
          { n: 'heading', t: 'plain', l: 'Step title', seo: 'h2' },
          { n: 'body', t: 'rich', l: 'Step description' },
          { n: 'img', t: 'image', l: 'Image' },
        ],
      },
    ],
    defaults: { heading: 'How it Works', steps: [{ reverse: false, heading: 'Step', body: '<p></p>', img: {} }] },
  },
  largeList: {
    label: 'Large list',
    fields: [
      { n: 'heading', t: 'plain', l: 'Section heading', seo: 'h2' },
      {
        n: 'items',
        t: 'repeater',
        l: 'List items',
        addLabel: 'item',
        item: [
          { n: 'heading', t: 'plain', l: 'Term' },
          { n: 'text', t: 'plain', l: 'Description' },
        ],
      },
      { n: 'label', t: 'plain', l: 'Button label', fixed: true },
      { n: 'href', t: 'url', l: 'Button link', linkNeeds: 'label' },
    ],
    defaults: { heading: 'Section heading', items: [{ heading: 'Term', text: 'Description' }], label: '', href: '' },
  },
  safety: {
    label: 'Support & safety',
    fields: [
      { n: 'content', t: 'rich', l: 'Intro' },
      { n: 'cards', t: 'repeater', l: 'Support cards', addLabel: 'card', item: [{ n: 'text', t: 'rich', l: 'Text' }] },
      { n: 'important', t: 'rich', l: 'Callout' },
      { n: 'img', t: 'image', l: 'Picture', shows: STANDARD_PICTURES.safety.src },
    ],
    defaults: { content: '<p></p>', cards: [{ text: '<p></p>' }], important: '<p></p>' },
  },
  textBlock: {
    label: 'Long-form text',
    fields: [
      { n: 'heading', t: 'plain', l: 'Heading', seo: 'h1' },
      { n: 'body', t: 'rich', l: 'Body' },
    ],
    defaults: { heading: 'New heading', body: '<p></p>' },
  },
  faqs: {
    label: 'FAQ accordion',
    fields: [
      { n: 'heading', t: 'plain', l: 'Section heading', seo: 'h2' },
      {
        n: 'items',
        t: 'repeater',
        l: 'Questions',
        addLabel: 'question',
        item: [
          { n: 'q', t: 'plain', l: 'Question', seo: 'faq-q' },
          { n: 'a', t: 'rich', l: 'Answer', seo: 'faq-a' },
        ],
      },
    ],
    defaults: { heading: 'Frequently Asked Questions', items: [{ q: 'Question?', a: '<p></p>' }] },
  },
  contactHero: {
    label: 'Contact hero',
    look: 'contact-us',
    fields: [
      { n: 'heading', t: 'plain', l: 'Title', seo: 'h1' },
      { n: 'description', t: 'rich', l: 'Intro (optional)' },
      { n: 'phone', t: 'plain', l: 'Phone', hiddenWhen: 'description', fixed: true },
      { n: 'email', t: 'plain', l: 'Email', hiddenWhen: 'description', fixed: true },
      { n: 'address', t: 'rich', l: 'Address', hiddenWhen: 'description', fixed: true },
      { n: 'img', t: 'image', l: 'Picture', shows: STANDARD_PICTURES.contact.src },
      { n: 'bg', t: 'bgimage', l: 'Photo behind the title' },
    ],
    defaults: { heading: 'Contact Us', description: '', phone: '', email: '', address: '<p></p>', bg: '' },
  },
  map: {
    label: 'Map',
    fields: [{ n: 'embed', t: 'url', l: 'Map (in Google Maps: Share, then “Embed a map”, then “Copy HTML”, and paste it here)', path: '/maps/embed', hosts: ['www.google.com', 'maps.google.com', 'www.google.ca', 'maps.google.ca'] }],
    defaults: { embed: '' },
  },
  eventSection: {
    label: 'Booking (Calendly)',
    fields: [
      { n: 'eyebrow', t: 'plain', l: 'Eyebrow' },
      { n: 'heading', t: 'plain', l: 'Heading', seo: 'h2' },
      { n: 'body', t: 'rich', l: 'Text' },
      { n: 'calendlyUrl', t: 'url', l: 'Calendly URL', hosts: ['calendly.com'] },
      { n: 'bg', t: 'bgimage', l: 'Background photo' },
    ],
    defaults: { eyebrow: 'Start Here.', heading: 'Book a call', body: '<p></p>', calendlyUrl: '', bg: '' },
  },
  homeHero: {
    label: 'Home hero',
    look: 'home',
    fields: [
      { n: 'heading', t: 'plain', l: 'Title', seo: 'h1' },
      { n: 'intro', t: 'rich', l: 'Intro' },
      { n: 'featureHeading', t: 'plain', l: 'Feature heading', seo: 'h2' },
      { n: 'featureBody', t: 'rich', l: 'Feature text' },
      { n: 'img', t: 'image', l: 'Feature picture', shows: STANDARD_PICTURES.home.src },
      { n: 'bg', t: 'bgimage', l: 'Photo beside the title', shows: STANDARD_PICTURES.homeLead.src },
    ],
    defaults: { heading: 'New heading', intro: '<p></p>', featureHeading: '', featureBody: '<p></p>' },
  },
  columnLists: {
    label: 'Columns of lists',
    fields: [
      { n: 'heading', t: 'plain', l: 'Heading', seo: 'h2' },
      { n: 'intro', t: 'rich', l: 'Text above the columns (optional)' },
      {
        n: 'columns',
        t: 'repeater',
        l: 'Columns',
        addLabel: 'column',
        item: [
          { n: 'title', t: 'plain', l: 'Column title (optional)', seo: 'h2' },
          { n: 'body', t: 'rich', l: 'List', lists: true },
        ],
      },
      { n: 'outro', t: 'rich', l: 'Text below the columns (optional)' },
    ],
    defaults: {
      heading: 'New heading',
      intro: '',
      columns: [{ title: '', body: '<ul><li>First point</li></ul>' }],
      outro: '',
    },
  },
  reasonsBanner: {
    label: 'Banner with numbered reasons',
    look: 'home',
    fields: [
      { n: 'eyebrow', t: 'plain', l: 'Small line above the heading' },
      { n: 'heading', t: 'plain', l: 'Heading', seo: 'h2' },
      {
        n: 'reasons',
        t: 'repeater',
        l: 'Reasons',
        addLabel: 'reason',
        item: [
          { n: 'title', t: 'plain', l: 'Reason' },
          { n: 'text', t: 'text', l: 'Explanation' },
        ],
      },
    ],
    defaults: { eyebrow: '', heading: 'New heading', reasons: [{ title: '1. First reason', text: '' }] },
  },
  introBand: {
    label: 'Photo band with intro',
    look: 'home',
    fields: [
      { n: 'eyebrow', t: 'plain', l: 'Small line above the heading' },
      { n: 'heading', t: 'plain', l: 'Heading', seo: 'h2' },
      { n: 'body', t: 'rich', l: 'Text' },
      { n: 'label', t: 'plain', l: 'Button label', fixed: true },
      { n: 'href', t: 'url', l: 'Button link', linkNeeds: 'label' },
      { n: 'bg', t: 'bgimage', l: 'Background photo' },
    ],
    defaults: { eyebrow: '', heading: 'New heading', body: '<p></p>', label: '', href: '', bg: '' },
  },
  // A job: its details at the top of the page, and the application form beside
  // them. A campaign page with this section is a job page: it lives at
  // /careers/<address> and is listed under Current Openings (lib/job-pages.ts).
  jobApplication: {
    label: 'Job details and application form',
    fields: [
      { n: 'title', t: 'plain', l: 'Job title', seo: 'h1', fixed: true },
      { n: 'intro', t: 'rich', l: 'Intro text' },
      { n: 'city', t: 'plain', l: 'Required commute destination (Ontario town)', fixed: true },
      { n: 'towns', t: 'plain', l: 'All work locations (Ontario towns, separated by commas)', fixed: true },
      { n: 'hours', t: 'plain', l: 'Hours per week', fixed: true },
      { n: 'schedule', t: 'plain', l: 'Schedule', fixed: true },
      { n: 'employment', t: 'select', l: 'Full-time or part-time', opts: EMPLOYMENT_TYPES },
      { n: 'payFrom', t: 'plain', l: 'Pay from (dollars, for example 24)', fixed: true },
      { n: 'payTo', t: 'plain', l: 'Pay up to (dollars, optional)', fixed: true },
      { n: 'payPer', t: 'select', l: 'Pay is', opts: PAY_UNITS },
      { n: 'posted', t: 'date', l: 'Date posted (Google lists the job only with this)' },
      { n: 'closes', t: 'date', l: 'Applications close after (optional)' },
      { n: 'bg', t: 'bgimage', l: 'Background photo (optional)' },
    ],
    defaults: {
      title: 'Job title',
      intro: '<p></p>',
      city: 'Hamilton',
      towns: '',
      hours: '',
      schedule: '',
      employment: 'FULL_TIME,PART_TIME',
      payFrom: '',
      payTo: '',
      payPer: 'HOUR',
      posted: '',
      closes: '',
      bg: '',
    },
  },
  // The top menu and the footer's links: the one section of the page "menu" (lib/menu.ts).
  menu: {
    label: 'Menu',
    fields: [
      {
        n: 'main',
        t: 'repeater',
        l: 'Top menu (the last one shows as the yellow button)',
        addLabel: 'menu item',
        item: [
          { n: 'label', t: 'plain', l: 'Words', fixed: true },
          { n: 'href', t: 'url', l: 'Page or link' },
          { n: 'under', t: 'toggle', l: 'Sits under the item above' },
        ],
      },
      {
        n: 'footer',
        t: 'repeater',
        l: 'Links at the bottom of every page',
        addLabel: 'link',
        item: [
          { n: 'label', t: 'plain', l: 'Words', fixed: true },
          { n: 'href', t: 'url', l: 'Page or link' },
        ],
      },
    ],
    defaults: { main: [], footer: [] },
  },
  // The Careers page and the Resources page: the one section of each, with the
  // page's own words and pictures. What they start with is what those pages said
  // before editors could change them (lib/starting-blocks.ts).
  careers: {
    label: 'Careers page',
    fields: [
      { n: 'heading', t: 'plain', l: 'Title', part: 'Top of the page', seo: 'h1' },
      { n: 'intro', t: 'text', l: 'Text under the title' },
      { n: 'label', t: 'plain', l: 'Words of the link to the job list', fixed: true },
      { n: 'img', t: 'image', l: 'Photo' },
      { n: 'jobsHeading', t: 'plain', l: 'Heading', part: 'Job list', seo: 'h2' },
      { n: 'noJobs', t: 'text', l: 'With no openings: the words before the email link', fixed: true },
      { n: 'noJobsLink', t: 'plain', l: 'With no openings: the words of the email link', fixed: true },
      { n: 'noJobsAfter', t: 'plain', l: 'With no openings: the words after it', fixed: true },
      { n: 'collegeHeading', t: 'plain', l: 'Heading', part: 'Student placements', seo: 'h2' },
      { n: 'collegeText', t: 'rich', l: 'Text' },
      { n: 'collegeLabel', t: 'plain', l: 'Button label', fixed: true },
      { n: 'collegeHref', t: 'url', l: 'Button link', linkNeeds: 'collegeLabel' },
      { n: 'collegeImg', t: 'image', l: 'Picture' },
      { n: 'whyEyebrow', t: 'plain', l: 'Small line above the heading', part: 'Why work here' },
      { n: 'whyHeading', t: 'plain', l: 'Heading', seo: 'h2' },
      { n: 'whyText', t: 'text', l: 'Text' },
      { n: 'whyLabel', t: 'plain', l: 'Words of the link to the job list', fixed: true },
      {
        n: 'points',
        t: 'repeater',
        l: 'Points (they are numbered by themselves)',
        addLabel: 'point',
        item: [
          { n: 'title', t: 'plain', l: 'Point', seo: 'h2' },
          { n: 'text', t: 'text', l: 'Explanation' },
        ],
      },
    ],
    defaults: {
      heading: 'Careers',
      intro: 'Help children and young people feel safe, build trust and find a sense of belonging in a foster home.',
      label: 'See current openings',
      img: pictureImg('/assets/uploads/2024/10/Hero-Section-scaled.jpg'),
      jobsHeading: 'Current openings',
      noJobs: 'There are no open positions right now. Check back soon or',
      noJobsLink: 'email us your résumé',
      noJobsAfter: 'for future opportunities.',
      collegeHeading: 'In College?',
      collegeText: '<p>We work with a number of colleges across Ontario to help students in the child and youth care field complete their diplomas. Let us know if you would like to do your student placement with us at Safe Harbours.</p>',
      collegeLabel: 'Get in Touch',
      collegeHref: '/contact-us',
      collegeImg: pictureImg('/assets/uploads/2024/11/CollegeKids-NoCircle.png'),
      whyEyebrow: 'Why work here',
      whyHeading: 'Why work with Safe Harbours?',
      whyText: "We offer a range of positions — from full-time roles to flexible, part-time options. Whether you work directly with foster families or support the team behind the scenes, there's a place for you here.",
      whyLabel: 'See current openings',
      points: [
        {
          title: 'Meaningful Impact',
          text: "Every day, you'll make a direct difference for children facing significant challenges. This is work that changes lives — including yours.",
        },
        {
          title: 'Collaborative Environment',
          text: 'Our team runs on trust, compassion, and support. We work together for the best outcomes for children, foster parents, and staff alike.',
        },
        {
          title: 'Growth & Development',
          text: 'Ongoing training and professional development make sure you have the skills and the confidence to thrive in your role.',
        },
      ],
    },
  },
  resources: {
    label: 'Resources page',
    fields: [
      { n: 'lead', t: 'plain', l: 'Small line above the title', part: 'Top of the page' },
      { n: 'heading', t: 'plain', l: 'Title', seo: 'h1' },
      { n: 'intro', t: 'text', l: 'Text under the title' },
      { n: 'bg', t: 'bgimage', l: 'Photo behind the title' },
      { n: 'signUp', t: 'plain', l: 'Heading, first line', part: 'Email sign-up', seo: 'h2' },
      { n: 'signUpMore', t: 'plain', l: 'Heading, second line (optional)' },
    ],
    defaults: {
      lead: 'Safe Harbours',
      heading: 'Resources',
      intro: 'From essential training materials to expert advice on trauma-informed care, our resources are designed to help you provide the best possible care for the children in your home.',
      bg: "url('/assets/uploads/2024/10/blog-hero-scaled.jpg')",
      signUp: 'Sign Up for',
      signUpMore: 'Email Notifications',
    },
  },
  // Older sections whose content is free-form layout markup. The form cannot
  // represent it, so the editor shows the section but offers no fields: every
  // value in it is a layout setting, kept only while it matches what is stored.
  richSection: {
    label: 'Custom section',
    fields: [],
    defaults: {},
    locked: true,
  },
} satisfies Record<string, BlockSpec>;

export type BlockKind = keyof typeof BLOCK_SPECS;

const SPECS: Record<string, BlockSpec> = BLOCK_SPECS;

export const BLOCK_KINDS = Object.keys(BLOCK_SPECS) as BlockKind[];

export function isBlockKind(kind: string): kind is BlockKind {
  return Object.hasOwn(BLOCK_SPECS, kind);
}

/** A section's stored data, or null when it can't be read. */
function dataIn(body: string): Record<string, unknown> | null {
  try {
    const data: unknown = JSON.parse(body);
    return isRecord(data) ? data : null;
  } catch {
    return null;
  }
}

/**
 * The sections of a main page, for a copy of it: each notes which page it was (`look`),
 * because the theme styles some pages in ways of their own. A layout setting like any
 * other: the form doesn't show it, and a save keeps it.
 */
export function withLook(blocks: KindAndBody[], page: string): KindAndBody[] {
  return blocks.map((b) => {
    const data = dataIn(b.body);
    return data ? { ...b, body: JSON.stringify({ ...data, look: page }) } : b;
  });
}

/**
 * Which page's theme settings to draw a campaign page with (ThemeLayout's `name`): the
 * page it is a copy of (withLook), or else the one some of its sections belong to.
 */
export function campaignLook(blocks: KindAndBody[]): string {
  const copied = blocks.map((b) => dataIn(b.body)?.look).find((l) => typeof l === 'string' && findPage(l)) as string | undefined;
  return copied ? themeOf(copied) : (blocks.map((b) => (isBlockKind(b.kind) ? SPECS[b.kind].look : undefined)).find(Boolean) ?? 'landing');
}

// ---------------------------------------------------------------------------
// Cleaning what the editor sends
// ---------------------------------------------------------------------------

export interface KindAndBody {
  kind: string;
  body: string;
}

/** `notes`: what was left out of an accepted save, in words for the editor. */
export type CleanBlocksResult = { ok: true; blocks: KindAndBody[]; notes: string[] } | { ok: false; error: string };

/** Shown to the editor when a save is refused. */
export const UNREADABLE_SAVE = 'One of the sections could not be read, so nothing was saved. Reload the page and try again.';

const MAX_ITEMS = 200;

/** One stored value, as a set key: section type + where the field sits + the value. */
function valueKey(kind: string, path: string, value: unknown): string {
  return `${kind}\u0000${path}\u0000${JSON.stringify(value)}`;
}

/** A whole stored section exactly as stored (its type and its raw data), as a set key. */
function wholeKey(kind: string, body: string): string {
  return `${kind}\u0000\u0000whole\u0000${body}`;
}

/**
 * What the editor form holds for a field that has no stored value: an empty
 * box, an unticked switch, the first choice, no picture, no items. The editor
 * script gets this with each field (specsForEditor). It uses it to leave out a
 * field the section never had and the editor never touched, so a missing value
 * stays missing: sections render a missing value their own way (a banner
 * without `shorten` is narrow), and only the form knows what was touched.
 */
export function formEmptyValue(field: FieldSpec): unknown {
  switch (field.t) {
    case 'toggle':
      return false;
    case 'select':
      return field.opts?.[0]?.[0] ?? '';
    case 'image':
      return {};
    case 'repeater':
      return [];
    default:
      return '';
  }
}

/** A field as the editor script receives it: the spec plus the form's empty state for it. */
export type EditorFieldSpec = FieldSpec & { empty: unknown; item?: EditorFieldSpec[] };

/** The list of section types as handed to the editor script (public/assets/composer.js). */
export function specsForEditor(): Record<string, Omit<BlockSpec, 'fields'> & { fields: EditorFieldSpec[] }> {
  const withEmpty = (f: FieldSpec): EditorFieldSpec => ({ ...f, empty: formEmptyValue(f), item: f.item?.map(withEmpty) });
  return Object.fromEntries(Object.entries(SPECS).map(([kind, spec]) => [kind, { ...spec, fields: spec.fields.map(withEmpty) }]));
}

/**
 * Every field value a page already stores (pass its draft AND published
 * sections). A save uses it to tell a field nobody touched from one an editor
 * changed: an untouched value is kept exactly, so re-saving cannot damage it.
 * A section that cannot be read, or is of an unknown type, is recorded only as
 * a whole.
 */
export function storedValues(blocks: KindAndBody[]): Set<string> {
  const out = new Set<string>();
  const add = (kind: string, fields: FieldSpec[], data: Record<string, unknown>, prefix: string) => {
    for (const [name, value] of Object.entries(data)) {
      const field = fields.find((f) => f.n === name);
      if (field?.t === 'repeater' && Array.isArray(value)) {
        for (const item of value) if (isRecord(item)) add(kind, field.item ?? [], item, `${prefix}${name}[].`);
      } else {
        out.add(valueKey(kind, prefix + name, value));
      }
    }
  };
  for (const b of blocks) {
    // The section as a whole, for the ones this code cannot interpret (see cleanBlocks).
    out.add(wholeKey(b.kind, b.body));
    if (!isBlockKind(b.kind)) continue;
    let data: unknown;
    try {
      data = JSON.parse(b.body);
    } catch {
      continue;
    }
    if (isRecord(data)) add(b.kind, SPECS[b.kind].fields, data, '');
  }
  return out;
}

// Uploaded pictures: the uploader's own fields, holding site paths and srcset
// lists of them ("/media/uploads/a-800.webp 800w, …"). Every address in a list
// is checked, so a list cannot smuggle in an outside address after a valid one.
const IMAGE_SINGLE_KEYS = ['src', 'jpg'];
const IMAGE_LIST_KEYS = ['webp', 'avif', 'webpset', 'jpgset'];
const IMAGE_SINGLE = /^\/(?!\/)[\w\-./%+@~]+$/;
const IMAGE_CANDIDATE = /^\/(?!\/)[\w\-./%+@~]+( [1-9]\d{0,4}[wx])?$/;

function cleanImage(v: unknown): Record<string, unknown> {
  if (!isRecord(v)) return {};
  const out: Record<string, unknown> = {};
  for (const k of IMAGE_SINGLE_KEYS) {
    const s = v[k];
    if (typeof s === 'string' && s !== '' && IMAGE_SINGLE.test(s)) out[k] = s;
  }
  for (const k of IMAGE_LIST_KEYS) {
    const s = v[k];
    if (typeof s === 'string' && s !== '' && s.split(',').every((c) => IMAGE_CANDIDATE.test(c.trim()))) out[k] = s;
  }
  for (const k of ['w', 'h']) {
    const n = v[k];
    if (typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 99999) out[k] = n;
    else if (typeof n === 'string' && /^[1-9]\d{0,4}$/.test(n)) out[k] = n;
  }
  if (typeof v.alt === 'string') out.alt = toPlainText(v.alt);
  return out;
}

// An uploaded background: exactly the url('/…') the editor writes after an upload.
const BG_IMAGE = /^url\('\/(?!\/)[\w\-./%+@~]+'\)$/;

/** A link address; with `hosts`, an https address on one of those sites (an embed), else nothing. */
function cleanUrl(v: string, { hosts, path }: FieldSpec): string {
  // Google Maps hands out a whole <iframe …>: take the address out of it.
  const embed = hosts ? /<iframe\b[^>]*?\ssrc=(["'])(.*?)\1/i.exec(v)?.[2].replace(/&amp;/g, '&') : undefined;
  const url = sanitizeUrl(completeUrl(embed ?? v));
  if (!hosts || !url) return url;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && hosts.includes(u.hostname) && (!path || u.pathname.startsWith(path)) ? url : '';
  } catch {
    return '';
  }
}

/** A day as YYYY-MM-DD, or '' when it is blank or not a real day (2026-02-30). */
export function cleanDate(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
  if (!m) return '';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const day = new Date(Date.UTC(y, mo - 1, d));
  return day.getUTCFullYear() === y && day.getUTCMonth() === mo - 1 && day.getUTCDate() === d ? m[0] : '';
}

function cleanValue(field: FieldSpec, v: unknown): unknown {
  switch (field.t) {
    case 'plain':
    case 'text':
      return typeof v === 'string' ? toPlainText(v) : '';
    case 'rich':
      return typeof v === 'string' ? sanitizeRich(v) : '';
    case 'url':
      return typeof v === 'string' ? cleanUrl(v, field) : '';
    case 'toggle':
      return v === true;
    case 'date':
      return typeof v === 'string' ? cleanDate(v) : '';
    case 'select': {
      const values = (field.opts ?? []).map((o) => o[0]);
      return typeof v === 'string' && values.includes(v) ? v : (values[0] ?? '');
    }
    case 'image':
      return cleanImage(v);
    case 'bgimage':
      return typeof v === 'string' && BG_IMAGE.test(v) ? v : '';
    case 'repeater':
      return [];
  }
}

function cleanRecord(
  kind: string,
  fields: FieldSpec[],
  data: Record<string, unknown>,
  prefix: string,
  stored: Set<string>,
  defaults: Record<string, unknown> | undefined,
  notes: string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(data)) {
    const path = prefix + name;
    const field = fields.find((f) => f.n === name);
    if (!field) {
      // A layout setting the editor does not show (a background, a variant
      // class, an older section's markup). It is never new: keep it only if the
      // page already stores it, or it is what a new section of this type starts with.
      const isDefault = defaults !== undefined && Object.hasOwn(defaults, name) && JSON.stringify(defaults[name]) === JSON.stringify(value);
      if (isDefault || stored.has(valueKey(kind, path, value))) out[name] = value;
      continue;
    }
    if (field.t === 'repeater') {
      const items = Array.isArray(value) ? value.slice(0, MAX_ITEMS).filter(isRecord) : [];
      out[name] = items.map((item) => cleanRecord(kind, field.item ?? [], item, `${path}[].`, stored, undefined, notes));
      continue;
    }
    // Unchanged since it was stored → keep exactly. Changed → clean by its kind.
    const kept = stored.has(valueKey(kind, path, value)) ? value : cleanValue(field, value);
    out[name] = kept;
    if (field.t === 'url' && kept === '' && typeof value === 'string' && value.trim() !== '') {
      notes.push(field.hosts
        ? `The address in “${SPECS[kind].label}” can’t be shown on this site, so it was left out. ${field.path ? 'Paste the “Embed a map” code from Google Maps.' : `It must be an https:// address on ${field.hosts[0]}.`}`
        : `“${field.l}” in “${SPECS[kind].label}” isn’t an address this site can use, so it was left out: ${value.trim().slice(0, 80)}`);
    }
  }
  return out;
}

/**
 * Clean the sections an editor sends before they are stored as the draft.
 * A section of an unknown type, or one that cannot be read, is kept only if it
 * is exactly what the page already stores; otherwise the whole save is refused
 * (nothing is stored). Never stores something new that it could not check.
 */
export function cleanBlocks(input: unknown, stored: Set<string>): CleanBlocksResult {
  if (!Array.isArray(input)) return { ok: false, error: UNREADABLE_SAVE };
  const blocks: KindAndBody[] = [];
  const notes: string[] = [];
  for (const entry of input) {
    if (!isRecord(entry) || typeof entry.kind !== 'string' || typeof entry.body !== 'string') {
      return { ok: false, error: UNREADABLE_SAVE };
    }
    const kind = entry.kind;
    let data: unknown;
    try {
      data = isBlockKind(kind) ? JSON.parse(entry.body) : undefined;
    } catch {
      data = undefined;
    }
    if (!isBlockKind(kind) || !isRecord(data)) {
      // A section this code cannot interpret: a type it does not know, or data
      // it cannot read (the old cleaner left some like that). The same rule as
      // for a field: exactly what is stored is kept, untouched, so the rest of
      // the page can still be edited. Anything else refuses the save.
      if (!stored.has(wholeKey(kind, entry.body))) return { ok: false, error: UNREADABLE_SAVE };
      blocks.push({ kind, body: entry.body });
      continue;
    }
    const spec = SPECS[kind];
    blocks.push({ kind, body: JSON.stringify(cleanRecord(kind, spec.fields, data, '', stored, spec.defaults, notes)) });
  }
  return { ok: true, blocks, notes };
}

/** Jump links skip sections whose last item an editor has removed. */
export function firstWithItems(blocks: KindAndBody[], kind: BlockKind, field: string): number {
  return blocks.findIndex(block => {
    if (block.kind !== kind) return false;
    const items = dataIn(block.body)?.[field];
    return Array.isArray(items) && items.length > 0;
  });
}

/* The confirmation page can start with an empty hero. Share the fallback
   with the editor's heading audit so it describes the rendered page. */
export function confirmationTitle(blocks: KindAndBody[]): number {
  if (hasEarlierH1(blocks, blocks.length)) return -1;
  return blocks.findIndex(block => {
    if (block.kind !== 'banner') return false;
    const heading = dataIn(block.body)?.heading;
    return typeof heading === 'string' && !!heading.trim();
  });
}

/** True when a section before `index` already renders a main heading (H1). */
export function hasEarlierH1(blocks: KindAndBody[], index: number, jobDetail = false): boolean {
  for (let i = 0; i < index && i < blocks.length; i++) {
    const b = blocks[i];
    if (!isBlockKind(b.kind) || (jobDetail && b.kind === 'textBlock')) continue;
    const h1Field = SPECS[b.kind].fields.find((f) => f.seo === 'h1');
    if (!h1Field) continue;
    const value = dataIn(b.body)?.[h1Field.n];
    if (typeof value === 'string' && value.trim() !== '') return true;
  }
  return false;
}
