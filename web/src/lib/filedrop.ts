// Sends each contact-form enquiry and job application to FileDrop, the agency's
// records system, which keeps it and files it under Safe Harbours. The email to
// the team or HR (api/contact.ts, api/apply.ts) stays the safety net: this runs
// alongside it, whether or not that email was sent, in the background, and never
// changes the visitor's answer.
//
// Off until FILEDROP_CONNECTION_CODE is set on the Worker; then FILEDROP_URL is
// needed too. FileDrop's rules (its plan for website enquiries, section 7, and
// for job applicants, section 11): a POST to /api/website/enquiries with
// `Authorization: Bearer <connection code>` (an administrator makes the code in
// FileDrop's Settings › Website Connections) and a webhook-id that stays the
// same on every retry (FileDrop files each id once). 5xx answers and network
// failures are retried; anything else is not, and a 401 means the code was
// revoked or replaced. A job application's
// résumé is then uploaded straight to the one-time address FileDrop answers
// with. If FileDrop never takes something, an alert email with it goes to
// ALERT_TO (or, without it, to whoever got the email: the team or HR), so
// nothing is lost.
//
// Adapted from the sister site's tested sender, which follows the same rules.
import { fileDropBody, type Enquiry } from './enquiry';
import { applicationBody, type Applicant, type ResumeDeclaration } from './job-application';
import { isRecord } from './plain-object';
import { contactTo, hrTo, resendApiKey, sendEmail } from './resend';
import { workerSetting } from './worker-env';

const PATH = '/api/website/enquiries';
// FileDrop's edge refuses a request without a User-Agent.
const USER_AGENT = 'SafeHarboursWebsite/1.0 (+https://www.safeharbours.ca)';
// FileDrop refuses bodies over 32 KB; the forms' limits keep a real one well under.
const MAX_BODY_BYTES = 32 * 1024;

// Cloudflare keeps background work alive for about 30 seconds after the reply.
// Attempts stop starting after the budget, leaving time for the alert.
const ENQUIRY_BUDGET_MS = 17_000;
// A job application: the post, the résumé's upload and its retries, together,
// leaving time for the alert (its email may take up to 10 seconds).
const APPLICATION_BUDGET_MS = 20_000;
// Of which the first post may take at most this long, leaving time to upload.
const APPLICATION_POST_BUDGET_MS = 10_000;
const ATTEMPT_TIMEOUT_MS = 6_000;
// FileDrop's plan: about 8 seconds for each upload of the résumé.
const UPLOAD_TIMEOUT_MS = 8_000;
// Waits before the second, third and fourth attempts.
const BACKOFF_MS = [1_000, 2_000, 4_000];
// Waits before the second and third upload of the résumé.
const UPLOAD_BACKOFF_MS = [500, 1_000];

/** A way to keep work running after the reply: the Worker's ctx.waitUntil. */
export type KeepAlive = (work: Promise<unknown>) => void;

/** The Worker's ctx.waitUntil from a request's `locals` (the Cloudflare adapter puts the Worker's context on `locals.cfContext`). */
export function keepAliveFrom(locals: unknown): KeepAlive | undefined {
  const ctx = (locals as { cfContext?: { waitUntil?: (work: Promise<unknown>) => void } }).cfContext;
  const waitUntil = ctx?.waitUntil?.bind(ctx);
  return waitUntil ? (work) => { waitUntil(work); } : undefined;
}

/**
 * True when FileDrop takes job applications: it is set up, and
 * FILEDROP_JOB_APPLICATIONS is "on". FileDrop's job applicants come after its
 * enquiries; until that part of FileDrop is live it refuses every application,
 * so turning on the enquiry copy must not turn on the job form. The form is
 * shown only when this is true (owner, 2026-12-08: "Form hidden until FileDrop").
 */
export function fileDropTakesApplications(): boolean {
  return workerSetting('FILEDROP_CONNECTION_CODE') !== '' && workerSetting('FILEDROP_URL') !== '' && workerSetting('FILEDROP_JOB_APPLICATIONS').toLowerCase() === 'on';
}

/** Why something didn't reach FileDrop: for the log and the alert, never holding anything the visitor typed. */
interface Failure {
  reason: string;
  todo: string;
}

