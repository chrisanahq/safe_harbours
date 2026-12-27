import { describe, expect, it } from 'vitest';
import { createsRedirectCycle, isSameOriginTarget, locationFor, normalizePath, readRedirectInput } from './redirect-target';

const read = (from: unknown, to: unknown = '/new-page') => readRedirectInput(from, to);
const refused = (from: unknown, to: unknown = '/new-page') => !readRedirectInput(from, to).ok;

describe('what an editor may enter for a redirect', () => {
  it('accepts a plain address and stores it exactly as checked', () => {
    expect(read('/old-page', '/new-page')).toEqual({ ok: true, from: '/old-page', to: '/new-page' });
    expect(read('/2024/10/Old_Page.html', '/resources/new-page')).toEqual({ ok: true, from: '/2024/10/Old_Page.html', to: '/resources/new-page' });
    expect(read('/old', '/')).toEqual({ ok: true, from: '/old', to: '/' });
  });

  it('drops space around the entry and one trailing slash, and nothing else', () => {
    expect(read('  /old-page/  ', ' /new-page/ ')).toEqual({ ok: true, from: '/old-page', to: '/new-page' });
    expect(read('/old', '/new/?ref=a%20b#top')).toEqual({ ok: true, from: '/old', to: '/new?ref=a%20b#top' });
    // Space of any kind at the very ends (a pasted line break, a non-breaking space, a byte-order mark) is dropped too.
    expect(read('/old\n', '/new\u00a0')).toEqual({ ok: true, from: '/old', to: '/new' });
    expect(read('\ufeff/old\t', '/new')).toEqual({ ok: true, from: '/old', to: '/new' });
  });

  it('refuses a space anywhere inside, including just before the last slash', () => {
    // The case that got past three earlier attempts: the slash hid the space from trim().
    for (const from of ['/about-fostering /', '/about-fostering\t/', '/about-fostering\u00a0/', '/a/ /', '/old page', '/old  //', '/old\n/', '/old\npage']) {
      expect(refused(from), JSON.stringify(from)).toBe(true);
    }
    for (const to of ['/new page', '/new /', '/new\u00a0/', '/new?x=a b']) expect(refused('/old', to), JSON.stringify(to)).toBe(true);
  });

  it('refuses invisible characters and letters outside plain ASCII', () => {
    for (const from of ['/old\u200bpage', '/old\u200b/', '/old\u00adpage', '/old\u2060x', '/old\ufeff/', '/caf\u00e9', '/cafe\u0301', '/old\u0000x', '/old\u007f']) {
      expect(refused(from), JSON.stringify(from)).toBe(true);
    }
    for (const to of ['/caf\u00e9', '/new\u200bx', '/new?x=\u00e9', '/new#\u2019']) expect(refused('/old', to), JSON.stringify(to)).toBe(true);
  });

  it('refuses %-codes and doubled slashes in a path', () => {
    for (const from of ['/about-fostering%20', '/old%20page', '/caf%c3%a9', '/%61dmin/x', '/%256dedia/photo.jpg', '/%2561', '/old//page', '//old', '/old//']) {
      expect(refused(from), from).toBe(true);
    }
    for (const to of ['/%78', '/%2561', '/foo%20', '/new//page', '//example.org/x']) expect(refused('/old', to), to).toBe(true);
  });

  it('refuses "." and ".." parts, which browsers resolve before asking', () => {
    for (const from of ['/.', '/..', '/a/../b', '/a/./b', '/x/../admin', '/old/.']) expect(refused(from), from).toBe(true);
    for (const to of ['/x/../old', '/./old', '/../old', '/old/.', '/old/x/..']) expect(refused('/old', to), to).toBe(true);
    // A dot inside a name is fine.
    expect(read('/old.page', '/v1.2/notes').ok).toBe(true);
  });

  it('refuses a web address in place of a path, with or without its scheme', () => {
    for (const from of ['https://www.example.org/old-page', 'http://example.org', '//www.example.org/old-page', 'www.example.org/old-page', 'old-page']) {
      expect(refused(from), from).toBe(true);
    }
    for (const to of ['https://example.org/', 'www.example.org/new', 'new-page', '/\\example.org', '\\\\example.org']) expect(refused('/old', to), to).toBe(true);
  });

  it('refuses the home page, a query or fragment in the source, and the site\'s own addresses', () => {
    for (const from of ['/', '', '   ', '/old?x=1', '/old#top', '/?page_id=12']) expect(refused(from), from).toBe(true);
    for (const from of ['/admin', '/admin/settings', '/Admin/settings', '/API/contact', '/api', '/media/x.jpg', '/Media/x.jpg', '/assets/a.css', '/wp-content/uploads/x.jpg', '/_astro/x.js', '/cdn-cgi/x']) {
      expect(refused(from), from).toBe(true);
    }
    // The same, spelled as a page (.html), and the files at the root of the site.
    for (const from of ['/admin.html', '/robots.txt', '/sitemap.xml', '/favicon.svg', '/llms.txt', '/index.html', '/images/og-default.jpg', '/fonts/x.woff2']) {
      expect(refused(from), from).toBe(true);
    }
    // An address that only starts like one of them is a normal page.
    expect(read('/administrator', '/our-story').ok).toBe(true);
    expect(read('/media-kit', '/our-story').ok).toBe(true);
  });

  it('refuses the old addresses the site already redirects, as a source and as a target', () => {
    // public/_redirects answers these before the site's code runs: as a source the
    // redirect would never fire; as a target it can loop with the fixed redirect.
    for (const from of ['/blog', '/contact', '/Contact', '/complaints', '/thank-you', '/home']) expect(refused(from, '/our-story'), from).toBe(true);
    for (const to of ['/blog', '/contact', '/thank-you']) expect(refused('/old', to), to).toBe(true);
    // The pages they lead to are fine on both sides.
    expect(read('/old', '/resources').ok).toBe(true);
    expect(read('/contact-us-old', '/contact-us').ok).toBe(true);
  });

  it('refuses the "page not found" page as an old address: every missing address goes through it', () => {
    for (const from of ['/404', '/404/']) expect(refused(from, '/our-story'), from).toBe(true);
    expect(read('/404-error-old', '/our-story').ok).toBe(true);
  });

  it('refuses a target of two slashes instead of quietly making it the home page', () => {
    for (const to of ['//', '//?x=1', '//#top']) expect(refused('/old', to), to).toBe(true);
    expect(refused('//', '/new')).toBe(true);
  });

  it('refuses anything that is not text, and over-long entries', () => {
    expect(refused(5, '/new')).toBe(true);
    expect(refused('/old', null)).toBe(true);
    expect(refused(['/old'], '/new')).toBe(true);
    expect(refused(`/${'a'.repeat(3000)}`)).toBe(true);
    expect(refused(`/a${' '.repeat(3000)}/`)).toBe(true);
    expect(refused('/old', `/${'a'.repeat(3000)}`)).toBe(true);
  });

  it('says what was wrong', () => {
    const why = (from: unknown, to: unknown = '/new') => {
      const r = readRedirectInput(from, to);
      return r.ok ? '' : r.error;
    };
    expect(why('www.example.org/old')).toMatch(/must start with \u201c\/\u201d/);
    expect(why('/old?id=5')).toMatch(/\u201c\?\u201d or \u201c#\u201d/);
    expect(why('/')).toMatch(/home page/);
    expect(why('/admin/x')).toMatch(/belongs to the site/);
    expect(why('/old page')).toMatch(/old address .*no spaces/);
    expect(why('/old', '/new page')).toMatch(/new address .*no spaces/);
    expect(why('/blog')).toMatch(/already redirected/);
    expect(why('/old', 'https://www.example.org/new')).toMatch(/without the site name/);
    expect(why('/old', 'https://example.org')).toMatch(/other sites/);
  });

  it('gives every accepted address one spelling: stored, matched and deleted as the same text', () => {
    for (const typed of ['/old-page', '/old-page/', ' /a/b/c ', '/Old_Page.html', '/v1.2/x~y']) {
      const r = readRedirectInput(typed, '/new');
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      // Entering the stored form again changes nothing...
      expect(readRedirectInput(r.from, r.to)).toEqual(r);
      // ...and a request for it, with or without the trailing slash, matches it exactly.
      expect(normalizePath(r.from)).toBe(r.from);
      expect(normalizePath(`${r.from}/`)).toBe(r.from);
    }
  });
});

describe('refusing a redirect that would loop', () => {
  const existing = [
    { from: '/a', to: '/b' },
    { from: '/b', to: '/c?ref=1' },
  ];

  it('allows a redirect to a page that is not redirected back', () => {
    expect(createsRedirectCycle(existing, '/old', '/a')).toBe(false);
    expect(createsRedirectCycle([], '/old', '/new#top')).toBe(false);
    expect(createsRedirectCycle([], '/old', '/')).toBe(false);
  });

  it('refuses a page redirecting to itself, and a chain that comes back', () => {
    expect(createsRedirectCycle([], '/old', '/old')).toBe(true);
    expect(createsRedirectCycle([], '/old', '/old?x=1')).toBe(true);
    // One typed with capitals goes on to its lower-case address (middleware.ts).
    expect(createsRedirectCycle([], '/old', '/Old')).toBe(true);
    expect(createsRedirectCycle([], '/Old', '/old')).toBe(false);
    expect(createsRedirectCycle(existing, '/c', '/a')).toBe(true);
    expect(createsRedirectCycle([{ from: '/b', to: '/a' }], '/a', '/b')).toBe(true);
  });

  it('sees a loop through an older row whose target ends in a slash', () => {
    // Saved before the rule, as typed: the lookup drops the slash, so /b/ is /b.
    expect(createsRedirectCycle([{ from: '/a', to: '/b/' }], '/b', '/a')).toBe(true);
    expect(createsRedirectCycle([{ from: '/a', to: '/b/?x=1' }], '/b', '/a')).toBe(true);
  });

  it('lets an existing redirect be changed to break a loop', () => {
    expect(createsRedirectCycle(existing, '/b', '/elsewhere')).toBe(false);
  });

  it('cannot be passed with another spelling, because other spellings are never accepted', () => {
    for (const [from, to] of [['/x', '/%78'], ['/old//page', '/old/page'], ['/old', '/x/../old'], ['/old', '/old/.'], ['/foo%20', '/foo%20'], ['/a', '/%2561']]) {
      expect(readRedirectInput(from, to).ok, `${from} \u2192 ${to}`).toBe(false);
    }
    // The trailing slash is the one spelling that is accepted, and it is removed first.
    const r = readRedirectInput('/x', '/x/');
    expect(r.ok && createsRedirectCycle([], r.from, r.to)).toBe(true);
  });
});

describe('the Location header for a stored target', () => {
  const origin = 'https://www.example.org';

  it('passes a plain target through unchanged', () => {
    expect(locationFor('/new-page', origin)).toBe('/new-page');
    expect(locationFor('/new?ref=a%20b#top', origin)).toBe('/new?ref=a%20b#top');
    expect(locationFor('/', origin)).toBe('/');
  });

  it('encodes an older row that holds other characters, so the header is valid', () => {
    expect(locationFor('/caf\u00e9', origin)).toBe('/caf%C3%A9');
    expect(locationFor('/new\u2019s', origin)).toBe('/new%E2%80%99s');
  });

  it('never follows a target to another site', () => {
    expect(locationFor('//evil.example/x', origin)).toBeNull();
    expect(locationFor('https://evil.example/x', origin)).toBeNull();
    expect(locationFor('/\\evil.example', origin)).toBeNull();
  });

  it('never follows a path that only looks local but resolves to two slashes', () => {
    // Each resolves on this site to the path //evil.example/x, which a browser reads as another host.
    for (const to of ['/.//evil.example/x', '/..//evil.example/x', '/a/..//evil.example/x', '/%2e//evil.example/x', '/./\\evil.example/x', `${origin}//evil.example/x`, `${origin}///evil.example/x`]) {
      expect(locationFor(to, origin), to).toBeNull();
    }
  });

  it('follows nothing for an empty target or an origin that is not a web address', () => {
    expect(locationFor('', origin)).toBeNull();
    expect(locationFor('   ', origin)).toBeNull();
    expect(locationFor('/x', 'null')).toBeNull();
    // A blob: address carries this site's origin but is not a path on it.
    expect(locationFor(`blob:${origin}\\@evil.example/x`, origin)).toBeNull();
    expect(locationFor(`blob:${origin}/x`, origin)).toBeNull();
  });
});

describe('a same-site path for a form\'s thank-you page', () => {
  it('still accepts a path and refuses another host', () => {
    expect(isSameOriginTarget('/thank-you-fostering')).toBe(true);
    expect(isSameOriginTarget('//example.org')).toBe(false);
    expect(isSameOriginTarget('https://example.org')).toBe(false);
  });
});
