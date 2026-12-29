import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseAiReviewInput,
  parseAiReviewResponse,
  requestAiReview,
  resetAiRateLimit,
} from './ai-review';

beforeEach(() => {
  resetAiRateLimit();
});

describe('parseAiReviewInput', () => {
  it('validates and caps input cleanly', () => {
    expect(parseAiReviewInput(null).ok).toBe(false);
    expect(parseAiReviewInput({ kind: 'bogus', title: 'Hi' }).ok).toBe(false);
    expect(parseAiReviewInput({ kind: 'page', title: '', plainText: '' }).ok).toBe(false);

    const parsed = parseAiReviewInput({
      kind: 'article',
      path: '/resources/guide',
      title: '<b>Guide</b>',
      description: 'Summary',
      focusPhrase: 'foster care',
      plainText: 'x'.repeat(20_000),
      headings: ['H1', '<h2>Sub</h2>', 42],
      faqCount: 3,
      noindex: false,
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.input.title).toBe('Guide');
    expect(parsed.input.plainText.length).toBe(12_000);
    expect(parsed.input.headings).toEqual(['H1', 'Sub']);
  });
});

describe('parseAiReviewResponse', () => {
  it('parses fenced JSON and strips any accidental HTML tags', () => {
    const reply = '```json\n' + JSON.stringify({
      summary: 'Strong base, needs a clearer opening.',
      searchTips: ['Add <b>Ontario</b> to the title.'],
      aiCitationTips: ['Lead with a 2-sentence definition.'],
      suggestedTitle: 'About Fostering in Ontario | Safe Harbours',
      suggestedDescription: 'Learn how treatment foster care works in Ontario with 24/7 support from Safe Harbours.',
      suggestedLeadAnswer: 'Safe Harbours provides treatment foster care in Ontario with 24/7 support.',
      suggestedQuestions: ['How long does foster parent training take in Ontario?'],
    }) + '\n```';

    const parsed = parseAiReviewResponse(reply, 'claude-sonnet-5-6');
    expect(parsed).toEqual({
      summary: 'Strong base, needs a clearer opening.',
      searchTips: ['Add Ontario to the title.'],
      aiCitationTips: ['Lead with a 2-sentence definition.'],
      suggestedTitle: 'About Fostering in Ontario | Safe Harbours',
      suggestedDescription: 'Learn how treatment foster care works in Ontario with 24/7 support from Safe Harbours.',
      suggestedLeadAnswer: 'Safe Harbours provides treatment foster care in Ontario with 24/7 support.',
      suggestedQuestions: ['How long does foster parent training take in Ontario?'],
      model: 'claude-sonnet-5-6',
    });
  });

  it('returns null on unreadable text', () => {
    expect(parseAiReviewResponse('Not JSON at all', 'claude-sonnet-5-6')).toBeNull();
    expect(parseAiReviewResponse('{}', 'claude-sonnet-5-6')).toBeNull();
  });
});

describe('requestAiReview', () => {
  const sampleInput = {
    kind: 'page' as const,
    path: '/about-fostering',
    title: 'About Fostering | Safe Harbours',
    description: '',
    focusPhrase: 'foster care Ontario',
    plainText: 'Safe Harbours supports foster families across Ontario.',
    headings: ['About Fostering'],
    faqCount: 4,
    noindex: false,
  };

  it('answers 503 configured:false when ANTHROPIC_API_KEY is missing', async () => {
    const res = await requestAiReview({ apiKey: '', input: sampleInput });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(503);
      expect(res.configured).toBe(false);
    }
  });

  it('posts a Sonnet 5.6-compatible request body (no temperature, high max_tokens, output_config.effort)', async () => {
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    const fetchMock: typeof fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({
        url,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === 'string' ? init.body : '',
      });
      return Promise.resolve(new Response(JSON.stringify({
        stop_reason: 'end_turn',
        content: [{
          type: 'text',
          text: JSON.stringify({
            summary: 'Solid page.',
            searchTips: ['Write a custom description.'],
            aiCitationTips: ['Add concrete Ontario steps.'],
            suggestedTitle: 'About Fostering in Ontario | Safe Harbours',
            suggestedDescription: 'Discover how treatment foster care works in Ontario with training and 24/7 support from Safe Harbours.',
            suggestedLeadAnswer: 'Safe Harbours is an Ontario treatment foster care agency supporting families 24/7.',
            suggestedQuestions: ['Who can become a foster parent in Ontario?'],
          }),
        }],
      }), { status: 200 }));
    };

    const outcome = await requestAiReview({
      apiKey: 'sk-ant-test',
      model: 'claude-sonnet-5-6',
      input: sampleInput,
      fetchImpl: fetchMock,
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.review.summary).toBe('Solid page.');
      expect(outcome.review.model).toBe('claude-sonnet-5-6');
    }
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/messages');
    expect(calls[0].headers['x-api-key']).toBe('sk-ant-test');

    const sent = JSON.parse(calls[0].body) as Record<string, unknown>;
    expect(sent.model).toBe('claude-sonnet-5-6');
    expect(sent).not.toHaveProperty('temperature');
    expect(sent).not.toHaveProperty('top_p');
    expect(sent).not.toHaveProperty('top_k');
    expect(Number(sent.max_tokens)).toBeGreaterThanOrEqual(4096);
    expect(sent.output_config).toEqual({ effort: 'low' });

    // Every model the menu offers takes the low effort; the two older ones without it don't get it.
    await requestAiReview({ apiKey: 'sk-ant-test', model: 'claude-haiku-5-5', input: sampleInput, fetchImpl: fetchMock });
    expect(JSON.parse(calls.pop()?.body ?? '{}')).toMatchObject({ output_config: { effort: 'low' } });
    await requestAiReview({
      apiKey: 'sk-ant-test',
      model: 'claude-haiku-4-5',
      input: sampleInput,
      fetchImpl: fetchMock,
    });
    const haikuSent = JSON.parse(calls[1].body) as Record<string, unknown>;
    expect(haikuSent).not.toHaveProperty('output_config');
  });

  it('reports max_tokens truncation and refusals clearly', async () => {
    const truncated = await requestAiReview({
      apiKey: 'k',
      input: sampleInput,
      fetchImpl: () => Promise.resolve(new Response(JSON.stringify({ stop_reason: 'max_tokens', content: [] }), { status: 200 })),
    });
    expect(truncated.ok).toBe(false);
    if (!truncated.ok) expect(truncated.error).toContain('cut off');

    const refused = await requestAiReview({
      apiKey: 'k',
      input: sampleInput,
      fetchImpl: () => Promise.resolve(new Response(JSON.stringify({ stop_reason: 'refusal', content: [] }), { status: 200 })),
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toContain('declined');
  });

  it('says what to do when trying again would not help', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const answers = (status: number): typeof fetch => () => Promise.resolve(new Response('{}', { status }));
    const cases: [typeof fetch, string][] = [
      [answers(402), 'Billing'],
      [answers(400), 'another model under Settings'],
      [() => Promise.reject(new DOMException('slow', 'TimeoutError')), 'quicker model'],
      [() => Promise.reject(new TypeError('offline')), 'Couldn’t reach'],
    ];
    for (const [fetchImpl, words] of cases) {
      expect(await requestAiReview({ apiKey: 'k', input: sampleInput, fetchImpl })).toMatchObject({ ok: false, status: 502, error: expect.stringContaining(words) as string });
    }
  });

  it('handles upstream auth failures and rate limiting gracefully', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const unauthorized = await requestAiReview({
      apiKey: 'bad-key',
      input: sampleInput,
      fetchImpl: () => Promise.resolve(new Response('nope', { status: 401 })),
    });
    expect(unauthorized.ok).toBe(false);
    if (!unauthorized.ok) expect(unauthorized.error).toContain('API key');
    const gone = await requestAiReview({ apiKey: 'k', input: sampleInput, fetchImpl: () => Promise.resolve(new Response('{}', { status: 404 })) });
    if (!gone.ok) expect(gone.error).toContain('Settings');
    expect(gone.ok).toBe(false);

    // Exhaust the 10-call per-minute isolate budget (2 already used above).
    const okFetch: typeof fetch = () => Promise.resolve(new Response(JSON.stringify({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify({ summary: 'ok', searchTips: [], aiCitationTips: [] }) }],
    }), { status: 200 }));
    for (let i = 0; i < 8; i++) {
      await requestAiReview({ apiKey: 'k', input: sampleInput, fetchImpl: okFetch });
    }
    const limited = await requestAiReview({ apiKey: 'k', input: sampleInput, fetchImpl: okFetch });
    expect(limited.ok).toBe(false);
    if (!limited.ok) expect(limited.status).toBe(429);
  });
});
