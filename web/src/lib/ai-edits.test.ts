import { beforeEach, describe, expect, it, vi } from 'vitest';
import { newName, newNumber, newPlace, parseAiEditsInput, readAiEdits, requestAiEdits, resetAiRateLimit, type AiEditsInput } from './ai-edits';

beforeEach(() => { resetAiRateLimit(); });

const input: AiEditsInput = {
  kind: 'page', path: '/about-fostering', focusPhrase: 'foster care Ontario', problems: ['Wording is very general.'], takesQuestions: true,
  texts: [
    { id: 's0.heading', where: 'Page title', format: 'line', text: 'About Fostering', fixed: false },
    { id: 's0.intro~0', where: 'Intro text', format: 'html', text: 'We train you. <a href="/contact-us?a=1&amp;b=2">Call us</a> any time.', fixed: false },
    { id: 's1.items0.quote', where: 'Quote', format: 'line', text: 'It changed our lives in 2 years.', fixed: true },
  ],
};
const answer = (edits: unknown[], more: Record<string, unknown> = {}) => ({ summary: 'Good start.', edits, questions: [], tips: [], ...more });
const edit = (id: string, text: string, newFact = '') => ({ id, text, why: 'Clearer.', newFact });
const readEdits = (...edits: unknown[]) => readAiEdits(answer(edits), input, 'm')?.edits;

describe('what is sent', () => {
  const body = { kind: 'page', path: '/x', texts: input.texts };

  it('takes the texts of a page, and leaves out empty ones', () => {
    const parsed = parseAiEditsInput({ ...body, texts: [...input.texts, { id: 'a', where: '', format: 'line', text: '  ' }] });
    expect(parsed.ok && parsed.input.texts).toEqual(input.texts);
  });

  it('refuses what it can’t read, a page without words, and one that is too long, rather than cutting it', () => {
    for (const bad of [null, {}, { ...body, kind: 'menu' }, { ...body, texts: [{ id: 'a b', text: 'x' }] }, { ...body, texts: [null] }, { ...body, texts: [] }, { ...body, texts: [input.texts[2]] }]) {
      expect(parseAiEditsInput(bad).ok).toBe(false);
    }
    const long = parseAiEditsInput({ ...body, texts: [{ id: 'a', where: '', format: 'line', text: 'x'.repeat(60_001) }] });
    expect(long).toMatchObject({ ok: false, error: expect.stringContaining('too long') as string });
  });
});

