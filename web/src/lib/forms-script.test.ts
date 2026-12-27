// @vitest-environment jsdom
//
// Runs the real public form script (public/assets/forms.js) on the
// foster-parent form's and the job form's fields, and checks what it asks for
// and what it sends.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FOSTER_PARENT_ROLE, SCREENING_QUESTIONS } from './enquiry';
import { JOB_APPLICATION_ROLE, MAX_RESUME_BYTES, RESUME_ACCEPT, RESUME_REFUSED } from './job-application';
import { readWeb } from './seed-rows';

const formsSource = readWeb('public/assets/forms.js');

function openForm() {
  const questions = SCREENING_QUESTIONS.map(
    (q) => `<fieldset class="sh-field sh-choice"><legend>${q.question}</legend>
      <label><input type="radio" name="${q.key}" value="yes" required /> Yes</label>
      <label><input type="radio" name="${q.key}" value="no" /> No</label>
      <span class="sh-err" role="alert"></span></fieldset>`,
  ).join('');
  document.body.innerHTML = `
    <form class="sh-form" data-endpoint="/api/contact" data-role="${FOSTER_PARENT_ROLE}" novalidate>
      <div class="sh-field"><input name="first" required value="Sam" /><span class="sh-err"></span></div>
      <div class="sh-field"><input name="last" required value="Lee" /><span class="sh-err"></span></div>
      <div class="sh-field"><input name="email" type="email" required value="sam@example.org" /><span class="sh-err"></span></div>
      <div class="sh-field"><input name="phone" type="tel" required value="9055550100" /><span class="sh-err"></span></div>
      <div class="sh-field"><input name="city" required value="Hamilton" /><span class="sh-err"></span></div>
      ${questions}
      <div class="sh-field"><textarea name="msg">Hello</textarea></div>
      <div class="cf-turnstile"></div><input type="hidden" name="cf-turnstile-response" value="tok" />
      <input type="text" name="hp" value="" />
      <button type="submit">Submit</button>
      <p class="sh-form-error"></p>
    </form>`;
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal('fetch', (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body) as Record<string, unknown>);
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
  });
  (window as unknown as { __TS_KEY: string }).__TS_KEY = 'test-key';
  // The script is a plain browser script, not a module: run it as the page would.
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- runs the shipped form script under test
  (new Function(formsSource) as () => void)();
  const form = document.querySelector('form');
  if (!form) throw new Error('the form is missing');
  const submit = async () => {
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
  };
  const answer = (key: string, value: 'yes' | 'no') => {
    const radio = document.querySelector<HTMLInputElement>(`input[name="${key}"][value="${value}"]`);
    if (!radio) throw new Error(`no ${value} answer for ${key}`);
    radio.checked = true;
  };
  return { form, sent, submit, answer };
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('the foster-parent form script', () => {
  it('asks for an answer to every screening question before sending', async () => {
    const { sent, submit, answer } = openForm();
    answer('crimeConviction', 'no');
    await submit();
    expect(sent).toHaveLength(0);
    const errors = [...document.querySelectorAll('.sh-choice .sh-err')].map((e) => e.textContent);
    expect(errors).toEqual(['', 'Please choose Yes or No', 'Please choose Yes or No', 'Please choose Yes or No']);
  });

  it('sends the answers, the city on its own, and a "yes" like any other answer', async () => {
    const { sent, submit, answer } = openForm();
    answer('crimeConviction', 'no');
    answer('childWelfareInvestigation', 'no');
    answer('substanceUse', 'no');
    answer('smoking', 'yes');
    await submit();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      first: 'Sam',
      city: 'Hamilton',
      msg: 'Hello',
      role: FOSTER_PARENT_ROLE,
      crimeConviction: 'no',
      childWelfareInvestigation: 'no',
      substanceUse: 'no',
      smoking: 'yes',
      token: 'tok',
    });
  });
});

describe('the phone box', () => {
  /** Type into the phone box as a browser reports it: the whole value, and where the cursor is. */
  function typed(value: string, caret = value.length) {
    const { form, sent, submit } = openForm();
    form.querySelectorAll('.sh-choice').forEach((q) => { q.remove(); });
    const box = form.querySelector<HTMLInputElement>('[name="phone"]');
    if (!box) throw new Error('the phone box is missing');
    box.value = value;
    box.setSelectionRange(caret, caret);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    return { box, sent, submit };
  }

  it.each(['+1 905 555 0100', '1-905-555-0100', '19055550100', '905.555.0100'])('sends %s as the same number', async (value) => {
    const { sent, submit } = typed(value);
    await submit();
    expect(sent[0]).toMatchObject({ phone: '(905) 555-0100' });
  });

  it('asks about a number with too many digits instead of cutting it', async () => {
    const { box, sent, submit } = typed('905-555-0100 x12');
    await submit();
    expect(sent).toHaveLength(0);
    expect(box.value).toBe('905-555-0100 x12');
    expect(box.closest('.sh-field')?.querySelector('.sh-err')?.textContent).toContain('extension');
  });

  it('lets the first digit of a 416 number be corrected', () => {
    // "(516) 555-0100" with the wrong 5 deleted, then a 4 typed there.
    const { box } = typed('(16) 555-0100', 1);
    expect(box.value).toBe('(16) 555-0100');
    box.value = '(416) 555-0100';
    box.setSelectionRange(2, 2);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    expect(box.value).toBe('(416) 555-0100');
    expect(box.selectionStart).toBe(2);
  });

  it('keeps the cursor in place when a digit is corrected in the middle', () => {
    // "(905) 555-0100" with the last 5 deleted: the cursor stays after the second 5.
    const { box } = typed('(905) 55-0100', 8);
    expect(box.value).toBe('(905) 550-100');
    expect(box.selectionStart).toBe(8);
  });
});

