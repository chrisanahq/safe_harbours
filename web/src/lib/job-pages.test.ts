import { describe, expect, it } from 'vitest';
import { JOB_KIND, isClosed, jobDescriptionHtml, jobOf, jobPostingSchema, openings, payAmount, payText, type JobSection } from './job-pages';

const section = (data: object) => ({ kind: JOB_KIND, body: JSON.stringify(data) });

const JOB: JobSection = {
  title: 'Child and Youth Worker',
  intro: '<p>We are hiring.</p>',
  city: 'Hamilton',
  employment: 'FULL_TIME,PART_TIME',
  payFrom: '24',
  payTo: '25',
  payPer: 'HOUR',
  posted: '2026-08-19',
  closes: '',
};

describe('a job page', () => {
  it('is a page with a job section, whose text values are read', () => {
    expect(jobOf([{ kind: 'text', body: '{}' }])).toBeNull();
    expect(jobOf([{ kind: 'text', body: '{}' }, section({ title: 'Cook', payFrom: 24, bg: ['x'] })])).toEqual({ title: 'Cook' });
    expect(jobOf([{ kind: JOB_KIND, body: 'not json' }])).toEqual({});
  });

  it('closes after its closing day, in the office’s time zone', () => {
    expect(isClosed({ closes: '2026-12-08' }, '2026-12-08')).toBe(false);
    expect(isClosed({ closes: '2026-12-08' }, '2026-12-09')).toBe(true);
    expect(isClosed({ closes: '' }, '2099-01-01')).toBe(false);
    expect(isClosed({ closes: 'soon' }, '2099-01-01')).toBe(false);
  });

  it('shows its pay as typed, when it is a plain amount', () => {
    expect(payAmount('$24.50')).toBe(24.5);
    expect(payAmount('52,000')).toBe(52000);
    expect(payAmount('about 24')).toBeNull();
    expect(payText(JOB)).toBe('$24 to $25/hr');
    expect(payText(JOB, 'long')).toBe('$24 to $25 per hour');
    expect(payText({ payFrom: '52000', payPer: 'YEAR' })).toBe('$52,000/yr');
    expect(payText({ payFrom: '52000', payPer: 'YEAR' }, 'long')).toBe('$52,000 per year');
    expect(payText({ payFrom: '24.5', payTo: '20' })).toBe('$24.50/hr');
    expect(payText({ payFrom: '24.5', payTo: '20' }, 'long')).toBe('$24.50 per hour');
    expect(payText({})).toBe('');
    expect(payText({}, 'long')).toBe('');
  });
});

describe('what search engines are told', () => {
  const blocks = [
    section(JOB),
    { kind: 'cta', body: JSON.stringify({ heading: 'Before you start', body: '<p>Checks are required.</p>', label: 'Start Application', href: '#apply' }) },
    { kind: 'faqs', body: JSON.stringify({ heading: 'Questions & answers', items: [{ q: 'Paid work only?', a: '<p>No.</p>' }] }) },
  ];
  const schema = (job: JobSection, today = '2026-12-08') =>
    jobPostingSchema({ job, pageTitle: 'Page', blocks: [section(job), ...blocks.slice(1)], url: 'https://www.example.org/careers/cyw', today, directApply: true });

  it('describes the job from the whole page: the intro, then every other section’s text, but not button labels', () => {
    expect(jobDescriptionHtml(blocks)).toBe(
      ['<p>We are hiring.</p>', '<p>Before you start</p>', '<p>Checks are required.</p>', '<p>Questions &amp; answers</p>', '<p>Paid work only?</p>', '<p>No.</p>'].join('\n'),
    );
  });

  it('gives Google the job, its place, its pay and its types', () => {
    expect(schema(JOB)).toMatchObject({
      '@type': 'JobPosting',
      title: 'Child and Youth Worker',
      datePosted: '2026-08-19',
      employmentType: ['FULL_TIME', 'PART_TIME'],
      jobLocation: { address: { addressLocality: 'Hamilton', addressRegion: 'ON', addressCountry: 'CA' } },
      baseSalary: { currency: 'CAD', value: { minValue: 24, maxValue: 25, unitText: 'HOUR' } },
      directApply: true,
      url: 'https://www.example.org/careers/cyw',
    });
    expect(schema(JOB)).not.toHaveProperty('validThrough');
    expect(schema({ ...JOB, employment: 'PART_TIME', payTo: '', closes: '2026-12-31' })).toMatchObject({
      employmentType: 'PART_TIME',
      validThrough: '2026-12-31T23:59:59-05:00',
      baseSalary: { value: { value: 24 } },
    });
  });

  it('tells it nothing once the job has closed, or without a posting date', () => {
    expect(schema({ ...JOB, closes: '2026-12-07' })).toBeNull();
    expect(schema({ ...JOB, posted: '' })).toBeNull();
    expect(schema({ ...JOB, posted: '2026-02-30' })).toBeNull();
  });
});

describe('Current Openings', () => {
  it('lists the open jobs, newest first', () => {
    const page = (slug: string, job: JobSection) => ({ slug, title: `${slug} page`, blocks: [section(job)] });
    const list = openings(
      [page('old', { ...JOB, posted: '2026-01-01' }), page('closed', { ...JOB, closes: '2026-01-01' }), page('new', { title: '', posted: '2026-11-01', city: '' })],
      '2026-12-08',
    );
    expect(list).toEqual([
      { slug: 'new', title: 'new page', location: 'Ontario', pay: '', employment: 'Full-time and part-time', posted: '2026-11-01' },
      { slug: 'old', title: 'Child and Youth Worker', location: 'Hamilton, ON', pay: '$24 to $25/hr', employment: 'Full-time and part-time', posted: '2026-01-01' },
    ]);
  });
});