/** FileDrop's answer other than a 5xx: its status, its JSON (null when it sent none) and, for a problem, its code and the field at fault. */
interface Answer {
  status: number;
  body: unknown;
  code: string;
  field: string;
}

const isFailure = (x: Answer | Failure): x is Failure => 'reason' in x;
const isJson = (res: Response) => (res.headers.get('content-type') ?? '').toLowerCase().includes('json');
// Let go of an answer's body without reading it, so it doesn't hold a connection.
const discard = (res: Response) => res.body?.cancel().catch(() => undefined);
// A short code or field name from FileDrop, kept only if it is plainly one.
const token = (v: unknown) => (typeof v === 'string' && /^[\w.:-]{1,64}$/.test(v) ? v : '');

/** FileDrop's answers are JSON (problems are application/problem+json with a `code` and maybe a `field`). */
async function readAnswer(res: Response): Promise<unknown> {
  if (!isJson(res)) {
    await discard(res);
    return null;
  }
  try {
    const body: unknown = await res.json();
    return body;
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The address FileDrop is at, or why it can't be used. */
function fileDropUrl(path = PATH): string | Failure {
  let url: URL | null;
  try {
    url = new URL(path, workerSetting('FILEDROP_URL'));
  } catch {
    url = null;
  }
  if (!url || (url.protocol !== 'https:' && !(import.meta.env.DEV && url.protocol === 'http:'))) {
    return { reason: 'FILEDROP_URL on the website is missing or is not an https:// address.', todo: "Set FILEDROP_URL on the Worker to FileDrop's address, such as https://<FileDrop host>." };
  }
  return url.href;
}

const MAKE_A_CODE = "In FileDrop, an administrator makes one in Settings › Website Connections (\"Connect a Website\", the Safe Harbours agency); set it as FILEDROP_CONNECTION_CODE on the Worker.";

/**
 * The website's connection code, or why it can't be used. Never logged. FileDrop
 * makes it as `web_` and 32 random bytes in unpadded base64url (43 characters).
 */
function connectionCode(): string | Failure {
  const code = workerSetting('FILEDROP_CONNECTION_CODE');
  if (/^web_[A-Za-z0-9_-]{43}$/.test(code)) return code;
  return { reason: 'FILEDROP_CONNECTION_CODE on the website is not a FileDrop connection code (web_ and 43 more characters).', todo: MAKE_A_CODE };
}

/** A 4xx or 3xx answer: the same request would get the same answer. */
function refused(status: number, code: string, field: string, hand: string): Failure {
  const reason = `FileDrop refused it: HTTP ${status}${code ? ` (${code}${field ? `, ${field}` : ''})` : ''}.`;
  if (status === 401) return { reason, todo: `FileDrop did not accept the website's connection code: it was revoked or replaced in FileDrop, or FILEDROP_CONNECTION_CODE on the Worker is wrong. ${MAKE_A_CODE} ${hand}` };
  if (status === 403 || status === 429) return { reason, todo: `FileDrop's firewall turned it away (${status === 429 ? 'too many requests' : 'blocked'}). ${hand}` };
  if (status === 404 || (status >= 300 && status < 400)) return { reason, todo: `Check FILEDROP_URL on the Worker: it should be FileDrop's address, such as https://<FileDrop host>, with no path. ${hand}` };
  return { reason, todo: `FileDrop found something in it that it would not take. ${hand}` };
}

/** Null when FileDrop filed it (201 new, 200 already received, both JSON), else why not. */
function filed(answer: Answer, hand: string): Failure | null {
  if (answer.status === 200 || answer.status === 201) {
    if (isRecord(answer.body)) return null;
  } else if (answer.status < 200 || answer.status >= 300) {
    return refused(answer.status, answer.code, answer.field, hand);
  }
  return { reason: `The address in FILEDROP_URL answered HTTP ${answer.status}, which is not an answer from FileDrop.`, todo: `Check FILEDROP_URL on the Worker: it should be FileDrop's address, with no path. ${hand}` };
}

/**
 * Post the body with this id and the connection code, retrying FileDrop's 5xx
 * answers and network failures until `deadline`. Returns FileDrop's first other
 * answer, or why it never gave one.
 */
async function deliver(url: string, connection: string, id: string, body: string, deadline: number, log: string, hand: string): Promise<Answer | Failure> {
  if (deadline - Date.now() < 1_000) return { reason: 'There was no time left to reach FileDrop.', todo: hand };
  let last: Failure;
  for (let attempt = 0; ; attempt++) {
    const left = deadline - Date.now();
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': USER_AGENT,
          authorization: `Bearer ${connection}`,
          'webhook-id': id,
        },
        body,
        // A redirect would turn the POST into a GET; FileDrop doesn't redirect.
        redirect: 'manual',
        signal: AbortSignal.timeout(Math.max(1_000, Math.min(ATTEMPT_TIMEOUT_MS, left))),
      });
      const answer = await readAnswer(res);
      const code = isRecord(answer) ? token(answer.code) : '';
      const field = isRecord(answer) ? token(answer.field) : '';
      if (res.status < 500) {
        if (!res.ok) console.error(`${log} FileDrop answered HTTP ${res.status}${code ? ` (${code}${field ? `, ${field}` : ''})` : ''} on attempt ${attempt + 1}.`);
        return { status: res.status, body: answer, code, field };
      }
      console.error(`${log} FileDrop answered HTTP ${res.status}${code ? ` (${code})` : ''} on attempt ${attempt + 1}.`);
      last = { reason: `FileDrop answered HTTP ${res.status}${code ? ` (${code})` : ''}, ${attempt + 1} ${attempt ? 'times' : 'time'}.`, todo: '' };
    } catch (err) {
      const why = err instanceof Error && err.name === 'TimeoutError' ? 'timed out' : 'failed';
      console.error(`${log} Attempt ${attempt + 1} to reach FileDrop ${why}:`, err instanceof Error ? err.message : err);
      last = { reason: `FileDrop could not be reached (${attempt + 1} ${attempt ? 'tries' : 'try'}, the last one ${why}).`, todo: '' };
    }
    const wait = BACKOFF_MS[attempt] as number | undefined;
    // Another attempt only if it would still have at least two seconds.
    if (wait === undefined || deadline - Date.now() < wait + 2_000) break;
    await sleep(wait);
  }
  return { ...last, todo: `FileDrop may be down. ${hand} Check FileDrop is working.` };
}

