// What the middleware does on a visit: redirects from the table, and publishing what is due.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, settled } from '../test/cloudflare-workers';
import { testDb } from '../test/d1';
import { getPageStrict, savePageDraft } from './lib/landing-pages';
import { publishLater } from './lib/later';
import { saveRedirect } from './lib/redirects';
import { onRequest } from './middleware';

beforeEach(() => { Object.assign(env, { DB: testDb().d1, ADMIN_TOKEN: 'pw' }); });
afterEach(() => { for (const k of ['DB', 'ADMIN_TOKEN']) Reflect.deleteProperty(env, k); });

/** Where a visit ends up: the redirect's target, or 'the page'. */
async function visit(path: string, signedIn = false) {
  const url = new URL(path, 'https://x.example');
  const request = new Request(url, { headers: signedIn ? { cookie: 'sh_admin=pw' } : {} });
  const context = { request, url, locals: {}, routePattern: '/[...slug]' } as unknown as Parameters<typeof onRequest>[0];
  const res = await onRequest(context, () => Promise.resolve(new Response('the page')));
  return res && (res.headers.get('Location') ?? (await res.text()));
}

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

describe('a page that was to go live by now', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('does because someone visits, whatever page they ask for', async () => {
    vi.useFakeTimers({ now: new Date('2027-03-01T15:00:00Z') });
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
