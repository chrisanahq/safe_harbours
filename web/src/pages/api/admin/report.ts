import type { APIRoute } from 'astro';
import { editorOf, isAuthed } from '../../../lib/admin';
import { json, readJsonObject } from '../../../lib/json-response';
import { sendToSupport, supportDesk, supportReport } from '../../../lib/support-report';
import { workerSetting } from '../../../lib/worker-env';

// "Report a problem" in the editing console (AdminLayout.astro, lib/support-report.ts).
export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  const desk = supportDesk(workerSetting('SUPPORT_DESK_URL'), workerSetting('SUPPORT_DESK_KEY'));
  if (!desk) return json({ ok: false, error: 'Reporting a problem is not set up here.' }, 503);

  const report = supportReport((await readJsonObject(request)) ?? {}, await editorOf(request));
  if (!report) return json({ ok: false, error: 'Say what happened first.' }, 400);

  // The form keeps what they wrote when this fails, and can send the same report again.
  return (await sendToSupport(desk, report)) ? json({ ok: true }) : json({ ok: false, error: 'It did not go through. Please try again.' }, 502);
};
