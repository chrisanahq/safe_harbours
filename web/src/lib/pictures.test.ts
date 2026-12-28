// The picture library on a real SQLite database with the site's own tables, and a
// bucket that behaves like R2 for what the library uses.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../test/cloudflare-workers';
import { testDb } from '../../test/d1';
import { DELETE, GET, POST } from '../pages/api/admin/pictures';
import { saveArticleDraft } from './articles';
import { replaceBlocks } from './content';
import { savePageDraft } from './landing-pages';
import { STANDARD_PICTURES, uploadWidths } from './picture';
import { publishDraft } from './publish';
import { saveRedirect } from './redirects';
import { addNote, deletePicture, describePicture, listPictures, usesOf } from './pictures';

const id = (n: number) => `0f8fad5b-d9cb-469f-a165-${String(n).padStart(12, '0')}`;
const at = (n: number, w = 600) => `/media/uploads/${id(n)}-${w}.jpg`;

interface Stored { uploaded: Date; customMetadata?: Record<string, string> }
/** `page`: how many a listing returns at a time, to see that all are read. */
function bucket(page = 3) {
  const files = new Map<string, Stored>();
  const object = (key: string, s: Stored) => ({ key, uploaded: s.uploaded });
  return {
    files,
    put: (key: string, _body: unknown, o?: { customMetadata?: Record<string, string> }) => {
      for (const v of Object.values(o?.customMetadata ?? {})) if (!/^[ -~]*$/.test(v)) throw new Error('metadata must be plain letters');
      files.set(key, { uploaded: new Date(), customMetadata: o?.customMetadata });
      return Promise.resolve();
    },
    head: (key: string) => { const s = files.get(key); return Promise.resolve(s ? { ...object(key, s), customMetadata: s.customMetadata } : null); },
    delete: (keys: string[]) => { keys.forEach((k) => files.delete(k)); return Promise.resolve(); },
    list: ({ prefix, cursor, include }: { prefix: string; cursor?: string; include?: string[] }) => {
      const keys = [...files.keys()].filter((k) => k.startsWith(prefix)).sort();
      const from = Number(cursor ?? 0);
      const objects = keys.slice(from, from + page).map((k) => ({ ...object(k, files.get(k) ?? { uploaded: new Date(0) }), ...(include && { customMetadata: files.get(k)?.customMetadata }) }));
      const more = from + page < keys.length;
      return Promise.resolve({ objects, truncated: more, ...(more && { cursor: String(from + page) }) });
    },
  };
}
let media: ReturnType<typeof bucket>;
let db: ReturnType<typeof testDb>;
/** Store the files of an upload, as the upload endpoint does. */
const store = async (n: number, w = 600) => {
  for (const x of uploadWidths(w)) for (const type of ['webp', 'jpg']) await media.put(`uploads/${id(n)}-${x}.${type}`, '');
  vi.advanceTimersByTime(1000);
};

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-27T15:00:00Z') });
  db = testDb();
  media = bucket();
  Object.assign(env, { DB: db.d1, MEDIA: media, ADMIN_TOKEN: 'pw' });
});
afterEach(() => { for (const k of ['DB', 'MEDIA', 'ADMIN_TOKEN']) Reflect.deleteProperty(env, k); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the picture library', () => {
  it('lists uploads newest first, then the site’s own, with their names and descriptions', async () => {
    await store(1);
    await store(2, 1200);
    await addNote(at(2, 1200), 'Été à la ferme_2026.JPG', 1200, 900);
    expect(await describePicture(at(2, 1200), '  Des enfants “à table” <b>x</b>  ')).toBe(true);
    const all = await listPictures();
    expect(all.slice(0, 2)).toMatchObject([
      { src: at(2, 1200), name: 'Été à la ferme 2026', alt: 'Des enfants “à table” x', uploaded: true, img: { w: 1200, h: 900, alt: 'Des enfants “à table” x' } },
      { src: at(1), name: '', alt: '', uploaded: true, img: { w: 600 } }, // from before names were kept
    ]);
    expect(all[2]).toMatchObject({ uploaded: false });
    // A site picture can be described too, and keeps its name.
    await describePicture(STANDARD_PICTURES.contact.src, 'A woman with a clipboard');
    expect((await listPictures()).find((p) => p.src === STANDARD_PICTURES.contact.src)).toMatchObject({ name: 'Interview ContactUs', alt: 'A woman with a clipboard' });
  });

  it('describes only pictures that are there', async () => {
    for (const src of [at(9), '/assets/uploads/no.jpg', '/etc/passwd', '']) expect(await describePicture(src, 'x')).toBe(false);
    expect([...media.files.keys()]).toEqual([]);
  });

  it('says where a picture is used: pages, campaign pages and articles, live or draft', async () => {
    await store(1);
    const hero = [{ kind: 'hero', body: JSON.stringify({ heading: 'x', bg: `url('${at(1)}')` }) }];
    await replaceBlocks('our-story', 'main', hero);
    await publishDraft('page', 'our-story', '');
    await savePageDraft({ slug: 'spring', title: 'Spring', description: '', noindex: true, inNav: false, blocks: [{ kind: 'imageText', body: JSON.stringify({ img: { jpg: at(1) } }) }] });
    const article = { slug: 'a', title: 'An article', heroImage: '', thumbnail: '', excerpt: '', author: '', date: new Date(), category: '', related: [], indexOrder: null, featured: false };
    await saveArticleDraft({ ...article, body: `<figure><img src="${at(1)}" alt=""></figure>` });
    expect(await usesOf(at(1))).toEqual({ on: ['Our Story', 'Spring', 'An article'], old: 1 });
    expect(await usesOf(at(2))).toEqual({ on: [], old: 0 });
  });

  it('names a page whose draft no longer has the picture, but whose visitors still see it', async () => {
    await store(1);
    await replaceBlocks('our-story', 'main', [{ kind: 'imageText', body: JSON.stringify({ img: { jpg: at(1) } }) }]);
    await publishDraft('page', 'our-story', '');
    expect((await usesOf(at(1))).on).toEqual(['Our Story']);
    await replaceBlocks('our-story', 'main', [{ kind: 'imageText', body: JSON.stringify({ img: {} }) }]);
    expect((await usesOf(at(1))).on).toEqual(['Our Story (until you publish it)']);
    expect(await deletePicture(at(1))).toMatchObject({ ok: false });
    await publishDraft('page', 'our-story', '');
    expect(await deletePicture(at(1))).toEqual({ ok: true });
  });

  it('counts a section that shows its standard picture as using it, until another is chosen', async () => {
    await replaceBlocks('contact-us', 'main', [{ kind: 'contactHero', body: JSON.stringify({ heading: 'x' }) }]);
    expect((await usesOf(STANDARD_PICTURES.contact.src)).on).toEqual(['Contact Us']);
    for (const more of [{ img: {} }, { showImage: false }]) {
      await replaceBlocks('contact-us', 'main', [{ kind: 'contactHero', body: JSON.stringify({ heading: 'x', ...more }) }]);
      expect((await usesOf(STANDARD_PICTURES.contact.src)).on).toEqual([]);
    }
    await replaceBlocks('home', 'main', [{ kind: 'homeHero', body: '{}' }]);
    await savePageDraft({ slug: 'spring', title: 'Spring', description: '', noindex: true, inNav: false, blocks: [{ kind: 'cta', body: '{}' }, { kind: 'odd', body: 'not json' }] });
    expect((await usesOf(STANDARD_PICTURES.homePhone.src)).on).toEqual(['Home']);
    expect((await usesOf(STANDARD_PICTURES.cta.src)).on).toEqual(['Spring']);
  });

  it('deletes every size of an unused upload, and nothing else', async () => {
    await store(1, 1200);
    await store(2);
    await addNote(at(1, 1200), 'a.jpg', 1200, 800);
    await media.put('private/last-jobs.json', '');
    expect(await deletePicture(at(1, 1200))).toEqual({ ok: true });
    expect([...media.files.keys()].sort()).toEqual(['private/last-jobs.json', `uploads/${id(2)}-480.jpg`, `uploads/${id(2)}-480.webp`, `uploads/${id(2)}-600.jpg`, `uploads/${id(2)}-600.webp`].sort());
  });

  it('refuses to delete one that is in use, even only in a draft, or that came with the site', async () => {
    await store(1);
    await replaceBlocks('our-story', 'main', [{ kind: 'imageText', body: JSON.stringify({ img: { jpg: at(1) } }) }]);
    expect(await deletePicture(at(1))).toEqual({ ok: false, error: 'This picture is still used on Our Story. Take it off there, and publish, first.' });
    await store(2);
    await saveRedirect('/flyer', at(2), 301);
    expect(await deletePicture(at(2))).toMatchObject({ ok: false, error: expect.stringContaining('the redirect from /flyer') as string });
    expect(await deletePicture(STANDARD_PICTURES.cta.src)).toMatchObject({ ok: false });
    expect(await deletePicture('/media/private/last-jobs.json')).toMatchObject({ ok: false });
    expect(media.files.size).toBe(2 * 2 * uploadWidths(600).length);
  });

  it('answers only someone who is signed in, and says so when it cannot read', async () => {
    const call = async (method: typeof GET, init: RequestInit, signedIn = true) => {
      const url = new URL(`https://x.example/api/admin/pictures${init.method ? '' : '?uses=x'}`);
      const request = new Request(url, { ...init, headers: signedIn ? { cookie: 'sh_admin=pw' } : {} });
      const r = await (method({ request, url } as Parameters<typeof GET>[0]) as Promise<Response>);
      return r.status;
    };
    for (const [m, name] of [[GET, undefined], [POST, 'POST'], [DELETE, 'DELETE']] as const) expect(await call(m, { method: name, body: name && '{}' }, false)).toBe(401);
    expect(await call(GET, {})).toBe(200);
    expect(await call(DELETE, { method: 'DELETE', body: '{}' })).toBe(409);
    expect(await call(POST, { method: 'POST', body: '{}' })).toBe(404);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    db.sqlite.exec('DROP TABLE articles');
    await store(1);
    expect(await call(DELETE, { method: 'DELETE', body: JSON.stringify({ src: at(1) }) })).toBe(500); // not deleted when its use is unknown
    expect(media.files.size).toBeGreaterThan(0);
  });
});
