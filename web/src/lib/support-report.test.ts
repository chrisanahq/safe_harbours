import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendToSupport, supportDesk, supportReport } from './support-report';

const id = '5f0c6f0e-6f0b-4f0a-9d53-0b6f7c1f2a10';
const sent = { reportId: id, words: '  The photo is sideways. ', urgent: true, screen: 'Resources, editing', browser: 'Safari 26', device: 'Phone', reach: 'call me', person: 'Someone else' };
const desk = { origin: 'https://desk.example', key: 'made-up' };

describe('a problem reported from the editing console', () => {
  it('goes to the desk in its own shape, with the address they signed in with', () => {
    expect(supportReport(sent, 'sam@example.org')).toEqual({ reportId: id, kind: 'problem', urgent: true, words: 'The photo is sideways.', replyTo: 'sam@example.org', screen: 'Resources, editing', browser: 'Safari 26', device: 'Phone' });
  });

  it('says how to reach them when the sign-in does not say who they are', () => {
    expect(supportReport({ reportId: id, words: 'Help', reach: 'call me' }, '')).toEqual({ reportId: id, kind: 'problem', urgent: false, words: 'Help', reach: 'call me' });
  });

  it('is refused without words or an id of its own', () => {
    for (const data of [{}, { ...sent, words: ' ' }, { ...sent, reportId: '../keys' }, { ...sent, reportId: 7 }]) expect(supportReport(data, 'sam@example.org')).toBeNull();
  });
});

describe('the desk', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('is off until it has a secure address and a key', () => {
    expect(supportDesk('https://desk.example/', 'made-up')).toEqual(desk);
    for (const [url, key] of [['', 'made-up'], ['https://desk.example', ''], ['http://desk.example', 'made-up'], ['desk.example', 'made-up']] as const) expect(supportDesk(url, key)).toBeNull();
  });

  it('has a report only when it says so, and never logs the report or the key', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetched = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetched);
    const receipt = '{"number":1042,"uploads":[]}';
    for (const [status, body, kept] of [[200, receipt, true], [410, '{}', true], [200, '<h1>Sign in</h1>', false], [200, 'null', false], [302, null, false], [401, '{}', false], [422, '{}', false], [503, '{}', false]] as const) {
      fetched.mockResolvedValueOnce(new Response(body, { status }));
      expect(await sendToSupport(desk, sent)).toBe(kept);
    }
    fetched.mockRejectedValueOnce(new Error('The photo is sideways.'));
    expect(await sendToSupport(desk, sent)).toBe(false);
    expect(log.mock.calls.flat().join(' ')).not.toMatch(/sideways|made-up/);
    expect(fetched.mock.calls[0]?.[0]).toBe('https://desk.example/api/tickets');
  });
});