// ---------------------------------------------------------------------------
// Enquiries
// ---------------------------------------------------------------------------

const ENQUIRY_BY_HAND = 'Enter the enquiry in FileDrop by hand.';

async function sendEnquiry(enquiry: Enquiry, log: string): Promise<Failure | null> {
  const url = fileDropUrl();
  if (typeof url !== 'string') return url;
  const code = connectionCode();
  if (typeof code !== 'string') return code;
  const body = fileDropBody(enquiry);
  if (new TextEncoder().encode(body).length > MAX_BODY_BYTES) {
    return { reason: 'The enquiry is larger than FileDrop accepts (32 KB).', todo: ENQUIRY_BY_HAND };
  }
  const answer = await deliver(url, code, crypto.randomUUID(), body, Date.now() + ENQUIRY_BUDGET_MS, log, ENQUIRY_BY_HAND);
  return isFailure(answer) ? answer : filed(answer, ENQUIRY_BY_HAND);
}

// ---------------------------------------------------------------------------
// Job applications, and their résumé
// ---------------------------------------------------------------------------

const APPLICATION_BY_HAND = "FileDrop does not have this application. HR's email has it, with the résumé attached: work from that email.";
const RESUME_BY_HAND = "FileDrop has the application but not its résumé (it shows \"Résumé not received\"). The résumé is attached to HR's email.";

/** The résumé as checked by api/apply.ts: what FileDrop is told, and the exact bytes. */
export interface ResumeFile {
  declaration: ResumeDeclaration;
  bytes: Uint8Array<ArrayBuffer>;
}

interface Upload {
  url: string;
  headers: Record<string, string>;
}

