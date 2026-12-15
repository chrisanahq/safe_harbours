// A job application from a job page's form (components/JobApplication.astro).
// The form is sent as multipart/form-data, with the résumé.
//
// 1) Turnstile must pass; 2) name, email, phone and a résumé are required, and
// the résumé must be a PDF or Word (.docx) file up to 10 MB (checked as FileDrop
// checks it); 3) HR gets an email with the answers and the résumé attached (the
// safety net); 4) FileDrop gets the application, and then the résumé, in the
// background (lib/filedrop.ts; off until it is set up). No answer to a question
// turns anyone away.
import type { APIRoute } from 'astro';
import { site } from '../../data/site';
import { thankYouPathFor } from '../../lib/content';
import { renderEmail } from '../../lib/email';
import { MAX_MESSAGE, MAX_TEXT } from '../../lib/enquiry';
import { fileDropTakesApplications, forwardApplicationToFileDrop, keepAliveFrom } from '../../lib/filedrop';
import { isValidEmail, isValidPhone, oneLine, textField } from '../../lib/form';
import { JOB_APPLICATION_ROLE, MAX_RESUME_BYTES, RESUME_REFUSED, applicationRows, checkResume, readApplication, sha256Hex, type Applicant } from '../../lib/job-application';
import { jobTitle, locationText } from '../../lib/job-pages';
import { json } from '../../lib/json-response';
import { openJob } from '../../lib/careers';
import { hrTo, resendApiKey, sendEmail, toBase64 } from '../../lib/resend';
import { checkTurnstile } from '../../lib/turnstile';
import { workerSetting } from '../../lib/worker-env';

export const prerender = false;

// The résumé and a few kilobytes of answers. A larger request is refused before
// it is read, so it can't fill the Worker's memory.
const MAX_REQUEST_BYTES = MAX_RESUME_BYTES + 64 * 1024;

const LOG = '[apply]';

const fail = (error: string, status: number) => json({ ok: false, error }, status);

/**
 * The request's body, read no further than `max` bytes: null when it is larger.
 * The browser's stated length is not relied on, since a request may come without one.
 */
async function readCapped(request: Request, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    body.set(part, at);
    at += part.byteLength;
  }
  return body;
}