describe('Claude’s answer', () => {
  it('keeps edits in the order of the page, and one for each text', () => {
    expect(readEdits(edit('s0.intro~0', 'We train you first. <a href="/contact-us?a=1&amp;b=2">Call us</a>.'), edit('s0.heading', 'About Fostering in Ontario'), edit('s0.heading', 'Another')))
      .toEqual([
        { id: 's0.heading', text: 'About Fostering in Ontario', why: 'Clearer.', check: '' },
        { id: 's0.intro~0', text: 'We train you first. <a href="/contact-us?a=1&amp;b=2">Call us</a>.', why: 'Clearer.', check: '' },
      ]);
  });

  it('drops an edit of a text that may not change, that isn’t there, or that says the same', () => {
    expect(readEdits(edit('s1.items0.quote', 'It changed us.'), edit('nope', 'x'), edit('s0.heading', 'About Fostering'), edit('s0.heading', ' '), 'x', null)).toEqual([]);
  });

  it('drops an edit that loses, adds or changes a link, or that is more than one text', () => {
    for (const text of [
      'We train you. Call us any time.',
      'We train you. <a href="/contact-us">Call us</a> any time.',
      '<a href="/x">We</a> train you. <a href="/contact-us?a=1&amp;b=2">Call us</a>.',
      '<p>We train you.</p><p><a href="/contact-us?a=1&amp;b=2">Call us</a>.</p>',
      '<ul><li><a href="/contact-us?a=1&amp;b=2">Call us</a></li></ul>',
    ]) expect(readEdits(edit('s0.intro~0', text))).toEqual([]);
  });

  it('drops an edit that sends a link’s words somewhere else, or leaves a link without words', () => {
    const two: AiEditsInput = { ...input, texts: [{ id: 'a', where: '', format: 'html', text: 'Read <a href="/training">training</a> and <a href="/support">support</a>.', fixed: false }] };
    const kept = (text: string) => readAiEdits(answer([edit('a', text)]), two, 'm')?.edits.length;
    expect(kept('See <a href="/training">our training</a> and <a href="/support">support</a>.')).toBe(1);
    expect(kept('See <a href="/support">training</a> and <a href="/training">support</a>.')).toBe(0);
    expect(kept('See <a href="/training">support</a> and <a href="/support">training</a>.')).toBe(0);
    expect(kept('See <a href="/training"></a> and <a href="/support">support</a>.')).toBe(0);
  });

  it('drops an edit that leaves a link open, which would add one', () => {
    const none: AiEditsInput = { ...input, texts: [{ id: 'a', where: '', format: 'html', text: 'Read more.', fixed: false }] };
    expect(readAiEdits(answer([edit('a', 'Read <a href="/info">more')]), none, 'm')?.edits).toEqual([]);
  });

  it('drops an edit that changes, adds or loses an e-mail address or a phone number', () => {
    const contact: AiEditsInput = { ...input, texts: [
      { id: 'a', where: '', format: 'html', text: 'Write to <a href="mailto:info@example.org">info@example.org</a> or call 905-555-0100.', fixed: false },
      { id: 'b', where: '', format: 'line', text: 'Call us any time.', fixed: false },
    ] };
    const kept = (id: string, text: string) => readAiEdits(answer([edit(id, text)]), contact, 'm')?.edits.length;
    expect(kept('a', 'Call (905) 555-0100, or e-mail <a href="mailto:info@example.org">info@example.org</a>.')).toBe(1);
    expect(kept('a', 'Write to <a href="mailto:info@example.org">help@example.org</a> or call 905-555-0100.')).toBe(0);
    expect(kept('a', 'Write to <a href="mailto:info@example.org">us</a> or call 905-555-0100.')).toBe(0);
    expect(kept('a', 'Write to <a href="mailto:info@example.org">info@example.org</a> or call 905-555-0199.')).toBe(0);
    expect(kept('b', 'Call us any time at 905 555 0100.')).toBe(0);
  });

  it('drops markup without words', () => {
    const plain: AiEditsInput = { ...input, texts: [{ id: 'a', where: '', format: 'html', text: 'Some words.', fixed: false }] };
    for (const text of ['<br>', '<strong> </strong>', '&nbsp;']) expect(readAiEdits(answer([edit('a', text)]), plain, 'm')?.edits).toEqual([]);
  });

  it('leaves the site’s name out of an article’s title, which the site adds itself', () => {
    const article: AiEditsInput = { ...input, kind: 'article', texts: [{ id: 'title', where: 'Title', format: 'line', text: 'Is it hard?', fixed: false }] };
    expect(readAiEdits(answer([edit('title', 'Is It Hard to Foster? | Safe Harbours')]), article, 'm')?.edits[0].text).toBe('Is It Hard to Foster?');
    expect(readAiEdits(answer([edit('title', 'Is it hard? | Safe Harbours')]), article, 'm')?.edits).toEqual([]);
  });

  it('leaves out unsafe markup', () => {
    expect(readEdits(edit('s0.intro~0', '<p>We <script>alert(1)</script><strong onclick="x()">train</strong> you. <a href="/contact-us?a=1&amp;b=2">Call us</a>.</p>'))?.[0].text)
      .toBe('We <strong>train</strong> you. <a href="/contact-us?a=1&amp;b=2">Call us</a>.');
    expect(readEdits(edit('s0.heading', 'About <b>Foster</b> Care'))?.[0].text).toBe('About Foster Care');
  });

  it('marks a number that the page doesn’t have, and what Claude says it added', () => {
    expect(readEdits(edit('s0.heading', 'Fostering, with 30 hours of training'))?.[0].check).toContain('“30 hours” isn’t anywhere on this page');
    expect(readEdits(edit('s0.heading', 'Fostering for every family', '"for every family"'))?.[0].check).toContain('isn’t on the page yet: “for every family”');
    for (const none of ['', 'None', 'none.', 'N/A']) expect(readEdits(edit('s0.heading', 'Fostering for 2 years', none))?.[0].check).toBe('');
  });

  it('takes questions only for a page that has a list of them', () => {
    const questions = [{ question: 'Who can foster?', answer: 'Adults with 2 rooms.', why: 'Often asked.', newFact: 'adults' }, { question: '', answer: 'x', why: '', newFact: '' }];
    expect(readAiEdits(answer([], { questions }), input, 'm')?.questions).toEqual([{ question: 'Who can foster?', answer: 'Adults with 2 rooms.', why: 'Often asked.', check: expect.stringContaining('“adults”') as string }]);
    expect(readAiEdits(answer([], { questions }), { ...input, takesQuestions: false }, 'm')?.questions).toEqual([]);
    const ask = (a: string) => readAiEdits(answer([], { questions: [{ question: 'Who?', answer: a, why: '', newFact: '' }] }), input, 'm')?.questions;
    expect(ask('Please email help@example.org.')?.[0].check).toContain('“help@example.org”');
    expect(ask(`${'We help families. '.repeat(70)}Only by appointment.`)).toEqual([]); // never cut
  });

  it('is null when it isn’t an answer', () => {
    for (const odd of [null, 'x', [], {}, { edits: 'x' }]) expect(readAiEdits(odd, input, 'm')).toBeNull();
  });
});