/** The one-time upload address in FileDrop's answer (resume.upload), or null when it gave none. */
function uploadOf(body: unknown): Upload | null {
  const resume = isRecord(body) ? body.resume : undefined;
  const upload = isRecord(resume) ? resume.upload : undefined;
  if (!isRecord(upload) || upload.method !== 'PUT' || typeof upload.url !== 'string' || !isRecord(upload.headers)) return null;
  let url: URL;
  try {
    url = new URL(upload.url);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && !(import.meta.env.DEV && url.protocol === 'http:')) return null;
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(upload.headers)) {
    // The runtime sets the length (and the host) from the bytes and the address
    // itself, and refuses to be told them; the bytes are exactly the length signed.
    if (typeof value !== 'string' || ['content-length', 'host'].includes(name.toLowerCase())) continue;
    headers[name] = value;
  }
  return { url: url.href, headers };
}

/** The résumé's state in a "duplicate" answer that carries no upload address. */
function resumeStatus(body: unknown): string {
  const resume = isRecord(body) ? body.resume : undefined;
  return isRecord(resume) ? token(resume.status) : '';
}

type UploadResult = { result: 'done' } | { result: 'expired' | 'failed'; reason: string };

/**
 * PUT the exact bytes to the upload address, with every header it came with.
 * A network failure or 5xx is tried again, at most twice more; a 400 or 403
 * means the address expired or the bytes don't match ('expired': ask FileDrop
 * for a fresh address); anything else, or running out of time, is 'failed'.
 */
async function uploadResume(upload: Upload, bytes: Uint8Array<ArrayBuffer>, deadline: number, log: string): Promise<UploadResult> {
  let reason = 'There was no time left to upload the résumé.';
  for (let attempt = 0; attempt < 3; attempt++) {
    const left = deadline - Date.now();
    if (left < 2_000) break;
    try {
      const res = await fetch(upload.url, {
        method: 'PUT',
        headers: upload.headers,
        body: bytes,
        redirect: 'manual',
        signal: AbortSignal.timeout(Math.min(UPLOAD_TIMEOUT_MS, left)),
      });
      // The storage service answers in XML; nothing in it is needed.
      await discard(res);
      if (res.ok) return { result: 'done' };
      console.error(`${log} The résumé upload answered HTTP ${res.status} on attempt ${attempt + 1}.`);
      if (res.status === 400 || res.status === 403) return { result: 'expired', reason: `The résumé's upload address refused it (HTTP ${res.status}).` };
      if (res.status < 500) return { result: 'failed', reason: `The résumé's upload address refused it (HTTP ${res.status}).` };
      reason = `The résumé's upload failed (HTTP ${res.status}, ${attempt + 1} ${attempt ? 'tries' : 'try'}).`;
    } catch (err) {
      const why = err instanceof Error && err.name === 'TimeoutError' ? 'timed out' : 'failed';
      console.error(`${log} The résumé upload ${why} on attempt ${attempt + 1}:`, err instanceof Error ? err.message : err);
      reason = `The résumé's upload ${why} (${attempt + 1} ${attempt ? 'tries' : 'try'}).`;
    }
    const wait = UPLOAD_BACKOFF_MS[attempt] as number | undefined;
    if (wait === undefined || deadline - Date.now() < wait + 2_000) break;
    await sleep(wait);
  }
  return { result: 'failed', reason };
}

