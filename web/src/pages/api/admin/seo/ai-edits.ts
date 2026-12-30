// "Suggest edits" for the /admin editors: sends the page's texts to Claude on a click and
// answers with new wording for some of them. Stores nothing.
import type { APIRoute } from 'astro';
import { isAuthed } from '../../../../lib/admin';
import { CONTEXT_FAILED, loadAiContext } from '../../../../lib/ai-context';
import { parseAiEditsInput, requestAiEdits } from '../../../../lib/ai-edits';
import { json, readJsonObject } from '../../../../lib/json-response';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  const raw = await readJsonObject(request);
  if (!raw) return json({ ok: false, error: 'Invalid JSON' }, 400);

  const parsed = parseAiEditsInput(raw);
  if (!parsed.ok) return json({ ok: false, error: parsed.error }, 400);

  let added: Awaited<ReturnType<typeof loadAiContext>>;
  try {
    added = await loadAiContext(parsed.input.path, {
      images: parsed.input.images,
      origin: new URL(request.url).origin,
    });
  } catch (err) {
    console.error('admin/seo/ai-edits: read failed', err);
    return json({ ok: false, error: CONTEXT_FAILED }, 503);
  }

  const outcome = await requestAiEdits({ ...added, input: parsed.input });
  if (!outcome.ok) return json({ ok: false, configured: outcome.configured, error: outcome.error }, outcome.status);
  return json({ ok: true, result: outcome.result });
};
