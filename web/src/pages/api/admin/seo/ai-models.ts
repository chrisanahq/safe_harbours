// The Claude models to choose from in /admin/settings, straight from Anthropic.
import type { APIRoute } from 'astro';
import { isAuthed } from '../../../../lib/admin';
import { listAiModels } from '../../../../lib/ai-models';
import { json } from '../../../../lib/json-response';
import { workerSetting } from '../../../../lib/worker-env';

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);
  const outcome = await listAiModels(workerSetting('ANTHROPIC_API_KEY'));
  return json(outcome, outcome.ok ? 200 : outcome.status);
};