async function sendApplication(applicant: Applicant, resume: ResumeFile | null, log: string): Promise<Failure | null> {
  const url = fileDropUrl();
  if (typeof url !== 'string') return url;
  const code = connectionCode();
  if (typeof code !== 'string') return code;

  const started = Date.now();
  const deadline = started + APPLICATION_BUDGET_MS;
  // One id for the application: every repeat post (without the résumé, or for a
  // fresh upload address) is the same submission to FileDrop.
  const id = crypto.randomUUID();
  let body = applicationBody(applicant, resume?.declaration ?? null);
  if (new TextEncoder().encode(body).length > MAX_BODY_BYTES) {
    return { reason: 'The application is larger than FileDrop accepts (32 KB).', todo: APPLICATION_BY_HAND };
  }

  let answer = await deliver(url, code, id, body, Math.min(deadline, started + APPLICATION_POST_BUDGET_MS), log, APPLICATION_BY_HAND);
  if (isFailure(answer)) return answer;
  // FileDrop refused the résumé, and so filed nothing: send the application
  // without it. HR's email has the file.
  if (resume && answer.status === 422 && (answer.field.startsWith('resume.') || answer.code === 'resume_not_accepted')) {
    console.error(`${log} FileDrop would not take the résumé (${answer.code}, ${answer.field}); sending the application without it.`);
    resume = null;
    body = applicationBody(applicant, null);
    answer = await deliver(url, code, id, body, deadline, log, APPLICATION_BY_HAND);
    if (isFailure(answer)) return answer;
  }
  const notFiled = filed(answer, APPLICATION_BY_HAND);
  if (notFiled) return notFiled;
  if (!resume) return null;

  // Upload the résumé. An expired address is asked for again, once.
  for (let round = 0; round < 2; round++) {
    const upload = uploadOf(answer.body);
    if (!upload) {
      // Already received before, and FileDrop has the résumé or is collecting it.
      const status = resumeStatus(answer.body);
      if (status === 'kept') return null;
      return { reason: `FileDrop filed the application but gave no address to upload its résumé to${status ? ` (résumé ${status})` : ''}.`, todo: RESUME_BY_HAND };
    }
    const put = await uploadResume(upload, resume.bytes, deadline, log);
    if (put.result === 'done') return null;
    if (put.result === 'failed' || round === 1) return { reason: put.reason, todo: RESUME_BY_HAND };
    // A fresh address is worth asking for only with time left to upload to it.
    if (deadline - Date.now() < 4_000) return { reason: `${put.reason} There was no time left to ask FileDrop for a fresh address.`, todo: RESUME_BY_HAND };
    const again = await deliver(url, code, id, body, deadline - 2_000, log, RESUME_BY_HAND);
    if (isFailure(again)) return { reason: `${put.reason} Then: ${again.reason}`, todo: RESUME_BY_HAND };
    const notAgain = filed(again, RESUME_BY_HAND);
    if (notAgain) return { reason: `${put.reason} Then: ${notAgain.reason}`, todo: RESUME_BY_HAND };
    answer = again;
  }
  return null;
}

// ---------------------------------------------------------------------------
// The alert, and starting the work
// ---------------------------------------------------------------------------

/** What is being sent, in the alert's words. */
interface Kind {
  log: string;
  subject: string;
  intro: string;
  /** Who the website's own email went to. */
  emailTo: string;
  /** Where the alert goes when ALERT_TO is not set: whoever already gets these. */
  alertFallback: () => string;
  /** What to do when the website's own email did not go either, if that differs from the failure's advice. */
  todoWithoutEmail?: string;
  /** "enquiry" / "application". */
  noun: string;
}

const ENQUIRY: Kind = {
  log: '[contact/filedrop]',
  subject: 'Website enquiry not saved in FileDrop',
  intro: "An enquiry from the website's contact form did not reach FileDrop.",
  emailTo: 'the team',
  alertFallback: contactTo,
  noun: 'enquiry',
};

const APPLICATION: Kind = {
  log: '[apply/filedrop]',
  subject: 'Job application not fully saved in FileDrop',
  intro: "A job application from the website's job form did not fully reach FileDrop.",
  emailTo: 'HR',
  alertFallback: hrTo,
  todoWithoutEmail:
    "Nobody has the résumé: HR's email did not go either. The applicant was told their application failed and asked to try again or email their résumé; if nothing arrives, contact them with the details below.",
  noun: 'application',
};