describe('a town or a name that the page doesn’t have', () => {
  const heading = (words: string, notes = '') => readAiEdits(answer([edit('s0.heading', words)]), input, 'm', notes)?.edits[0].check;

  it('is marked by the site itself, whatever Claude says, also when the notes name the town', () => {
    for (const notes of ['', 'Our office is in Hamilton.']) {
      expect(heading('Fostering in Hamilton, Ontario', notes)).toBe('“Hamilton” isn’t on this page. Accept it only if this page should name it.');
    }
    expect(heading('Become a Foster Parent in Kawartha Lakes')).toContain('“Kawartha Lakes”');
    expect(heading('Fostering in Ontario with Safe Harbours')).toBe('');
  });

  it('is fine when the page, or for anything but a town the notes, already have it', () => {
    expect(newPlace('Homes in Hamilton and Niagara', 'We work in Hamilton.')).toBe('Niagara');
    expect(newPlace('Homes in Hamilton', 'Our HAMILTON office')).toBe('');
    expect(newPlace('Homes in Milton', 'Our Hamilton office')).toBe('Milton');
    expect(newPlace('HOMES IN MILTON', 'Our Hamilton office')).toBe('MILTON');
    expect(newPlace('Help to peel an orange', 'x')).toBe('');
    expect(newPlace('Homes in Brant', 'Our Brantford office')).toBe('Brant');
    expect(heading('We work with the Children’s Aid Society')).toContain('“Children’s Aid Society”');
    expect(heading('We work with the Children’s Aid Society', 'Children’s Aid Societies place children with us. Say Society.')).toBe('');
    expect(heading('We offer 30 hours of training', 'Training is 30 hours.')).toBe('');
  });

  it.each([
    ['We meet you. Then Vulnerable Sector checks follow', 'we check', 'Vulnerable Sector'],
    ['Ask us. Families often do', 'x', ''], // starts a sentence
    ['How to Become a Foster Parent Today', 'x', ''], // a title in capitals
    ['I’m glad, and I think Ontario helps', 'x', ''],
    ['Fostering with Kinark | Safe Harbours', 'x', 'Kinark'],
    ['We work with children’s aid (CAS) every day', 'x', 'CAS'],
    ['They say “Welcome home” to every child', 'x', ''],
    ['We help. “Can I foster?” You can ask us', 'x', ''],
    ['Call Alice today.', 'x', 'Alice'],
    ['Our worker’s name is Dana', 'dana is here', ''],
  ])('%s / %s → %s', (after, known, found) => { expect(newName(after, known)).toBe(found); });
});

describe('newNumber', () => {
  it.each([
    ['We offer 24/7 support', 'Support 24/7', ''],
    ['We offer 24/7 support', 'Support', '24/7 support'],
    ['It has four steps', '1. 2. 3. 4.', ''],
    ['It has 4 steps', 'four steps', ''],
    ['It has five steps', 'four steps', 'five steps'],
    ['$1,200 a month', '1200 dollars', ''],
    ['About 95% of families', 'families', '95% of'],
    ['Applicants must be eighteen or older', 'Applicants', 'eighteen or'],
    ['Seventy families', '70 families', ''],
    ['90 days', 'ninety days', ''],
    ['We train twenty-five people', 'twenty people in five towns', 'twenty-five people'],
    ['We train twenty one people', '20 people', 'twenty one people'],
    ['Twenty-five people', '25 people', ''],
    ['One of our workers', 'workers', ''],
    ['Someone', '', ''],
  ])('%s / %s → %s', (after, page, found) => { expect(newNumber(after, page)).toBe(found); });
});

