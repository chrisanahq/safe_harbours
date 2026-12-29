// "Suggest edits" for the /admin editors: sends the page's texts to Claude on a click and
// answers with new wording for some of them. Stores nothing.
import type { APIRoute } from 'astro';
import { isAuthed } from '../../../../lib/admin';
import { parseAiEditsInput, requestAiEdits } from '../../../../lib/ai-edits';
import { AI_MODEL_KEY, resolveAiModel } from '../../../../lib/ai-models';
import { getSettingsStrict } from '../../../../lib/content';
import { json, readJsonObject } from '../../../../lib/json-response';
import { workerSetting } from '../../../../lib/worker-env';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  const raw = await readJsonObject(request);
  if (!raw) return json({ ok: false, error: 'Invalid JSON' }, 400);

  const parsed = parseAiEditsInput(raw);
  if (!parsed.ok) return json({ ok: false, error: parsed.error }, 400);

  // The one picked in Settings; AI_REVIEW_MODEL (a Worker setting) counts until one is.
  let model: string;
  try {
    model = resolveAiModel((await getSettingsStrict())[AI_MODEL_KEY], workerSetting('AI_REVIEW_MODEL'));
  } catch (err) {
    console.error('admin/seo/ai-edits: settings read failed', err);
    return json({ ok: false, error: 'The settings couldn’t be read just now, so nothing was sent. Please try again.' }, 503);
  }

  const outcome = await requestAiEdits({ apiKey: workerSetting('ANTHROPIC_API_KEY'), model, input: parsed.input });
  if (!outcome.ok) return json({ ok: false, configured: outcome.configured, error: outcome.error }, outcome.status);
  return json({ ok: true, result: outcome.result });
};