/** Email the alert address that something didn't reach FileDrop, with it, so it can be entered by hand. */
async function alert(kind: Kind, failure: Failure, text: string, emailSent: Promise<boolean>): Promise<void> {
  const apiKey = resendApiKey();
  if (!apiKey) {
    console.error(`${kind.log} Could not send the alert: RESEND_TOKEN is not set on the Worker.`);
    return;
  }
  const listed = workerSetting('ALERT_TO').split(',').map((s) => s.trim()).filter(Boolean);
  const to = listed.length > 0 ? listed : [kind.alertFallback()];
  // The email usually finished long ago; don't let a hung one hold the alert.
  const sent = await Promise.race([emailSent, sleep(3_000).then(() => null)]);
  const emailLine =
    sent === true
      ? `sent, so ${kind.emailTo} should have this ${kind.noun} too.`
      : sent === false
        ? `NOT sent either. This alert is the only copy of the ${kind.noun}.`
        : 'still sending when this alert was written. Check the mailbox for it.';
  const body =
    `${kind.intro}\n\n` +
    `What happened: ${failure.reason}\n` +
    `The email to ${kind.emailTo}: ${emailLine}\n\n` +
    `What to do: ${sent === false && kind.todoWithoutEmail ? kind.todoWithoutEmail : failure.todo}\n\n` +
    `The ${kind.noun}:\n\n${text}`;
  const accepted = await sendEmail(apiKey, { to, subject: kind.subject, text: body }, kind.log);
  if (!accepted) console.error(`${kind.log} The alert was not sent.`);
}

function start(keepAlive: KeepAlive | undefined, kind: Kind, send: () => Promise<Failure | null>, text: string, emailSent: Promise<boolean>): void {
  if (!workerSetting('FILEDROP_CONNECTION_CODE')) return;
  const work = (async () => {
    const failure = await send();
    if (!failure) return;
    console.error(`${kind.log} The ${kind.noun} did not reach FileDrop. ${failure.reason}`);
    await alert(kind, failure, text, emailSent);
  })().catch((err: unknown) => {
    console.error(`${kind.log} Unexpected error:`, err instanceof Error ? err.message : err);
  });
  if (keepAlive) keepAlive(work);
  else console.warn(`${kind.log} No waitUntil available; FileDrop may not get the ${kind.noun} before the Worker stops.`);
}

/**
 * Send the enquiry to FileDrop in the background, if it is set up (does nothing
 * until FILEDROP_CONNECTION_CODE is set). `enquiryText` is the enquiry as the team's
 * email shows it, and `emailSent` whether that email went out, both for the
 * alert. Never throws.
 */
export function forwardToFileDrop(keepAlive: KeepAlive | undefined, enquiry: Enquiry, enquiryText: string, emailSent: Promise<boolean>): void {
  start(keepAlive, ENQUIRY, () => sendEnquiry(enquiry, ENQUIRY.log), enquiryText, emailSent);
}

/**
 * Send a job application to FileDrop in the background, then upload its résumé
 * to the address FileDrop answers with, if FileDrop takes job applications
 * (fileDropTakesApplications). `text` is the
 * application as HR's email shows it, and `emailSent` whether that email (with
 * the résumé) went out, both for the alert. Never throws.
 */
export function forwardApplicationToFileDrop(keepAlive: KeepAlive | undefined, applicant: Applicant, resume: ResumeFile | null, text: string, emailSent: Promise<boolean>): void {
  if (!fileDropTakesApplications()) return;
  start(keepAlive, APPLICATION, () => sendApplication(applicant, resume, APPLICATION.log), text, emailSent);
}

/** FileDrop is paused (a release answers 503) or can't be reached: a passing state, not a refusal. */
export class FeedDown extends Error {}

/** Server only. The website connection identifies the agency. Never forward a redirect or a browser credential. */
export async function fetchJobFeed(): Promise<unknown> {
  const url = fileDropUrl('/api/website/jobs');
  const code = connectionCode();
  if (typeof url !== 'string' || typeof code !== 'string') {
    console.error('[careers] Job feed configuration is incomplete');
    throw new Error('Job feed configuration is incomplete');
  }
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${code}`, 'User-Agent': USER_AGENT, Accept: 'application/json' },
    redirect: 'manual',
    cache: 'no-store',
    signal: AbortSignal.timeout(5000),
  }).catch(() => {
    console.error('[careers] Could not reach the job feed');
    throw new FeedDown('Job listings unavailable');
  });
  if (!response.ok) {
    await discard(response);
    console.error('[careers] Feed request failed', response.status, response.status === 401 ? refused(401, '', '', '').todo : '');
    if (response.status >= 500) throw new FeedDown('Job listings unavailable');
    throw new Error('Job listings unavailable');
  }
  return readAnswer(response);
}
