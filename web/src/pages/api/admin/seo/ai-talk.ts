// A comment on one suggested edit, for the /admin editors: Claude answers and may reword it
// (lib/ai-talk.ts). Stores nothing.
import type { APIRoute } from 'astro';
import { isAuthed } from '../../../../lib/admin';
import { CONTEXT_FAILED, loadAiContext } from '../../../../lib/ai-context';
import { parseTalkInput, requestTalk } from '../../../../lib/ai-talk';
import { json, readJsonObject } from '../../../../lib/json-response';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  const raw = await readJsonObject(request);
  if (!raw) return json({ ok: false, error: 'Invalid JSON' }, 400);

  const parsed = parseTalkInput(raw);
  if (!parsed.ok) return json({ ok: false, error: parsed.error }, 400);

  let added: Awaited<ReturnType<typeof loadAiContext>>;
  try {
    added = await loadAiContext(parsed.input.page.path);
  } catch (err) {
    console.error('admin/seo/ai-talk: read failed', err);
    return json({ ok: false, error: CONTEXT_FAILED }, 503);
  }

  const outcome = await requestTalk({ ...added, input: parsed.input });
  if (!outcome.ok) return json({ ok: false, configured: outcome.configured, error: outcome.error }, outcome.status);
  return json({ ok: true, result: outcome.result });
};
