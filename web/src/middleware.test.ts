// What the middleware does on a visit: redirects from the table, and publishing what is due.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, settled } from '../test/cloudflare-workers';
import { testDb } from '../test/d1';
import { getPageStrict, getPublishedPageCached, savePageDraft } from './lib/landing-pages';
import { publishLater } from './lib/later';
import { publishDraft } from './lib/publish';
import { invalidateRedirectCache, saveRedirect } from './lib/redirects';
import { onRequest } from './middleware';

let db: ReturnType<typeof testDb>;
beforeEach(() => {
  db = testDb();
  Object.assign(env, { DB: db.d1, ADMIN_TOKEN: 'pw' });
  // What is remembered between visits goes by the clock, so it only moves forward in this file.
  vi.useFakeTimers({ now: new Date('2027-01-01T15:00:00Z') });
});
afterEach(() => { for (const k of ['DB', 'ADMIN_TOKEN']) Reflect.deleteProperty(env, k); vi.useRealTimers(); });

/** Where a visit ends up: the redirect's target, or 'the page'. */
async function visit(path: string, signedIn = false, answer = () => Promise.resolve(new Response('the page'))) {
  const url = new URL(path, 'https://x.example');
  const request = new Request(url, { headers: signedIn ? { cookie: 'sh_admin=pw' } : {} });
  const context = { request, url, locals: {}, routePattern: '/[...slug]' } as unknown as Parameters<typeof onRequest>[0];
  const res = await onRequest(context, answer);
  return res && (res.headers.get('Location') ?? (await res.text()));
}

it('replaces cached HTML from before the shared styles were deployed, then reuses the new page', async () => {
  let cached = new Response('old HTML without the tokens');
  const cache = {
    match: () => Promise.resolve(cached.clone()),
    put: (_key: Request, response: Response) => { cached = response; return Promise.resolve(); },
  };
  vi.stubGlobal('caches', { default: cache });
  try {
    const render = vi.fn(() => Promise.resolve(new Response('current HTML', { headers: { 'Content-Type': 'text/html' } })));
    expect(await visit('/about-fostering', false, render)).toBe('current HTML');
    expect(await visit('/about-fostering', false, render)).toBe('current HTML');
    expect(render).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe('a redirected address', () => {
  it('takes the visitor’s query along, unless the redirect has its own', async () => {
    await saveRedirect('/old', '/new', 301);
    await saveRedirect('/part', '/new#form', 301);
    await saveRedirect('/ad', '/new?utm_source=paper', 301);
    expect(await visit('/old?gclid=abc&utm_source=x%20y')).toBe('/new?gclid=abc&utm_source=x%20y');
    expect(await visit('/part?gclid=abc')).toBe('/new?gclid=abc#form');
    expect(await visit('/ad?utm_source=other')).toBe('/new?utm_source=paper');
    expect(await visit('/old')).toBe('/new');
  });

  it('shows a signed-in editor the draft of the page there, and nobody else', async () => {
    await saveRedirect('/old', '/new', 301);
    expect(await visit('/old?preview=1', true)).toBe('the page');
    expect(await visit('/old', true)).toBe('/new');
    expect(await visit('/old?preview=1')).toBe('/new?preview=1');
  });
});

describe('an address that changed a moment ago, in a copy of the Worker that remembers otherwise', () => {
  /** What an editor does in another copy: this one is not told. */
  let elsewhere: typeof import('./lib/page-actions');
  /** A visit answered as the catch-all route does: the page live at the address, or "page not found". */
  const ask = (path: string) => visit(path, false, async () => {
    const page = await getPublishedPageCached(path.slice(1));
    return page ? new Response(page.title) : new Response('Not found', { status: 404, headers: { 'content-type': /\.\w+$/.test(path) ? 'text/plain' : 'text/html' } });
  });
  /** Every address a visitor goes through, and what they end up with. */
  const follow = async (path: string) => {
    const way = [path];
    while (way.length < 9 && way.at(-1)?.startsWith('/')) way.push((await ask(way.at(-1) ?? '')) ?? '');
    return way.join(' ');
  };
  const later = (seconds: number) => vi.advanceTimersByTime(seconds * 1000);

  beforeEach(async () => {
    vi.resetModules();
    Object.assign((await import('../test/cloudflare-workers')).env, env);
    elsewhere = await import('./lib/page-actions');
    invalidateRedirectCache();
    await savePageDraft({ slug: 'spring', title: 'Spring', description: '', blocks: [], noindex: false, inNav: false });
    await publishDraft('campaign', 'spring', '');
  });

  it('leads on within 5 seconds, there and back, and never in a circle', async () => {
    expect(await ask('/no-such-page')).toBe('Not found');
    later(1);
    await elsewhere.changeAddress('campaign', 'spring', 'summer');
    later(4);
    expect(await follow('/spring')).toBe('/spring /summer Spring');
    expect(await follow('/Spring')).toBe('/Spring /spring /summer Spring');
    later(1);
    await elsewhere.changeAddress('campaign', 'summer', 'spring');
    for (let i = 0; i < 4; i++) { expect(await follow('/spring')).toMatch(/Spring$|Not found$/); later(1); }
    expect(await follow('/spring')).toBe('/spring Spring');
    expect(await follow('/summer')).toBe('/summer /spring Spring');
  });

  it('still leads on when the redirects can’t be read', async () => {
    await saveRedirect('/old', '/spring', 301);
    expect(await ask('/old')).toBe('/spring');
    db.sqlite.exec('DROP TABLE redirects');
    later(600);
    expect(await ask('/old')).toBe('/spring');
    expect(await ask('/no-such-page')).toBe('Not found');
  });

  it('is looked up at most once in 5 seconds, however many unknown addresses are asked for, and not for a file', async () => {
    await ask('/no-such-page');
    const asked = vi.spyOn(db.d1, 'prepare');
    const reads = () => asked.mock.calls.filter(([sql]) => sql.includes('FROM redirects')).length;
    later(6);
    await ask('/wp-login.php');
    expect(reads()).toBe(0);
    await Promise.all(Array.from({ length: 20 }, (_, i) => ask(`/unknown-${i}`)));
    later(4);
    for (let i = 20; i < 30; i++) await ask(`/unknown-${i}`);
    expect(reads()).toBe(1);
    later(1);
    await ask('/unknown-30');
    expect(reads()).toBe(2);
  });
});

describe('a page that was to go live by now', () => {
  it('does because someone visits, whatever page they ask for', async () => {
    vi.setSystemTime(new Date('2027-03-01T15:00:00Z'));
    await savePageDraft({ slug: 'spring', title: 'Spring', description: '', blocks: [], noindex: false, inNav: false });
    await publishLater('campaign', 'spring', '2027-03-02', '09:00', '');
    await visit('/our-story');
    await settled();
    expect(await getPageStrict('spring', 'published')).toBeNull();
    vi.setSystemTime(new Date('2027-03-02T14:00:01Z'));
    expect(await visit('/our-story')).toBe('the page');
    await settled();
    expect((await getPageStrict('spring', 'published'))?.title).toBe('Spring');
  });
});