describe('the job form script', () => {
  /** The job form's file box and a few of its questions, with the chosen file. */
  function openJobForm(file: { name: string; size: number }) {
    document.body.innerHTML = `
      <form class="sh-form" data-endpoint="/api/apply" data-multipart data-role="${JOB_APPLICATION_ROLE}" data-event="job_application" novalidate>
        <input type="hidden" name="job" value="child-and-youth-worker" />
        <fieldset class="sh-field sh-choice"><input type="radio" name="cywDiploma" value="yes" checked /><input type="radio" name="cywDiploma" value="no" /></fieldset>
        <div class="sh-field"><input name="experienceYears" type="number" min="0" max="60" step="any" value="4.25" /><span class="sh-err"></span></div>
        <fieldset class="sh-field sh-choice">
          <input type="checkbox" name="settings" value="foster_care" checked /><input type="checkbox" name="settings" value="school" checked /><input type="checkbox" name="settings" value="other" />
        </fieldset>
        <div class="sh-field"><input name="first" required value="Sam" /><span class="sh-err"></span></div>
        <div class="sh-field"><input name="email" type="email" required value="sam@example.org" /><span class="sh-err"></span></div>
        <div class="sh-field"><input name="phone" type="tel" required value="9055550100" /><span class="sh-err"></span></div>
        <div class="sh-field"><input name="resume" type="file" required accept="${RESUME_ACCEPT}" data-max-bytes="${MAX_RESUME_BYTES}" data-err="${RESUME_REFUSED}" /><span class="sh-err"></span></div>
        <fieldset class="sh-field sh-choice"><input type="checkbox" name="consentToChecks" value="yes" /></fieldset>
        <div class="cf-turnstile"></div><input type="hidden" name="cf-turnstile-response" value="tok" />
        <input type="text" name="hp" value="" />
        <button type="submit">Submit</button>
        <p class="sh-form-error"></p>
      </form>`;
    // jsdom can't choose a file, so the box reports one as a browser would.
    const box = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (!box) throw new Error('the file box is missing');
    Object.defineProperty(box, 'files', { value: [file] });
    Object.defineProperty(box, 'value', { get: () => `C:\\fakepath\\${file.name}` });
    const sent: { url: string; body: unknown; headers: unknown }[] = [];
    vi.stubGlobal('fetch', (url: string, init: { body: unknown; headers?: unknown }) => {
      sent.push({ url, body: init.body, headers: init.headers });
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
    });
    const events: Record<string, unknown>[] = [];
    (window as unknown as { dataLayer: { push: (e: Record<string, unknown>) => void } }).dataLayer = { push: (e) => events.push(e) };
    (window as unknown as { __TS_KEY: string }).__TS_KEY = 'test-key';
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- runs the shipped form script under test
    (new Function(formsSource) as () => void)();
    const form = document.querySelector('form');
    if (!form) throw new Error('the form is missing');
    const submit = async () => {
      form.dispatchEvent(new Event('submit', { cancelable: true }));
      await new Promise((r) => setTimeout(r, 0));
    };
    return { sent, events, submit };
  }

  it('explains closure, focuses other jobs and leaves the application unsent', async () => {
    const { events, submit } = openJobForm({ name: 'cv.pdf', size: 1000 });
    vi.stubGlobal('fetch', () => Promise.resolve({
      status: 410, ok: false, json: () => Promise.resolve({ closed: true, error: 'This job has closed.' }),
    }));
    await submit();
    const link = document.querySelector('.sh-form-error a');
    expect(link?.getAttribute('href')).toBe('/careers#job_list');
    expect(document.activeElement).toBe(link);
    document.querySelector('[name=first]')?.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.querySelector('.sh-form-error a')).toBe(link);
    expect(document.querySelector('button')?.disabled).toBe(true);
    expect(events).toHaveLength(0);
  });

  it('refuses a file that is not a PDF or .docx, or is over 10 MB, before sending', async () => {
    for (const file of [{ name: 'cv.doc', size: 1000 }, { name: 'cv.pdf', size: MAX_RESUME_BYTES + 1 }]) {
      const { sent, submit } = openJobForm(file);
      await submit();
      expect(sent).toHaveLength(0);
      expect(document.querySelector('input[type="file"] + .sh-err')?.textContent).toBe(RESUME_REFUSED);
    }
  });

  it('sends the whole form, with the spam-check token, and counts it as an application, not a lead', async () => {
    const { sent, events, submit } = openJobForm({ name: 'cv.PDF', size: 2000 });
    await submit();
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('/api/apply');
    expect(sent[0].headers).toBeUndefined();
    const body = sent[0].body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect(body.get('token')).toBe('tok');
    expect(body.has('cf-turnstile-response')).toBe(false);
    expect(body.get('job')).toBe('child-and-youth-worker');
    expect(body.get('cywDiploma')).toBe('yes');
    expect(body.getAll('settings')).toEqual(['foster_care', 'school']);
    expect(body.has('consentToChecks')).toBe(false);
    expect(events[0]).toMatchObject({ event: 'job_application', form_id: JOB_APPLICATION_ROLE });
  });
});