export const POST: APIRoute = async ({ request, clientAddress, locals }) => {
  // Off, like the form, until FileDrop takes job applications (owner, 2026-12-08: "Form hidden until FileDrop").
  if (!fileDropTakesApplications()) return fail(`This form is not available right now. Please email your résumé to ${site.recruitmentEmail}.`, 503);
  const type = request.headers.get('content-type') ?? '';
  if (!type.toLowerCase().startsWith('multipart/form-data')) return fail('Invalid request.', 400);
  // A stated length over the limit is refused before reading anything.
  if (Number(request.headers.get('content-length') ?? '0') > MAX_REQUEST_BYTES) return fail(RESUME_REFUSED, 413);

  let form: FormData;
  try {
    const body = await readCapped(request, MAX_REQUEST_BYTES);
    if (!body) return fail(RESUME_REFUSED, 413);
    form = await new Response(body, { headers: { 'content-type': type } }).formData();
  } catch {
    return fail('Invalid request.', 400);
  }
  const get = (name: string): string => {
    const value = form.get(name);
    return typeof value === 'string' ? value : '';
  };
  const getAll = (name: string): string[] => form.getAll(name).filter((v): v is string => typeof v === 'string');

  // Honeypot (a field people never see): bots fill it; humans don't.
  if (textField(get('hp'), 200)) return json({ ok: true });

  // 1) The spam check. A site deployed without its secret refuses the form.
  const check = await checkTurnstile({
    secret: workerSetting('TURNSTILE_SECRET_KEY'),
    token: textField(get('token'), 4000),
    ip: clientAddress,
    dev: import.meta.env.DEV,
  });
  if (check === 'not-configured') {
    console.error(`${LOG} TURNSTILE_SECRET_KEY is not set; refusing the form.`);
    return fail(`This form is not available right now. Please email your résumé to ${site.recruitmentEmail}.`, 503);
  }
  if (check !== 'passed') return fail('Verification failed. Please complete the check and try again.', 400);

  // 2) What is required. Names go into the email's subject line, so they are kept to one line.
  const first = oneLine(get('first'), 80);
  const last = oneLine(get('last'), 80);
  // Not cut: an address cut short could still look valid. Too long is refused below.
  const email = textField(get('email'), 1000);
  const phone = textField(get('phone'), 40);
  // A browser sends a note's line breaks as two characters but counts them as one against the box's limit.
  const message = get('msg').replace(/\r\n?/g, '\n').trim();
  if (message.length > MAX_MESSAGE) {
    return fail(`Your note is too long (${MAX_MESSAGE.toLocaleString('en-CA')} characters at most). Please shorten it and send again.`, 422);
  }
  const file = form.get('resume');
  const missing: string[] = [];
  if (!first || !last) missing.push('your first and last name');
  if (!isValidEmail(email) || email.length > MAX_TEXT) missing.push('a valid email address');
  if (!isValidPhone(phone)) missing.push('a 10-digit phone number');
  if (!(file instanceof File) || file.size === 0) missing.push('your résumé');
  if (missing.length) return fail(`Please include ${missing.join(', ')}.`, 422);
  if (!(file instanceof File) || file.size > MAX_RESUME_BYTES) return fail(RESUME_REFUSED, 422);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const resume = checkResume(file.name, bytes);
  if (!resume) return fail(RESUME_REFUSED, 422);

  // The job, from its published page: its own title and town, never the form's word for them.
  const slug = get('job').trim().toLowerCase();
  let current: Awaited<ReturnType<typeof openJob>>;
  try {
    current = await openJob(slug);
  } catch {
    return fail('We couldn’t check whether this job is still open. Your application hasn’t been sent. Please try again.', 503);
  }
  if (!current) {
    return json({ ok: false, closed: true, error: 'This job has closed. Your application and résumé were not sent.' }, 410);
  }
  const { page, job } = current;
  const jobName = oneLine(jobTitle(job, page.title), 150);
  const location = locationText(job);

  const application = readApplication(get, getAll, job);
  const applicant: Applicant = {
    first,
    last,
    email,
    phone,
    message,
    application,
    job: { title: jobName, url: `${site.url}/careers/${slug}` },
  };
  const rows = applicationRows(application, location, job);
  const fullName = `${first} ${last}`;

  // 3) Email HR, with the résumé.
  const text =
    `New job application\n\n` +
    `Job: ${jobName}\n` +
    `Job page: ${site.url}/careers/${slug}\n` +
    `Name: ${fullName}\n` +
    `Email: ${email}\n` +
    `Phone: ${phone}\n` +
    `Résumé: ${resume.fileName} (attached)\n\n` +
    `${rows.map((r) => `${r.question} ${r.value}`).join('\n')}\n` +
    (message ? `\n${message}\n` : '');
  const html = renderEmail({
    tag: JOB_APPLICATION_ROLE,
    tagAccent: 'coral',
    title: fullName,
    subtitle: `Applied for ${jobName}`,
    preheader: `${fullName} applied for ${jobName}`,
    email,
    phone,
    message: message || undefined,
    rows: [{ label: 'Résumé', value: `${resume.fileName} (attached)` }, ...rows.map(({ label, value }) => ({ label, value }))],
  });
  const apiKey = resendApiKey();
  const emailSent: Promise<boolean> = apiKey
    ? sendEmail(
        apiKey,
        {
          to: [hrTo()],
          reply_to: email,
          subject: `[${JOB_APPLICATION_ROLE}] ${jobName}: ${fullName}`,
          html,
          text,
          attachments: [{ filename: resume.fileName, content: toBase64(bytes) }],
        },
        LOG,
      )
    : Promise.resolve(false);

  // 4) FileDrop, whether or not the email went (in the background).
  const declaration = { ...resume, contentLength: bytes.length, sha256: await sha256Hex(bytes) };
  forwardApplicationToFileDrop(keepAliveFrom(locals), applicant, { declaration, bytes }, text, emailSent);

  if (!apiKey) {
    if (!import.meta.env.DEV) return fail(`Applications can't be sent right now. Please email your résumé to ${site.recruitmentEmail}.`, 500);
    console.warn(`${LOG} No RESEND_TOKEN set — skipping the email (dev only).`);
    return json({ ok: true, dev: true, redirect: await thankYouPathFor(JOB_APPLICATION_ROLE) });
  }
  if (!(await emailSent)) {
    return fail(`We could not send your application. Please try again, or email your résumé to ${site.recruitmentEmail}.`, 502);
  }
  return json({ ok: true, redirect: await thankYouPathFor(JOB_APPLICATION_ROLE) });
};