describe('asking Claude', () => {
  const reply = (body: unknown, status = 200): typeof fetch => () => Promise.resolve(new Response(JSON.stringify(body), { status }));
  const said = (value: unknown, stop_reason = 'end_turn') => reply({ stop_reason, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });
  const ask = (fetchImpl: typeof fetch, model?: string) => requestAiEdits({ apiKey: 'k', input, context: { notes: 'Our office is in Hamilton.\nSay Ontario.', outline: '- /careers: Careers | Safe Harbours.' }, fetchImpl, ...(model ? { model } : {}) });

  it('sends the page’s texts, the set form of the answer, and nothing the newer models refuse', async () => {
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    const spy: typeof fetch = (url, init) => { sent.push({ url: url as string, body: JSON.parse(init?.body as string) as Record<string, unknown> }); return said(answer([]))(url, init); };
    expect(await ask(spy, 'claude-opus-9')).toMatchObject({ ok: true, result: { summary: 'Good start.', model: 'claude-opus-9' } });
    const { url, body } = sent[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(body).toMatchObject({ model: 'claude-opus-9', output_config: { effort: 'medium', format: { type: 'json_schema' } } });
    for (const no of ['temperature', 'top_p', 'top_k', 'thinking', 'tool_choice']) expect(body).not.toHaveProperty(no);
    const [{ content }] = body.messages as { content: string }[];
    expect(content).toContain('[s0.heading] Page title (line)\nAbout Fostering');
    expect(content).toContain('[s1.items0.quote] Quote (keep)');
    expect(content).toContain('- Wording is very general.');
    // The owner, 2026-12-29: "our agency isn't limited to just Hamilton, Ontario. That's just where our office is."
    expect(body.system).not.toContain('Hamilton');
    expect(content).toContain('The agency\'s notes:\n- Our office is in Hamilton.\n- Say Ontario.');
    expect(content).toContain('The site\'s other pages:\n- /careers: Careers | Safe Harbours.');
    // Every object of the schema names all its parts and allows no others, as the API asks.
    const objects = (s: unknown): Record<string, unknown>[] => (s && typeof s === 'object' ? [...('properties' in s ? [s as Record<string, unknown>] : []), ...Object.values(s).flatMap(objects)] : []);
    const all = objects((body.output_config as { format: { schema: unknown } }).format.schema);
    expect(all).toHaveLength(4);
    for (const o of all) expect(o).toMatchObject({ additionalProperties: false, required: Object.keys(o.properties as object) });
    await ask(spy, 'claude-haiku-4-5');
    expect(sent[1].body.output_config).not.toHaveProperty('effort');
  });

  it('says what went wrong in words an editor can use', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await requestAiEdits({ apiKey: ' ', input })).toMatchObject({ status: 503, configured: false });
    const errors: [typeof fetch, string][] = [
      [reply({}, 401), 'API key'], [reply({}, 402), 'billing'], [reply({}, 400), 'credit'], [reply({}, 404), 'another one under Settings'], [reply({}, 529), 'returned an error'],
      [said(answer([]), 'refusal'), 'declined'], [said('{"summary":', 'max_tokens'), 'cut off'], [said('{"summary"', 'schema_enforcement_failed'), 'couldn’t be read'], [said('Sure!'), 'couldn’t be read'],
      [() => Promise.reject(new DOMException('', 'TimeoutError')), 'too long'],
    ];
    for (const [fetchImpl, words] of errors) {
      resetAiRateLimit();
      expect(await ask(fetchImpl)).toMatchObject({ ok: false, error: expect.stringContaining(words) as string });
    }
    expect(await ask(reply({}, 429))).toMatchObject({ status: 429 });
  });

  it('stops after ten in a minute', async () => {
    for (let i = 0; i < 10; i++) expect((await ask(said(answer([])))).ok).toBe(true);
    expect(await ask(said(answer([])))).toMatchObject({ ok: false, status: 429, error: expect.stringContaining('Too many') as string });
  });
});

