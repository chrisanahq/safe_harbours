// A problem an editor reports from /admin goes to the support desk of the studio
// that builds this site, where a person answers it by email. Off until both
// SUPPORT_DESK_URL (the desk's address, no path) and SUPPORT_DESK_KEY (this
// site's own key, which can only send) are set on the Worker.
//
// The desk keeps one ticket for each report id, so sending one again is safe.
// Nothing here logs what someone wrote, who they are or the key.
import { isValidEmail, oneLine, textField } from './form';
import { isRecord } from './plain-object';

/** The desk, from its two settings, or null while either is missing or the address isn't a secure one. */
export function supportDesk(url: string, key: string): { origin: string; key: string } | null {
  if (!key || !URL.canParse(url)) return null;
  const { protocol, origin, hostname } = new URL(url);
  return protocol === 'https:' || hostname === 'localhost' ? { origin, key } : null;
}
export type SupportDesk = NonNullable<ReturnType<typeof supportDesk>>;

const REPORT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * What the form sent, in the shape the desk takes from every app, or null when it
 * isn't a report. Who sent it comes from their sign-in (`email`, '' with the local
 * password), never from the form.
 */
export function supportReport(data: Record<string, unknown>, email: string): Record<string, unknown> | null {
  const reportId = textField(data.reportId, 36);
  const words = textField(data.words, 20_000);
  if (!REPORT_ID.test(reportId) || !words) return null;
  const known = isValidEmail(email);
  const details = {
    replyTo: known ? email : '',
    reach: known ? '' : oneLine(data.reach, 200),
    screen: oneLine(data.screen, 200),
    browser: oneLine(data.browser, 60),
    device: oneLine(data.device, 20),
  };
  return { reportId, kind: 'problem', urgent: data.urgent === true, words, ...Object.fromEntries(Object.entries(details).filter(([, value]) => value)) };
}

/** True once the desk has the report, or had it and was asked to remove it. */
export async function sendToSupport(desk: SupportDesk, report: Record<string, unknown>): Promise<boolean> {
  try {
    const answer = await fetch(`${desk.origin}/api/tickets`, {
      method: 'POST',
      headers: { authorization: `Bearer ${desk.key}`, 'content-type': 'application/json' },
      body: JSON.stringify(report),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    if (answer.status === 410) return true;
    // Only the desk answers with a ticket's number. A web page in its place means the report never arrived.
    const receipt: unknown = answer.ok ? await answer.json().catch(() => null) : null;
    if (isRecord(receipt) && typeof receipt.number === 'number') return true;
    console.error(`[support] the desk answered ${answer.status}`);
  } catch {
    console.error('[support] the desk could not be reached');
  }
  return false;
}
