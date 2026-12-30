import { describe, expect, it } from 'vitest';
import { BLOCK_KINDS, BLOCK_SPECS, campaignLook, cleanBlocks, cleanDate, formEmptyValue, hasEarlierH1, specsForEditor, storedValues, withLook, type BlockSpec, type FieldSpec, type KindAndBody } from './blocks';
import { findPage } from './pages';
import { readWeb as read, seededPages } from './seed-rows';

const specs: Record<string, BlockSpec> = BLOCK_SPECS;

/**
 * What the editor form sends back for a section nobody touched: the same values,
 * re-serialised. (That the real form does send exactly this, for every seeded
 * page, is what composer.test.ts checks by running the editor script.)
 */
const asEditorSends = (b: KindAndBody): KindAndBody => ({ kind: b.kind, body: JSON.stringify(JSON.parse(b.body)) });

function clean(blocks: KindAndBody[], stored: KindAndBody[] = []) {
  const result = cleanBlocks(blocks, storedValues(stored));
  if (!result.ok) throw new Error(result.error);
  return result.blocks.map((b) => JSON.parse(b.body) as Record<string, unknown>);
}

describe('the one list of section types', () => {
  it('has a renderer for every section type', () => {
    const renderer = read('src/components/BlockRenderer.astro');
    for (const kind of BLOCK_KINDS) expect(renderer, `BlockRenderer.astro does not render "${kind}"`).toContain(`block.kind === '${kind}'`);
  });

  it('gives a campaign page with a main page’s own sections that page’s theme settings', () => {
    const { home, 'contact-us': contact, 'our-story': story } = seededPages();
    expect([home, contact, story, []].map(campaignLook)).toEqual(['home', 'contact-us', 'landing', 'landing']);
    for (const kind of BLOCK_KINDS) expect(read(`_mirror/${campaignLook([{ kind, body: '{}' }])}.meta.json`)).toContain('bodyClass');
  });

  it('draws a copy of a main page as that page itself is drawn, also once its first section was changed, moved or removed', () => {
    for (const [page, blocks] of Object.entries(seededPages())) {
      const path = findPage(page)?.path;
      const theme = /<ThemeLayout name="([^"]+)"/.exec(read(`src/pages${path === '/' ? '/index' : path}.astro`))?.[1];
      const copy = withLook(blocks, page);
      expect(campaignLook(copy), page).toBe(theme);
      const changed = copy.map((b) => ({ ...b, body: JSON.stringify({ ...(JSON.parse(b.body) as object), heading: 'New words' }) }));
      const saved = cleanBlocks([{ kind: 'heading', body: '{"text":"Added"}' }, ...changed], storedValues(copy));
      expect(saved.ok && campaignLook(saved.blocks), page).toBe(theme);
      if (copy.length > 1) expect(campaignLook(copy.slice(1)), page).toBe(theme);
    }
    // Only the name of a main page counts.
    expect(campaignLook([{ kind: 'text', body: '{"look":"no-such-page"}' }, { kind: 'text', body: 'not json' }])).toBe('landing');
  });

  it('is the only list: the editor script carries no copy of its own', () => {
    const composer = read('public/assets/composer.js');
    expect(composer).toContain('const SPECS = CFG.specs');
    expect(composer).not.toMatch(/const (SPECS|DEFAULTS) = \{\n/);
  });

  it('uses only field kinds the editor script can draw', () => {
    const composer = read('public/assets/composer.js');
    const kinds = new Set<string>();
    const collect = (fields: FieldSpec[]) => {
      for (const f of fields) {
        kinds.add(f.t);
        if (f.item) collect(f.item);
      }
    };
    for (const spec of Object.values(specs)) collect(spec.fields);
    for (const t of kinds) expect(composer, `composer.js cannot draw a "${t}" field`).toContain(`f.t === '${t}'`);
  });

  it('gives every section type starting values for each of its fields', () => {
    for (const [kind, spec] of Object.entries(specs)) {
      // One that shows a standard picture has none: "missing" is what shows it.
      for (const f of spec.fields) expect(Object.hasOwn(spec.defaults, f.n) !== Boolean(f.shows), `${kind}.${f.n}`).toBe(true);
    }
  });

  it('no longer seeds any custom (locked) section', () => {
    const kinds = Object.values(seededPages()).flat().map((b) => b.kind);
    expect(kinds).not.toContain('richSection');
    for (const kind of kinds) expect(BLOCK_KINDS as string[]).toContain(kind);
  });
});

