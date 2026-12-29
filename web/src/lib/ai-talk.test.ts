import type { APIContext } from 'astro';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../test/cloudflare-workers';
import { testDb } from '../../test/d1';
import { POST } from '../pages/api/admin/seo/ai-talk';
import { resetAiRateLimit } from './ai-edits';
import { parseTalkInput, readTalk, type TalkInput } from './ai-talk';

const body = {
  kind: 'page', path: '/about-fostering', takesQuestions: true,
  texts: [
    { id: 's0.heading', where: 'Page title', format: 'line', text: 'About Fostering' },
    { id: 's0.intro~0', where: 'Intro text', format: 'html', text: 'We train you. <a href="/contact-us">Call us</a>.' },
    { id: 's1.quote', where: 'Quote', format: 'line', text: 'It changed us.', fixed: true },
  ],
  about: 's0.intro~0',
  open: [
    { id: 's0.intro~0', text: 'We train you in Hamilton. <a href="/contact-us">Call us</a>.', question: '' },
    { id: 's0.heading', text: 'Fostering in Hamilton', question: '' },
    { id: 'question-0', text: 'In Hamilton.', question: 'Where are you?' },
  ],
  talk: [{ from: 'you', text: 'We’re not only in Hamilton. Training takes 30 hours.' }],
};
const parsed = (over: Record<string, unknown> = {}): TalkInput => {
  const p = parseTalkInput({ ...body, ...over });
  if (!p.ok) throw new Error(p.error);
  return p.input;
};
const answer = (over: Record<string, unknown> = {}) => ({ reply: 'I took Hamilton out.', text: '', question: '', why: 'Says who.', newFact: '', others: [], remember: '', ...over });
const read = (over: Record<string, unknown>, notes = '', input = parsed()) => readTalk(answer(over), input, notes);

describe('a comment', () => {
  it('is about an open suggestion, and the last thing said', () => {
    expect(parsed().talk).toEqual(body.talk);
    for (const bad of [
      { about: 'nope' }, { about: 's1.quote' }, { open: [{ id: 's1.quote', text: 'x' }], about: 's1.quote' }, { talk: [] }, { talk: [...body.talk, { from: 'claude', text: 'x' }] },
      { talk: [{ from: 'you', text: ' ' }] }, { open: 'x' }, { texts: [] },
    ]) expect(parseTalkInput({ ...body, ...bad }).ok).toBe(false);
    expect(parseTalkInput({ ...body, talk: [{ from: 'you', text: 'x'.repeat(1001) }] })).toMatchObject({ error: expect.stringContaining('1000') as string });
    expect(parseTalkInput({ ...body, talk: Array.from({ length: 25 }, () => body.talk[0]) })).toMatchObject({ error: expect.stringContaining('too long') as string });
  });
});

describe('Claude’s answer', () => {
  it('rewords the edit, and others the comment is true of, each once and through the same checks', () => {
    expect(read({
      text: 'We train you for 30 hours. <a href="/contact-us">Call us</a>.',
      others: [
        { id: 's0.heading', text: 'Fostering in Ontario', question: '', why: 'Says where.', newFact: '' },
        { id: 's0.heading', text: 'Again', question: '', why: '', newFact: '' },
        { id: 'question-0', text: 'Across Niagara.', question: '', why: '', newFact: '' },
        { id: 's1.quote', text: 'New quote', question: '', why: '', newFact: '' },
      ],
    })).toEqual({
      reply: 'I took Hamilton out.', leave: [], refused: false, remember: '',
      edits: [
        // "30 hours" isn't on the page, but it is what they said.
        { id: 's0.intro~0', text: 'We train you for 30 hours. <a href="/contact-us">Call us</a>.', question: '', why: 'Says who.', check: '' },
        { id: 's0.heading', text: 'Fostering in Ontario', question: '', why: 'Says where.', check: '' },
        { id: 'question-0', text: 'Across Niagara.', question: 'Where are you?', why: '', check: expect.stringContaining('“Niagara”') as string },
      ],
    });
  });

  it('says when its wording broke a rule, and changes nothing when it only answers', () => {
    expect(read({ text: 'We train you. Call us.' })).toMatchObject({ edits: [], refused: true }); // lost a link
    expect(read({})).toMatchObject({ edits: [], refused: false });
    for (const odd of [null, {}, { reply: '' }]) expect(readTalk(odd, parsed(), '')).toBeNull();
  });

  it('says which texts it would now leave as they are on the page', () => {
    const own = 'We train you. <a href="/contact-us">Call us</a>.';
    expect(read({ text: own, others: [{ id: 's0.heading', text: 'About Fostering' }, { id: 's0.heading', text: 'About Fostering' }, { id: 's1.quote', text: 'It changed us.' }] }))
      .toMatchObject({ edits: [], leave: ['s0.intro~0', 's0.heading'], refused: false });
  });

  it('offers to remember something new, and not what is known', () => {
    expect(read({ remember: 'Our office is in Hamilton.' })?.remember).toBe('Our office is in Hamilton.');
    expect(read({ remember: 'Our office is in Hamilton.' }, 'Say Ontario.\nour office is in Hamilton')?.remember).toBe('');
    expect(read({ remember: 'x'.repeat(401) })?.remember).toBe('');
  });
});

describe('asking', () => {
  const sent: Record<string, unknown>[] = [];
  beforeEach(() => {
    sent.length = 0;
    resetAiRateLimit();
    Object.assign(env, { DB: testDb().d1, ADMIN_TOKEN: 'pw', ANTHROPIC_API_KEY: 'k' });
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => {
      sent.push(JSON.parse(init.body as string) as Record<string, unknown>);
      return Promise.resolve(new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer()) }] })));
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of ['DB', 'ADMIN_TOKEN', 'ANTHROPIC_API_KEY']) Reflect.deleteProperty(env, k);
  });
  const post = async (signedIn = true) => {
    const res = await POST({ request: new Request('https://x.example/api', { method: 'POST', headers: signedIn ? { cookie: 'sh_admin=pw' } : {}, body: JSON.stringify(body) }) } as APIContext);
    return { status: res.status, body: await res.json<Record<string, unknown>>() };
  };

  it('sends the talk with the page, the agency’s notes and the site’s other pages', async () => {
    expect((await post(false)).status).toBe(401);
    expect(await post()).toMatchObject({ status: 200, body: { ok: true, result: { reply: 'I took Hamilton out.' } } });
    const [{ messages, output_config: config }] = sent as { messages: { content: string }[]; output_config: unknown }[];
    expect(config).toMatchObject({ effort: 'low' });
    const { content } = messages[0];
    expect(content).toContain('- Our office is in Hamilton, but we aren’t limited to Hamilton.'); // the list until it is changed
    expect(content).toContain('- /careers: ');
    expect(content).not.toContain('- /about-fostering: ');
    expect(content).toContain('[question-0] (a new question for the page) Where are you?\nIn Hamilton.');
    expect(content.endsWith('The talk so far:\nThey: We’re not only in Hamilton. Training takes 30 hours.')).toBe(true);
  });

  it('sends nothing when the notes can’t be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    Reflect.deleteProperty(env, 'DB');
    expect((await post()).status).toBe(503);
    expect(sent).toEqual([]);
  });
});
