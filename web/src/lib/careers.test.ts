import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { youthWorker } from '../../test/child-and-youth-worker';
import { env, settled } from '../../test/cloudflare-workers';
import { POST } from '../pages/api/apply';
import { currentJobPage, jobPages, openJob } from './careers';
import type { FaqsData, TextBlockData } from './content';
import { todayInOrg } from './dates';
import { jobDescriptionHtml, jobOf, jobPostingSchema, locationText, openings, workLocations } from './job-pages';

const posting = {
  slug: 'child-and-youth-worker', posted: '2026-03-01', closes: null,
  advert: {
    title: 'Child and Youth Worker', intro: 'Help <everyone> & listen.', locations: ['Hamilton', 'Grimsby', 'Stoney Creek'],
    commute: 'Hamilton', employment: 'FULL_TIME,PART_TIME', payFrom: 2400, payTo: 2500, payPer: 'HOUR',
    hours: '20 to 40 per week', schedule: 'Rotating shifts', duties: 'Listen\nSupport',
    requirements: 'Experience', additional: '', youthWork: true, vacancy: true,
  },
};
const code = () => `web_${crypto.randomUUID().replaceAll('-', '')}${'X'.repeat(11)}`;
const response = (jobs: unknown[]) => Response.json({ jobs });

beforeEach(() => {
  Object.assign(env, {
    FILEDROP_URL: 'https://service.example', FILEDROP_CONNECTION_CODE: code(), FILEDROP_JOB_POSTINGS: 'on',
    FILEDROP_JOB_APPLICATIONS: 'on', TURNSTILE_SECRET_KEY: 'test', RESEND_TOKEN: 'test',
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete env.FILEDROP_URL;
  delete env.FILEDROP_CONNECTION_CODE;
  delete env.FILEDROP_JOB_POSTINGS;
  delete env.FILEDROP_JOB_APPLICATIONS;
  delete env.TURNSTILE_SECRET_KEY;
  delete env.RESEND_TOKEN;
});

describe('careers website', () => {
  it('builds the same job, lists, notes and expandable questions as the edited campaign', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([youthWorker])));
    const page = await currentJobPage(youthWorker.slug);
    if (!page) throw new Error('missing job');
    expect(page.description).toBe('Apply for the Child and Youth Worker role in Hamilton, Grimsby and Stoney Creek at $24 to $25 per hour.');
    expect(page.blocks.map((b) => b.kind)).toEqual(['jobApplication', 'textBlock', 'textBlock', 'faqs']);
    const job = jobOf(page.blocks);
    if (!job) throw new Error('missing job details');
    const duties = JSON.parse(page.blocks[1].body) as TextBlockData;
    const qualifications = JSON.parse(page.blocks[2].body) as TextBlockData;
    const questions = JSON.parse(page.blocks[3].body) as FaqsData;
    expect(job).toMatchObject({ general: false, city: 'Hamilton', locations: youthWorker.advert.locations });
    expect(job.intro?.match(/<p>/g)).toHaveLength(3);
    expect(job.intro).toMatch(/^<p>We’re hiring for an existing vacancy\.<\/p><p>You’ll be/);
    expect(job.intro).toContain('</p><p>Applying takes <strong>about 10 minutes</strong>.');
    expect(duties.heading).toBe('What you’ll do');
    expect(duties.body?.match(/<li>/g)).toHaveLength(6);
    expect(qualifications.heading).toBe('What you’ll need');
    expect(qualifications.body?.match(/<li>/g)).toHaveLength(3);
    expect(qualifications.body?.match(/<p>/g)).toHaveLength(2);
    expect(qualifications.body).toContain('commute to Hamilton, ON.</li></ul><p>First Aid');
    expect(qualifications.body).toContain('</p><p>Ontario regulations');
    expect(questions.heading).toBe('Common questions');
    expect(questions.items?.map(({ q }) => q)).toEqual([
      'Does volunteer experience count?', 'What training will I receive?', 'Can I work part-time?',
    ]);
    expect(questions.items?.[0].a).toContain('<p>Yes. Placements');
    expect(questions.items?.[2].a).toContain('20 to 40 hours');
    const description = jobDescriptionHtml(page.blocks);
    expect(description).toContain('existing vacancy');
    expect(description).toContain('PRIDE training');
    expect(description).not.toMatch(/\*\*|Q: |A: |Start Application/);
    expect(jobPostingSchema({ job, blocks: page.blocks, pageTitle: page.title, url: '/careers/' + page.slug,
      today: todayInOrg(), directApply: true })).toMatchObject({ description, title: youthWorker.advert.title, directApply: true });
  });

  it('keeps a future role and its annual salary intact even with a long town list', async () => {
    const locations = ['Hamilton', 'Stoney Creek', 'Grimsby', 'Burlington', 'Niagara Falls', 'St. Catharines', 'Niagara-on-the-Lake'];
    const advert = {
      ...posting.advert, title: 'Family Support\nCoordinator', vacancy: false, locations,
      payFrom: 5200000, payTo: 5200000, payPer: 'YEAR',
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([{ ...posting, advert }])));
    const [page] = await jobPages();
    expect(page.description).toBe('Apply for future Family Support Coordinator roles in Hamilton, Stoney Creek, Grimsby, Burlington, Niagara Falls, St. Catharines and Niagara-on-the-Lake at $52,000 per year.');
  });

  it('keeps a plain title and ends after the town if the pay cannot be displayed', async () => {
    const advert = {
      ...posting.advert, title: 'Cook <Weekends>', locations: ['Hamilton'],
      payFrom: 1_000_000_000, payTo: 1_000_000_000,
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([{ ...posting, advert }])));
    const [page] = await jobPages();
    expect(page.description).toBe('Apply for the Cook <Weekends> role in Hamilton.');
  });

  it('escapes the copy, keeps disclosures visible and leaves incomplete questions intact', async () => {
    const advert = {
      ...posting.advert, vacancy: false, intro: 'Work **<here> & there**.',
      duties: '• Help **<everyone>**\n- Listen\n– Support',
      requirements: 'A & B\r\n\u00a0\r\nRead <this>.',
      additional: 'Public notice\r\nQ: Is <this> safe?\r\nA: **Yes** & <no>.\r\nQ: Unanswered?\r\nKeep this visible.',
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([{ ...posting, advert }])));
    const [page] = await jobPages();
    expect(page.description).toBe('Apply for future Child and Youth Worker roles in Hamilton, Grimsby and Stoney Creek at $24 to $25 per hour.');
    expect(jobOf(page.blocks)?.intro).toContain('There is no current vacancy.</p><p>Work <strong>&lt;here&gt; &amp; there</strong>.');
    expect(JSON.parse(page.blocks[1].body)).toMatchObject({ body: '<ul><li>Help <strong>&lt;everyone&gt;</strong></li><li>Listen</li><li>Support</li></ul>' });
    expect(JSON.parse(page.blocks[2].body)).toMatchObject({ body: '<ul><li>A &amp; B</li></ul><p>Read &lt;this&gt;.</p>' });
    expect(JSON.parse(page.blocks[3].body)).toMatchObject({ body: '<ul><li>Public notice</li><li>Q: Unanswered?</li><li>Keep this visible.</li></ul>' });
    expect(JSON.parse(page.blocks[4].body)).toMatchObject({ items: [{ q: 'Is <this> safe?', a: '<p><strong>Yes</strong> &amp; &lt;no&gt;.</p>' }] });
    expect(jobDescriptionHtml(page.blocks)).toContain('Is &lt;this&gt; safe?');
  });

  it('pairs only adjacent questions and answers and keeps the following disclosure visible', async () => {
    const advert = {
      ...posting.advert, intro: 'Pay starts at $24** during training, **full-time** available. ***Note***',
      duties: '* **Help**',
      additional: 'Q: Parking?\n \nA: Separate note\nQ: Can I work **part-time**?\nA: Yes.\nPublic notice.',
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([{ ...posting, advert }])));
    const [page] = await jobPages();
    expect(jobOf(page.blocks)?.intro).toContain('Pay starts at $24** during training, <strong>full-time</strong> available. ***Note***');
    expect(JSON.parse(page.blocks[1].body)).toMatchObject({ body: '<ul><li><strong>Help</strong></li></ul>' });
    expect(JSON.parse(page.blocks[3].body)).toMatchObject({ body: '<ul><li>Q: Parking?</li><li>A: Separate note</li><li>Public notice.</li></ul>' });
    expect(JSON.parse(page.blocks[4].body)).toMatchObject({ items: [{ q: 'Can I work part-time?', a: '<p>Yes.</p>' }] });
  });

  it('does not publish a vacancy statement by itself as a job description', async () => {
    const advert = { ...posting.advert, intro: '  ', duties: '', requirements: '' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([{ ...posting, advert }])));
    await expect(currentJobPage(posting.slug)).rejects.toThrow('Invalid posting');
  });

  it('uses a server-only connection and shows each location while retaining the commute destination', async () => {
    const read = vi.fn<typeof fetch>().mockResolvedValue(response([posting]));
    vi.stubGlobal('fetch', read);
    const pages = await jobPages();
    expect(read.mock.calls[0][0]).toBe('https://service.example/api/website/jobs');
    expect(read.mock.calls[0][1]).toMatchObject({
      redirect: 'manual', cache: 'no-store', headers: { Authorization: `Bearer ${String(env.FILEDROP_CONNECTION_CODE)}` },
    });
    expect(JSON.stringify(pages)).not.toContain(env.FILEDROP_CONNECTION_CODE);
    expect(await jobPages()).toEqual(pages);
    expect(read).toHaveBeenCalledTimes(1);
    const page = pages[0];
    const job = jobOf(page.blocks);
    if (!job) throw new Error('missing job');
    expect(locationText(job)).toBe('Hamilton, ON');
    expect(job.intro).toContain('&lt;everyone&gt; &amp;');
    expect(openings(pages, todayInOrg())[0]).toMatchObject({ location: 'Hamilton, Grimsby, Stoney Creek, ON', pay: '$24 to $25/hr' });
    const schema = jobPostingSchema({ job, blocks: page.blocks, pageTitle: page.title, today: todayInOrg(), url: '/careers/test', directApply: true });
    expect(schema?.jobLocation).toHaveLength(3);
  });

  it('extracts the three towns from the existing campaign without changing its commute question', () => {
    const job = jobOf([
      { kind: 'jobApplication', body: '{"city":"Hamilton"}' },
      { kind: 'largeList', body: '{"items":[{"heading":"Location","text":"Hamilton, Grimsby, Stoney Creek"}]}' },
    ]);
    expect(workLocations(job ?? {})).toBe('Hamilton, Grimsby, Stoney Creek, ON');
    expect(locationText(job ?? {})).toBe('Hamilton, ON');
  });

  it('keeps the final Toronto day open and checks again on the next read', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(response([{ ...posting, closes: todayInOrg() }]))
      .mockResolvedValueOnce(response([{ ...posting, closes: '2020-01-01' }]))
      .mockResolvedValueOnce(response([])));
    expect(await openJob(posting.slug)).toBeTruthy();
    expect(await openJob(posting.slug)).toBeNull();
    expect(await openJob(posting.slug)).toBeNull();
  });

  describe('while FileDrop is paused', () => {
    const store = new Map<string, string>();
    const paused = () => new Response('{"code":"being_updated"}', { status: 503 });
    beforeEach(() => {
      store.clear();
      vi.useFakeTimers({ now: new Date('2026-12-27T15:00:00Z') });
      env.MEDIA = {
        put: (key: string, value: string) => { store.set(key, value); return Promise.resolve(); },
        get: (key: string) => Promise.resolve(store.has(key) ? { json: () => Promise.resolve(JSON.parse(store.get(key) ?? '')) } : null),
      };
    });
    afterEach(() => { delete env.MEDIA; vi.useRealTimers(); });

    it.each([
      ['answers that it is being updated', () => Promise.resolve(paused())],
      ['cannot be reached', () => Promise.reject(new Error('timeout'))],
    ])('keeps showing the last jobs when it %s, but never counts them as open for applying', async (_what, down) => {
      const read = vi.fn<() => Promise<Response>>().mockResolvedValueOnce(response([posting])).mockImplementation(down);
      vi.stubGlobal('fetch', read);
      expect((await jobPages())[0].paused).toBeUndefined();
      await settled();
      vi.advanceTimersByTime(60_000);
      const page = await currentJobPage(posting.slug);
      expect(page).toMatchObject({ slug: posting.slug, paused: true });
      expect(openings(await jobPages(), todayInOrg())).toHaveLength(1);
      await expect(openJob(posting.slug)).rejects.toThrow('Job listings unavailable');
    });

    it('goes back to the real list as soon as it answers', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response([posting])).mockResolvedValueOnce(paused()).mockResolvedValueOnce(response([])));
      await jobPages();
      await settled();
      vi.advanceTimersByTime(60_000);
      expect(await jobPages()).toHaveLength(1);
      vi.advanceTimersByTime(60_000);
      expect(await jobPages()).toHaveLength(0);
    });

    it('shows nothing old, and nothing from another connection, and never stores the code', async () => {
      const read = vi.fn<() => Promise<Response>>().mockResolvedValueOnce(response([posting])).mockImplementation(() => Promise.resolve(paused()));
      vi.stubGlobal('fetch', read);
      await jobPages();
      await settled();
      const first = String(env.FILEDROP_CONNECTION_CODE);
      expect([...store.values()].join()).not.toContain(first);
      env.FILEDROP_CONNECTION_CODE = code();
      await expect(jobPages()).rejects.toThrow('Job listings unavailable');
      env.FILEDROP_CONNECTION_CODE = first;
      vi.advanceTimersByTime(25 * 60 * 60_000);
      await expect(jobPages()).rejects.toThrow('Job listings unavailable');
    });

    it('says a job it has not heard of is unavailable, not closed', async () => {
      vi.stubGlobal('fetch', vi.fn<() => Promise<Response>>().mockResolvedValueOnce(response([])).mockImplementation(() => Promise.resolve(paused())));
      await jobPages();
      await settled();
      vi.advanceTimersByTime(60_000);
      expect(await jobPages()).toEqual([]);
      await expect(currentJobPage(posting.slug)).rejects.toThrow('Job listings unavailable');
    });

    it('answers without waiting for the bucket, whether it is storing or reading', async () => {
      const stuck = Promise.withResolvers<null>();
      env.MEDIA = { put: () => stuck.promise, get: () => stuck.promise };
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response([posting])).mockResolvedValueOnce(paused()));
      expect(await jobPages()).toHaveLength(1);
      vi.advanceTimersByTime(60_000);
      const answer = expect(jobPages()).rejects.toThrow('Job listings unavailable');
      await vi.advanceTimersByTimeAsync(2000);
      await answer;
      stuck.resolve(null);
      await settled();
    });

    it('does not hide a refusal behind the kept list', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response([posting])).mockResolvedValueOnce(new Response(null, { status: 401 })));
      await jobPages();
      await settled();
      vi.advanceTimersByTime(60_000);
      await expect(jobPages()).rejects.toThrow('Job listings unavailable');
    });
  });

  it('distinguishes an unreadable job from a closed one when its neighbours are valid', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([posting, { ...posting, slug: 'cook', advert: {} }])));
    await expect(currentJobPage('cook')).rejects.toThrow('Invalid posting');
  });

  it('keeps valid positions available and refuses redirect responses', async () => {
    const read = vi.fn()
      .mockResolvedValueOnce(response([{ ...posting, slug: '../bad' }, posting]))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: 'https://other.example' } }));
    vi.stubGlobal('fetch', read);
    expect(await jobPages()).toHaveLength(1);
    await expect(openJob(posting.slug)).rejects.toThrow('Job listings unavailable');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('treats missing credentials and a broken feed as unavailable', async () => {
    const read = vi.fn().mockResolvedValue(response([{ ...posting, slug: '../test' }]));
    vi.stubGlobal('fetch', read);
    await expect(jobPages()).rejects.toThrow('Invalid posting');
    delete env.FILEDROP_CONNECTION_CODE;
    await expect(jobPages()).rejects.toThrow('configuration');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it.each([410, 503])('sends nothing to HR or intake if an ad disappears or the feed fails (%i)', async (status) => {
    const read = vi.fn()
      .mockResolvedValueOnce(response([posting]))
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(status === 410 ? response([]) : new Response(null, { status: 500 }));
    vi.stubGlobal('fetch', read);
    expect(await openJob(posting.slug)).toBeTruthy();
    const body = new FormData();
    for (const [key, value] of Object.entries({
      job: posting.slug, first: 'Test', last: 'Candidate', email: 'test@example.org', phone: '9055550100', token: 'ok',
    })) body.set(key, value);
    body.set('resume', new File(['%PDF-1.7'], 'resume.pdf', { type: 'application/pdf' }));
    const request = new Request('https://site.example/api/apply', { method: 'POST', body });
    const result = await POST({ request, clientAddress: '127.0.0.1', locals: {} } as Parameters<typeof POST>[0]);
    expect(result.status).toBe(status);
    expect(await result.json()).toMatchObject(status === 410 ? { ok: false, closed: true } : { ok: false });
    expect(read).toHaveBeenCalledTimes(3);
  });
});
