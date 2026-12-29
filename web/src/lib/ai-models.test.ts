import type { APIContext } from 'astro';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../test/cloudflare-workers';
import { testDb } from '../../test/d1';
import { GET as models } from '../pages/api/admin/seo/ai-models';
import { POST as suggest } from '../pages/api/admin/seo/ai-edits';
import { POST as saveSettings } from '../pages/api/admin/settings';
import { resetAiRateLimit } from './ai-edits';
import { AI_MODEL_KEY, DEFAULT_AI_REVIEW_MODEL, listAiModels, menuModels, resolveAiModel } from './ai-models';
import { getSettingsStrict, setSettings } from './content';

/** A model as Anthropic lists it, with the fields the menu reads. */
const model = (id: string, line: string | null, about: Record<string, unknown> = {}) => ({
  type: 'model', id, line, display_name: id.replace(/-/g, ' '), lifecycle: 'active',
  capabilities: { effort: { supported: true, medium: { supported: true } }, structured_outputs: { supported: true } }, ...about,
});
const LIST = { data: [
  model('claude-opus-9', 'opus', { display_name: 'Claude <b>Opus 9</b>' }),
  model('claude-haiku-9', 'haiku'),
  model('claude-opus-8', 'opus'),
  model('claude-opus-7', 'opus', { lifecycle: 'deprecated' }),
  model('claude-haiku-4-5', 'haiku', { capabilities: { effort: { supported: false, medium: { supported: false } } } }),
  model('claude-odd', null, { capabilities: null }),
  model('claude-no-set-form', null, { capabilities: { effort: { supported: true, medium: { supported: true } }, structured_outputs: { supported: false } } }),
  model('claude-new-kind', null),
] };

describe('the menu of models', () => {
  it('keeps the models that can suggest edits, and marks the newest of each kind', () => {
    expect(menuModels(LIST)).toEqual([
      { id: 'claude-opus-9', name: 'Claude Opus 9', newest: true },
      { id: 'claude-haiku-9', name: 'claude haiku 9', newest: true },
      { id: 'claude-opus-8', name: 'claude opus 8', newest: false },
      { id: 'claude-new-kind', name: 'claude new kind', newest: false },
    ]);
    for (const odd of [null, [], {}, { data: 'x' }, { data: [null, 3, { id: '<script>' }] }]) expect(menuModels(odd)).toEqual([]);
  });

  it('says why there is no list: no key, a refused key, no answer, nothing in it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const never = vi.fn<typeof fetch>();
    expect(await listAiModels('', never)).toMatchObject({ ok: false, status: 503 });
    expect(never).not.toHaveBeenCalled();
    const answers = (status: number, body: unknown): typeof fetch => () => Promise.resolve(new Response(JSON.stringify(body), { status }));
    expect(await listAiModels('k', answers(401, {}))).toMatchObject({ ok: false, error: expect.stringContaining('rejected') as string });
    for (const broken of [answers(500, {}), answers(200, { data: [] }), () => Promise.reject(new Error('offline'))]) {
      expect(await listAiModels('k', broken)).toMatchObject({ ok: false, status: 502, error: expect.stringContaining('couldn’t be loaded') as string });
    }
  });
});

describe('resolveAiModel', () => {
  it('takes the first that is a model’s name, else the default', () => {
    expect(resolveAiModel('claude-opus-9', 'claude-haiku-9')).toBe('claude-opus-9');
    expect(resolveAiModel(undefined, ' claude-haiku-9 ')).toBe('claude-haiku-9');
    expect(resolveAiModel('bad model with spaces!', '')).toBe(DEFAULT_AI_REVIEW_MODEL);
    expect(resolveAiModel()).toBe(DEFAULT_AI_REVIEW_MODEL);
  });
});

describe('picking a model in Settings', () => {
  const asked: { url: string; model?: unknown }[] = [];
  beforeEach(() => {
    asked.length = 0;
    resetAiRateLimit();
    Object.assign(env, { DB: testDb().d1, ADMIN_TOKEN: 'pw', ANTHROPIC_API_KEY: 'sk-ant-test' });
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      asked.push({ url, ...(typeof init?.body === 'string' ? { model: (JSON.parse(init.body) as { model: unknown }).model } : {}) });
      const reply = { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"summary":"Fine.","edits":[],"questions":[],"tips":[]}' }] };
      return Promise.resolve(new Response(JSON.stringify(url.includes('/v1/models') ? LIST : reply)));
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of ['DB', 'ADMIN_TOKEN', 'ANTHROPIC_API_KEY', 'AI_REVIEW_MODEL']) Reflect.deleteProperty(env, k);
  });

  const call = async (route: typeof suggest, body?: unknown, signedIn = true) => {
    const request = new Request('https://x.example/api', {
      method: body === undefined ? 'GET' : 'POST', headers: signedIn ? { cookie: 'sh_admin=pw' } : {}, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const res = await route({ request } as APIContext);
    return { status: res.status, body: await res.json<Record<string, unknown>>() };
  };
  const page = { kind: 'page', path: '/about-fostering', texts: [{ id: 's0.heading', where: 'Page title', format: 'line', text: 'About Fostering' }] };

  it('lists the models for a signed-in editor only', async () => {
    expect((await call(models, undefined, false)).status).toBe(401);
    expect(asked).toEqual([]);
    const { status, body } = await call(models);
    expect([status, (body.models as unknown[]).length]).toEqual([200, 4]);
    expect(JSON.stringify(body)).not.toContain('sk-ant-test');
  });

  it('keeps the pick, leaves it alone when a save doesn’t name one, and refuses what is not a name', async () => {
    expect((await call(saveSettings, { ai_review_model: 'claude-opus-9' })).status).toBe(200);
    expect((await call(saveSettings, { ga4_id: 'G-ABCDEFGHIJ' })).status).toBe(200);
    expect(await getSettingsStrict()).toMatchObject({ [AI_MODEL_KEY]: 'claude-opus-9', ga4_id: 'G-ABCDEFGHIJ' });
    for (const bad of ['', 'not a model', 7, null]) {
      expect(await call(saveSettings, { ai_review_model: bad })).toMatchObject({ status: 400, body: { invalid: [AI_MODEL_KEY] } });
    }
    expect((await getSettingsStrict())[AI_MODEL_KEY]).toBe('claude-opus-9');
  });

  it('asks the picked model, before that with AI_REVIEW_MODEL, and before that with the default', async () => {
    await call(suggest, page);
    Object.assign(env, { AI_REVIEW_MODEL: 'claude-haiku-9' });
    await call(suggest, page);
    await setSettings({ [AI_MODEL_KEY]: 'claude-opus-9' });
    expect((await call(suggest, page)).body).toMatchObject({ ok: true, result: { model: 'claude-opus-9' } });
    expect(asked.map((a) => a.model)).toEqual([DEFAULT_AI_REVIEW_MODEL, 'claude-haiku-9', 'claude-opus-9']);
  });

  it('sends nothing when the settings can’t be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    Reflect.deleteProperty(env, 'DB');
    expect((await call(suggest, page)).status).toBe(503);
    expect(asked).toEqual([]);
  });
});