describe('empty search fields, legal pages, internal links, and image alt text', () => {
  it('keeps empty search fields, marks them (empty), and lets empty search descriptions cite page contacts', () => {
    const parsed = parseAiEditsInput({
      kind: 'page',
      path: '/contact-us',
      texts: [
        { id: 'search-description', where: 'Search description', format: 'line', text: '' },
        { id: 's0.phone', where: 'Phone', format: 'line', text: '905-294-2137', fixed: true },
        { id: 's0.email', where: 'Email', format: 'line', text: 'info@safeharbours.ca', fixed: true },
        { id: 's0.heading', where: 'Page title', format: 'line', text: 'Contact Us' },
        { id: 's0.empty', where: 'Unused', format: 'line', text: '   ' },
      ],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.input.texts.map((t) => t.id)).toEqual(['search-description', 's0.phone', 's0.email', 's0.heading']);

    const okDesc = readAiEdits(answer([edit('search-description', 'Call 905-294-2137 or email info@safeharbours.ca about fostering in Ontario.')]), parsed.input, 'm');
    expect(okDesc?.edits).toHaveLength(1);
    const badDesc = readAiEdits(answer([edit('search-description', 'Call 905-555-0199 about fostering in Ontario.')]), parsed.input, 'm');
    expect(badDesc?.edits).toEqual([]);
  });

  it('locks legal page body text server-side and leaves only search title, description, and alt text editable', () => {
    const parsed = parseAiEditsInput({
      kind: 'page',
      path: '/program-description/complaints',
      takesQuestions: true,
      texts: [
        { id: 'search-title', where: 'Search title', format: 'line', text: 'Complaints | Safe Harbours' },
        { id: 'search-description', where: 'Search description', format: 'line', text: 'Truncated…' },
        { id: 's0.body~0', where: 'Policy', format: 'html', text: 'Complaints policy clause.' },
      ],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.input.isLegal).toBe(true);
    expect(parsed.input.takesQuestions).toBe(false);
    expect(parsed.input.texts.find((t) => t.id === 's0.body~0')?.fixed).toBe(true);
    const read = readAiEdits(answer([
      edit('search-description', 'How to make a complaint about Safe Harbours foster care in Ontario and how each concern is reviewed.'),
      edit('s0.body~0', 'Changed clause.'),
    ]), parsed.input, 'm', '', new Set(['/contact-us']));
    expect(read?.edits.map((e) => e.id)).toEqual(['search-description']);
  });

  it('allows up to 2 verified internal links in html texts and rejects unknown, external, or dropped links', () => {
    const allowed = new Set(['/become-a-foster-parent', '/contact-us', '/about-fostering']);
    const htmlInput: AiEditsInput = {
      ...input,
      texts: [
        { id: 's0.body~0', where: 'Body', format: 'html', text: 'We support families.', fixed: false },
        { id: 's0.body~1', where: 'Body 2', format: 'html', text: 'See <a href="/contact-us">contact us</a> today.', fixed: false },
      ],
    };
    const read = (edits: unknown[], paths: ReadonlySet<string> | undefined = allowed) => readAiEdits(answer(edits), htmlInput, 'm', '', paths)?.edits ?? [];
    expect(read([edit('s0.body~0', 'We support families. Learn how to <a href="/become-a-foster-parent">become a foster parent</a>.')])).toHaveLength(1);
    expect(read([edit('s0.body~0', 'We support families. Visit <a href="/become-a-foster-parent">foster care</a> or <a href="/contact-us">reach us</a>.')])).toHaveLength(1);
    expect(read([edit('s0.body~0', 'We support <a href="/become-a-foster-parent">a</a>, <a href="/contact-us">b</a> and <a href="/about-fostering">c</a>.')])).toEqual([]);
    expect(read([edit('s0.body~0', 'We support families. <a href="https://example.org">Read more</a>.')])).toEqual([]);
    expect(read([edit('s0.body~0', 'We support families. <a href="/made-up">Read more</a>.')])).toEqual([]);
    expect(read([edit('s0.body~0', 'We support families. <a href="//evil.example">Read more</a>.')])).toEqual([]);
    expect(read([edit('s0.body~0', '<a href="/become-a-foster-parent">We support families.</a>')])).toEqual([]);
    expect(read([edit('s0.body~0', '<a href="/become-a-foster-parent">We support families</a>.')])).toEqual([]);
    expect(read([edit('s0.body~0', '<a href="/become-a-foster-parent">We</a>, <a href="/contact-us">support</a>.')])).toEqual([]);
    expect(read([edit('s0.body~1', 'Explore <a href="/about-fostering">fostering</a> or <a href="/contact-us">contact us</a> today.')])).toHaveLength(1);
    expect(read([edit('s0.body~1', 'Explore <a href="/about-fostering">fostering</a> today.')])).toEqual([]);
    expect(read([edit('s0.body~1', 'Explore <a href="/about-fostering">contact us</a> or <a href="/contact-us">learn more</a> today.')])).toEqual([]);
    const trailingSlash: AiEditsInput = {
      ...input,
      texts: [{ id: 's0.body~1', where: 'Body 2', format: 'html', text: 'See <a href="/contact-us/">contact us</a> today.', fixed: false }],
    };
    expect(readAiEdits(answer([edit('s0.body~1', 'Read <a href="/contact-us">our team</a> or see <a href="/contact-us/">contact us</a> today.')]), trailingSlash, 'm', '', allowed)?.edits).toEqual([]);
    const absoluteOwn: AiEditsInput = {
      ...input,
      texts: [{ id: 's0.body~1', where: 'Body 2', format: 'html', text: 'See <a href="https://www.safeharbours.ca/contact-us">contact us</a> today.', fixed: false }],
    };
    expect(readAiEdits(answer([edit('s0.body~1', 'Read <a href="/contact-us">our team</a> or see <a href="https://www.safeharbours.ca/contact-us">contact us</a> today.')]), absoluteOwn, 'm', '', allowed)?.edits).toEqual([]);
    const withQuery: AiEditsInput = {
      ...input,
      texts: [{ id: 's0.body~1', where: 'Body 2', format: 'html', text: 'See <a href="/contact-us?utm_source=blog">contact us</a> today.', fixed: false }],
    };
    expect(readAiEdits(answer([edit('s0.body~1', 'Read <a href="/contact-us">our team</a> or see <a href="/contact-us?utm_source=blog">contact us</a> today.')]), withQuery, 'm', '', allowed)?.edits).toEqual([]);
    const headingInput: AiEditsInput = {
      ...input,
      texts: [{ id: 's0.body~0', where: 'Heading “Our promise”', format: 'html', text: 'Our promise', fixed: false }],
    };
    expect(readAiEdits(answer([edit('s0.body~0', 'Read <a href="/about-fostering">our promise</a>')]), headingInput, 'm', '', allowed)?.edits).toEqual([]);
  });

  it('allows an empty editable search description alongside fixed-only page context, without merging contacts across lines', () => {
    const parsed = parseAiEditsInput({
      kind: 'page',
      path: '/contact-us',
      texts: [
        { id: 'search-description', where: 'Search description', format: 'line', text: '' },
        { id: 's0.phone', where: 'Phone', format: 'line', text: 'Call 905-294-2137', fixed: true },
        { id: 's0.hours', where: 'Hours', format: 'line', text: '24 hours a day', fixed: true },
      ],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(readAiEdits(answer([edit('search-description', 'Call Safe Harbours at 905-294-2137 for Ontario foster care information.')]), parsed.input, 'm')?.edits).toHaveLength(1);
    // Non-breaking hyphens (U+2011) must not bypass phone checks or rewrite hyphenated emails.
    expect(readAiEdits(answer([edit('search-description', 'Call Safe Harbours at 2137\u2011905\u20112940 for Ontario foster care information.')]), parsed.input, 'm')?.edits).toEqual([]);
    const hyphenEmail = parseAiEditsInput({
      kind: 'page',
      path: '/contact-us',
      texts: [
        { id: 'search-description', where: 'Search description', format: 'line', text: '' },
        { id: 's0.email', where: 'Email', format: 'line', text: 'Email team-care@example.org', fixed: true },
      ],
    });
    expect(hyphenEmail.ok).toBe(true);
    if (hyphenEmail.ok) {
      expect(readAiEdits(answer([edit('search-description', 'Write to team\u2011care@example.org for Ontario foster care information.')]), hyphenEmail.input, 'm')?.edits).toEqual([]);
      expect(readAiEdits(answer([edit('search-description', 'Write to team@safe\u2011harbours.org for Ontario foster care information.')]), hyphenEmail.input, 'm')?.edits).toEqual([]);
    }
    const prefixEmail = parseAiEditsInput({
      kind: 'page',
      path: '/contact-us',
      texts: [
        { id: 'search-description', where: 'Search description', format: 'line', text: '' },
        { id: 's0.email', where: 'Email', format: 'line', text: 'Email care@example.org or team9055550100@example.org', fixed: true },
      ],
    });
    expect(prefixEmail.ok).toBe(true);
    if (prefixEmail.ok) {
      expect(readAiEdits(answer([edit('search-description', 'Write to team\u2011care@example.org for Ontario foster care information.')]), prefixEmail.input, 'm')?.edits).toEqual([]);
      expect(readAiEdits(answer([edit('search-description', 'Call 905-555-0100 for Ontario foster care information.')]), prefixEmail.input, 'm')?.edits).toEqual([]);
    }
    const phoneAroundEmail = parseAiEditsInput({
      kind: 'page',
      path: '/contact-us',
      texts: [
        { id: 'search-description', where: 'Search description', format: 'line', text: '' },
        { id: 's0.contact', where: 'Contact', format: 'line', text: 'Call 905-555-0100 (care@example.org) 24 hours a day', fixed: true },
      ],
    });
    expect(phoneAroundEmail.ok).toBe(true);
    if (phoneAroundEmail.ok) {
      expect(readAiEdits(answer([edit('search-description', 'Call 905-555-0100 for Ontario foster care information.')]), phoneAroundEmail.input, 'm')?.edits).toHaveLength(1);
    }
  });

  it('parses altEdits for loaded non-decorative images only and attaches vision content blocks', async () => {
    const parsed = parseAiEditsInput({
      kind: 'page',
      path: '/our-impact',
      texts: [{ id: 'search-description', where: 'Search description', format: 'line', text: '' }],
      images: [
        { id: 'img.s1.img', where: 'Photo 1', src: '/assets/uploads/2024/10/Frame-34130-2.jpg' },
        { id: 'img.s2.img', where: 'Icon', src: '/assets/uploads/2024/10/Frame-34130-3.jpg' },
        { id: 'img.s3.img', where: 'Missing', src: '/assets/uploads/2024/10/missing.jpg' },
      ],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const sent: Record<string, unknown>[] = [];
    const res = await requestAiEdits({
      apiKey: 'k',
      input: parsed.input,
      context: {
        notes: '',
        outline: '',
        vision: [
          { id: 'img.s1.img', mediaType: 'image/webp', data: 'QUJD' },
          { id: 'img.s2.img', mediaType: 'image/webp', data: 'REVG' },
        ],
      },
      fetchImpl: (_url, init) => {
        sent.push(JSON.parse(init?.body as string) as Record<string, unknown>);
        return Promise.resolve(new Response(JSON.stringify({
          stop_reason: 'end_turn',
          content: [{
            type: 'text',
            text: JSON.stringify(answer([], {
              altEdits: [
                { id: 'img.s1.img', alt: 'Caregiver supporting a child at home', decorative: false, why: 'Describes the photo.' },
                { id: 'img.s2.img', alt: 'Ignored icon', decorative: true, why: 'Decorative.' },
                { id: 'img.s3.img', alt: 'Never loaded', decorative: false, why: 'Not attached.' },
              ],
            })),
          }],
        })));
      },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.result.altEdits).toEqual([{ id: 'img.s1.img', alt: 'Caregiver supporting a child at home', why: 'Describes the photo.' }]);
    // Descriptions over 300 characters are refused rather than cut mid-sentence.
    const tooLong = readAiEdits(answer([], {
      altEdits: [{ id: 'img.s1.img', alt: `${'A warm photo of a family. '.repeat(14)}End.`, decorative: false, why: 'Too long.' }],
    }), parsed.input, 'm');
    expect(tooLong?.altEdits).toEqual([]);
    const content = ((sent[0].messages as { content: unknown }[])[0]).content as Record<string, unknown>[];
    expect(content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('(empty)') as string });
    expect(content[0].text).not.toContain('[img.s3.img]');
    expect(content.filter((b) => b.type === 'image')).toHaveLength(2);
  });
});