describe('saving a page', () => {
  const pages = seededPages();

  it('finds the seeded pages', () => {
    expect(Object.keys(pages).length).toBeGreaterThanOrEqual(12);
  });

  // The bug this replaces: re-saving a page with nothing changed stripped its
  // links and left the privacy policy unreadable.
  it.each(Object.keys(pages))('leaves %s exactly as stored when nothing changed', (page) => {
    const stored = pages[page];
    const saved = clean(stored.map(asEditorSends), stored);
    expect(saved).toEqual(stored.map((b) => JSON.parse(b.body) as unknown));
  });

  it('hands the editor script each field with the form\'s empty state for it', () => {
    const forEditor = specsForEditor();
    const check = (plain: FieldSpec[], sent: (FieldSpec & { empty?: unknown })[]) => {
      plain.forEach((f, i) => {
        expect(sent[i].empty, f.n).toEqual(formEmptyValue(f));
        if (f.item) check(f.item, sent[i].item ?? []);
      });
    };
    for (const [kind, spec] of Object.entries(specs)) check(spec.fields, forEditor[kind].fields);
    expect(read('public/assets/composer.js')).toContain('f.empty');
  });

  it('keeps an explicitly stored empty value', () => {
    const stored: KindAndBody[] = [{ kind: 'banner', body: JSON.stringify({ heading: '', body: '<p>x</p>', shorten: false }) }];
    const [saved] = clean(stored.map(asEditorSends), stored);
    expect(saved).toEqual({ heading: '', body: '<p>x</p>', shorten: false });
  });

  it('keeps the privacy policy links through a save', () => {
    const stored = pages['privacy-policy'];
    const [saved] = clean(stored.map(asEditorSends), stored);
    expect(String(saved.body).match(/<a [^>]*href="[^"]+"/g)?.length).toBeGreaterThanOrEqual(5);
  });

  it('cleans only the field an editor changed', () => {
    const stored: KindAndBody[] = [
      { kind: 'banner', body: JSON.stringify({ heading: 'What is Foster Care?', body: '<p class="lead">Kept <span style="color:red">as stored</span></p>', shorten: true }) },
    ];
    const edited = [
      { kind: 'banner', body: JSON.stringify({ heading: 'New <b>heading</b>', body: '<p class="lead">Kept <span style="color:red">as stored</span></p>', shorten: true }) },
    ];
    const [saved] = clean(edited, stored);
    expect(saved.heading).toBe('New heading');
    expect(saved.body).toBe('<p class="lead">Kept <span style="color:red">as stored</span></p>');
  });

  it('cleans changed formatted text but keeps its links', () => {
    const [saved] = clean([{ kind: 'text', body: JSON.stringify({ html: '<p onclick="x()">Hi <a href="/become-a-foster-parent/" rel="noreferrer">there</a><script>alert(1)</script></p>' }) }]);
    expect(saved.html).toBe('<p>Hi <a href="/become-a-foster-parent/" rel="noreferrer">there</a></p>');
  });

  it('does not store markup sent in place of text', () => {
    // A hand-built request: a number where text belongs, script in a rich field.
    const [saved] = clean([{ kind: 'hero', body: JSON.stringify({ heading: 1, intro: '<img src=x onerror=alert(1)>', lead: '<i>hello</i>' }) }]);
    expect(saved.heading).toBe('');
    expect(saved.lead).toBe('hello');
    expect(String(saved.intro)).not.toContain('onerror');
    expect(String(saved.intro)).not.toContain('<img');
  });

  it('keeps a layout setting only while it matches what is stored', () => {
    const stored: KindAndBody[] = [{ kind: 'hero', body: JSON.stringify({ lead: '', heading: 'About', intro: '<p>x</p>', bg: "url('/assets/hero.jpg')", variant: 'landing' }) }];
    const [same] = clean(stored.map(asEditorSends), stored);
    expect(same.bg).toBe("url('/assets/hero.jpg')");
    expect(same.variant).toBe('landing');

    const tampered = [{ kind: 'hero', body: JSON.stringify({ lead: '', heading: 'About', intro: '<p>x</p>', bg: 'url(https://evil.example/x)', variant: 'x" onmouseover="y', extra: '<script>' }) }];
    const [dropped] = clean(tampered, stored);
    expect(dropped.bg).toBe(''); // the photo is the editor's to choose, but only from this site
    expect(dropped).not.toHaveProperty('variant');
    expect(dropped).not.toHaveProperty('extra');
  });

  it('accepts a newly added section with its starting values', () => {
    const fresh = BLOCK_KINDS.filter((k) => !specs[k].locked).map((kind) => ({ kind, body: JSON.stringify(specs[kind].defaults) }));
    const saved = clean(fresh);
    saved.forEach((body, i) => {
      expect(body, fresh[i].kind).toEqual(specs[fresh[i].kind].defaults);
    });
  });

  it('keeps untouched items when a list is reordered or grows', () => {
    const stored: KindAndBody[] = [
      { kind: 'faqs', body: JSON.stringify({ heading: 'FAQ', items: [{ q: 'One?', a: '<p class="x">1</p>' }, { q: 'Two?', a: '<p class="y">2</p>' }] }) },
    ];
    const edited = [
      { kind: 'faqs', body: JSON.stringify({ heading: 'FAQ', items: [{ q: 'Two?', a: '<p class="y">2</p>' }, { q: 'One?', a: '<p class="x">1</p>' }, { q: 'New?', a: '<p class="z">3</p>' }] }) },
    ];
    const [saved] = clean(edited, stored);
    expect(saved.items).toEqual([
      { q: 'Two?', a: '<p class="y">2</p>' },
      { q: 'One?', a: '<p class="x">1</p>' },
      { q: 'New?', a: '<p>3</p>' },
    ]);
  });

  it('checks choices, switches, links, pictures and backgrounds', () => {
    const [cards] = clean([{ kind: 'valueCards', body: JSON.stringify({ heading: 'V', cards: [{ img: { jpg: '/media/uploads/a-800.jpg', webpset: '/media/uploads/a-400.webp 400w, /media/uploads/a-800.webp 800w', w: 800, h: 600, onload: 'x()' }, title: 'T', text: '<p>t</p>', style: 'neon' }, { img: { jpg: 'javascript:alert(1)' }, title: 'U', text: '', style: 'pink' }] }) }]);
    expect(cards.cards).toEqual([
      { img: { jpg: '/media/uploads/a-800.jpg', webpset: '/media/uploads/a-400.webp 400w, /media/uploads/a-800.webp 800w', w: 800, h: 600 }, title: 'T', text: '<p>t</p>', style: 'navy' },
      { img: {}, title: 'U', text: '', style: 'pink' },
    ]);

    const [cta] = clean([{ kind: 'cta', body: JSON.stringify({ heading: 'H', body: '', label: 'Go', href: 'javascript:alert(1)' }) }]);
    expect(cta.href).toBe('');
    const [ok] = clean([{ kind: 'cta', body: JSON.stringify({ heading: 'H', body: '', label: 'Go', href: '/contact-us' }) }]);
    expect(ok.href).toBe('/contact-us');

    const [team] = clean([{ kind: 'team', body: JSON.stringify({ heading: 'T', members: [{ bg: "url('/media/uploads/p-800.jpg')", name: 'A', role: 'B' }, { bg: 'url(x);} body{display:none', name: 'C', role: 'D' }], label: '', href: '' }) }]);
    expect(team.members).toEqual([
      { bg: "url('/media/uploads/p-800.jpg')", name: 'A', role: 'B' },
      { bg: '', name: 'C', role: 'D' },
    ]);

    const [banner] = clean([{ kind: 'banner', body: JSON.stringify({ heading: 'H', body: '', shorten: 'yes' }) }]);
    expect(banner.shorten).toBe(false);
  });

  it('checks every address in a picture, and takes embeds only from their own sites', () => {
    const [cards] = clean([{ kind: 'logos', body: JSON.stringify({ heading: 'L', logos: [
      { img: { jpg: '/media/a.jpg', webpset: '/media/a-400.webp 400w, https://evil.example/t.webp 2000w' } },
      { img: { jpg: 'https://evil.example/a.jpg', webpset: '/media/a-400.webp 400w, //evil.example/x.webp 800w', w: -1, h: 1e308 } },
      { img: { jpg: '/media/b.jpg', avif: '/assets/uploads/b-123.avif 123w', w: 123, h: '125' } },
    ] }) }]);
    expect(cards.logos).toEqual([{ img: { jpg: '/media/a.jpg' } }, { img: {} }, { img: { jpg: '/media/b.jpg', avif: '/assets/uploads/b-123.avif 123w', w: 123, h: '125' } }]);

    const [odd] = clean([{ kind: 'logos', body: JSON.stringify({ heading: 'L', logos: [{ img: { jpg: '/', webpset: '/media/a.webp 0w' } }] }) }]);
    expect(odd.logos).toEqual([{ img: {} }]);

    const embed = (url: string) => clean([{ kind: 'map', body: JSON.stringify({ embed: url }) }])[0].embed;
    expect(embed('https://www.google.com/maps/embed?pb=abc')).toBe('https://www.google.com/maps/embed?pb=abc');
    expect(embed('https://www.google.ca/maps/embed?pb=abc')).toBe('https://www.google.ca/maps/embed?pb=abc');
    expect(embed('https://evil.example/frame')).toBe('');
    expect(embed('http://www.google.com/maps/embed')).toBe('');
    // What "Copy HTML" gives, and an address-bar link, which Google won't let a page show.
    expect(embed('<iframe src="https://www.google.com/maps/embed?pb=a&amp;b=c" width="600"></iframe>')).toBe('https://www.google.com/maps/embed?pb=a&b=c');
    expect(embed('https://www.google.com/maps/place/Hamilton')).toBe('');
    expect(embed('/admin')).toBe('');
    const calendly = (url: string) => clean([{ kind: 'eventSection', body: JSON.stringify({ eyebrow: '', heading: 'H', body: '', calendlyUrl: url }) }])[0].calendlyUrl;
    expect(calendly('https://calendly.com/safe-harbours/intro')).toBe('https://calendly.com/safe-harbours/intro');
    expect(calendly('https://calendly.com.evil.example/x')).toBe('');
  });

  // The old cleaner left some sections unreadable, and a database could hold a
  // type this code no longer knows. Neither may block editing the rest of the
  // page, and neither may be overwritten with blanks.
  it('keeps a stored section it cannot interpret exactly as stored, and refuses a new one', () => {
    const stored: KindAndBody[] = [
      { kind: 'textBlock', body: '{"heading": "Privacy", "body": "<p><a href=\\&quot;broken' },
      { kind: 'retiredKind', body: '{"x": 1}' },
      { kind: 'hero', body: '[]' },
    ];
    const kept = cleanBlocks(stored, storedValues(stored));
    expect(kept).toEqual({ ok: true, blocks: stored, notes: [] });
    expect(cleanBlocks([{ kind: 'retiredKind', body: '{"x": 2}' }], storedValues(stored)).ok).toBe(false);
    expect(cleanBlocks([{ kind: 'textBlock', body: '{broken' }], storedValues(stored)).ok).toBe(false);
  });

  it('refuses a save it cannot read, instead of storing it', () => {
    const none = storedValues([]);
    expect(cleanBlocks('nope', none).ok).toBe(false);
    expect(cleanBlocks([{ kind: 'hero', body: '{not json' }], none).ok).toBe(false);
    expect(cleanBlocks([{ kind: 'hero', body: '[]' }], none).ok).toBe(false);
    expect(cleanBlocks([{ kind: 'madeUp', body: '{}' }], none).ok).toBe(false);
    expect(cleanBlocks([{ kind: 'hero' }], none).ok).toBe(false);
    expect(cleanBlocks([null], none).ok).toBe(false);
  });

  it('keeps an older custom section untouched and accepts nothing new in one', () => {
    const stored: KindAndBody[] = [{ kind: 'richSection', body: JSON.stringify({ sectionClass: 'banner', body: '<div class="grid-x"><svg></svg></div>' }) }];
    const [same] = clean(stored.map(asEditorSends), stored);
    expect(same).toEqual({ sectionClass: 'banner', body: '<div class="grid-x"><svg></svg></div>' });
    const [changed] = clean([{ kind: 'richSection', body: JSON.stringify({ sectionClass: 'banner', body: '<script>alert(1)</script>' }) }], stored);
    expect(changed).toEqual({ sectionClass: 'banner' });
  });
});

describe('a date field', () => {
  it('keeps a real day as YYYY-MM-DD, and anything else as blank', () => {
    expect(cleanDate('2026-12-08')).toBe('2026-12-08');
    expect(cleanDate(' 2028-02-29 ')).toBe('2028-02-29');
    expect(cleanDate('2026-02-29')).toBe('');
    expect(cleanDate('2026-13-01')).toBe('');
    expect(cleanDate('8 Dec 2026')).toBe('');
    expect(cleanDate('')).toBe('');
  });

  it('is cleaned when an editor saves the job section', () => {
    const [job] = clean([{ kind: 'jobApplication', body: JSON.stringify({ ...BLOCK_SPECS.jobApplication.defaults, posted: '2026-12-08', closes: '<b>soon</b>' }) }]);
    expect(job).toMatchObject({ posted: '2026-12-08', closes: '' });
  });
});

describe('a link the site cannot use', () => {
  const save = (href: string) => cleanBlocks([{ kind: 'cta', body: JSON.stringify({ heading: 'H', body: '', label: 'Go', href }) }], new Set());

  it('is completed when it was only typed short', () => {
    const r = save('example.org/start');
    expect(r.ok && (JSON.parse(r.blocks[0].body) as { href: string }).href).toBe('https://example.org/start');
    expect(r.ok && r.notes).toEqual([]);
  });

  it('is left out, and the editor is told which one', () => {
    const r = save('see our website');
    expect(r.ok && (JSON.parse(r.blocks[0].body) as { href: string }).href).toBe('');
    expect(r.ok && r.notes).toEqual(['“Button link” in “Call to action” isn’t an address this site can use, so it was left out: see our website']);
  });
});

describe('hasEarlierH1', () => {
  it('detects a non-empty H1 section before a later section', () => {
    const blocks = [
      { kind: 'heading', body: JSON.stringify({ text: 'Small heading' }) },
      { kind: 'hero', body: JSON.stringify({ heading: '   ' }) },
      { kind: 'contactHero', body: JSON.stringify({ heading: 'First real H1' }) },
      { kind: 'contactHero', body: JSON.stringify({ heading: 'Second heading' }) },
    ];
    expect(hasEarlierH1(blocks, 0)).toBe(false);
    expect(hasEarlierH1(blocks, 2)).toBe(false);
    expect(hasEarlierH1(blocks, 3)).toBe(true);
    expect(hasEarlierH1([{ kind: 'textBlock', body: '{"heading":"Job section"}' }, { kind: 'contactHero', body: '{"heading":"C"}' }], 1, true)).toBe(false);
  });
});
