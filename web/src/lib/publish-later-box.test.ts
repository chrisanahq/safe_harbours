// @vitest-environment jsdom
//
// Runs the real script behind "Publish later" in the admin editors
// (public/assets/page-actions.js), on the parts of the page it works with.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readWeb } from './seed-rows';

const byId = (id: string) => { const found = document.getElementById(id); if (!found) throw new Error(`no #${id}`); return found; };
const reload = vi.fn();
const lookAt = vi.fn();
const whole = vi.fn<(url: string, body: object) => Promise<{ ok: boolean; error?: string; data: object }>>();

const shEl = (tag: string, props: object, ...inside: Node[]) => { const made = Object.assign(document.createElement(tag), props); inside.forEach((n) => { made.appendChild(n); }); return made; };
/** Someone clicked Publish, and this is what the server said to it. */
const published = (answer: object = {}) => { document.dispatchEvent(new CustomEvent('sh-published', { detail: { ok: true, ...answer } })); };

function start({ waiting = false, late = false, due = late ? '2027-01-05T12:00:00.000Z' : '2027-01-05T14:00:00.000Z' }: { waiting?: boolean; late?: boolean; due?: string } = {}) {
  document.body.innerHTML = `<div class="editor">
    <button id="publish-later" ${waiting ? 'hidden' : ''}></button><p id="livenote" ${waiting ? 'hidden' : ''}></p>
    ${waiting ? `<div id="waiting" data-id="7" data-due="${due}" data-when="Tuesday, January 5 at 9:00 a.m." ${late ? 'data-late=""' : ''}><button data-look></button><button data-time></button>
      <button data-do="newer">Use it</button><button data-do="cancel">Don’t</button><p class="versions__error" hidden></p></div>` : ''}
    <div id="page-actions" data-kind="campaign" data-item="spring"><p id="page-actions-error" hidden></p></div>
    <dialog id="later-dialog"><form><h2 id="later-title"></h2><input id="later-day" value="2027-01-05"><select id="later-time"><option selected>09:00</option></select>
      <div id="later-new"></div><p class="versions__error" hidden></p><button type="submit"></button><button type="button" data-close></button></form></dialog></div>`;
  Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true; }, close(this: HTMLDialogElement) { this.open = false; } });
  // jsdom's own location can't be watched, so the script is given one that can.
  const run = new Function('window', readWeb('public/assets/page-actions.js')) as (w: object) => void; // eslint-disable-line @typescript-eslint/no-implied-eval -- runs the shipped script under test
  run({ location: { reload }, addEventListener: vi.fn(), shWholePage: whole, shLookAt: lookAt, shEl });
  const press = (selector: string) => { document.querySelector<HTMLElement>(selector)?.click(); return vi.advanceTimersByTimeAsync(0); };
  return { press, dialog: byId('later-dialog') as HTMLDialogElement };
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2027-01-05T13:00:00Z') });
  vi.resetAllMocks();
  whole.mockResolvedValue({ ok: true, data: {} });
});
afterEach(() => { vi.useRealTimers(); });

describe('“Publish later” in an editor', () => {
  it('sends the time that was picked, and opens the editor afresh', async () => {
    const { press, dialog } = start();
    await press('#publish-later');
    expect(dialog.open).toBe(true);
    expect(byId('later-new').hidden).toBe(false);
    await press('#later-dialog [type="submit"]');
    expect(whole).toHaveBeenCalledExactlyOnceWith('/api/admin/later', { action: 'set', id: NaN, day: '2027-01-05', time: '09:00', kind: 'campaign', item: 'spring' });
    expect(reload).toHaveBeenCalledOnce();
  });

  it('says what is wrong with the time, and lets another be picked', async () => {
    whole.mockResolvedValue({ ok: false, error: 'That time has passed.', data: {} });
    const { press, dialog } = start();
    await press('#publish-later');
    await press('#later-dialog [type="submit"]');
    expect(dialog.querySelector('.versions__error')).toMatchObject({ textContent: 'That time has passed.', hidden: false });
    expect(dialog.querySelector('[type="submit"]')).toMatchObject({ disabled: false });
    expect(reload).not.toHaveBeenCalled();
  });

  it('changes the time, uses what is here now, cancels, or shows what waits', async () => {
    const { press } = start({ waiting: true });
    await press('[data-time]');
    expect(byId('later-new').hidden).toBe(true);
    await press('#later-dialog [type="submit"]');
    await press('[data-do="newer"]');
    await press('[data-do="cancel"]');
    expect(whole.mock.calls.map(([, body]) => body)).toEqual([
      { action: 'time', id: 7, day: '2027-01-05', time: '09:00', kind: 'campaign', item: 'spring' },
      { action: 'newer', id: 7, kind: 'campaign', item: 'spring' },
      { action: 'cancel', id: 7, kind: 'campaign', item: 'spring' },
    ]);
    await press('[data-look]');
    expect(lookAt).toHaveBeenCalledExactlyOnceWith(7, 'what goes live Tuesday, January 5 at 9:00 a.m.');
  });

  it('lets nothing be typed that could not be saved, until it is known that nothing was changed', async () => {
    let answer: (r: { ok: boolean; error?: string; data: object }) => void = () => undefined;
    whole.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const { press } = start({ waiting: true });
    const editor = document.querySelector<HTMLElement>('.editor');
    await press('[data-do="cancel"]');
    expect(editor?.inert).toBe(true);
    answer({ ok: false, error: 'It has gone live.', data: {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(editor?.inert).toBe(false);
    expect(document.querySelector('#waiting .versions__error')).toMatchObject({ textContent: 'It has gone live.', hidden: false });
  });

  it('says that publishing by hand took it away', () => {
    start({ waiting: true });
    document.dispatchEvent(new Event('sh-published'));
    expect(byId('waiting').textContent).toBe('You published this yourself, so nothing more goes live Tuesday, January 5 at 9:00 a.m.');
    expect([byId('livenote').hidden, byId('publish-later').hidden]).toEqual([false, false]);
    vi.advanceTimersByTime(2 * 60 * 60_000);
    expect(byId('waiting').textContent).toContain('You published this yourself');
  });

  it('notices when its time comes while the editor is open', () => {
    start({ waiting: true });
    vi.advanceTimersByTime(59 * 60_000);
    expect(document.querySelector('[data-do="cancel"]')).not.toBeNull();
    vi.advanceTimersByTime(60_000);
    expect(byId('waiting').textContent).toBe('It’s time for this to go live. Reload the page to see it.');
    document.dispatchEvent(new Event('sh-published')); // published by hand after all
    expect([byId('waiting').hidden, byId('livenote').hidden, byId('publish-later').hidden]).toEqual([true, false, false]);
  });

  it('leaves one that is late as it is, and speaks of its time as past', async () => {
    const { press } = start({ waiting: true, late: true });
    vi.advanceTimersByTime(60_000);
    expect(document.querySelector('[data-do="cancel"]')).not.toBeNull();
    await press('[data-look]');
    expect(lookAt).toHaveBeenCalledExactlyOnceWith(7, 'what was to go live Tuesday, January 5 at 9:00 a.m.');
    published({ cancelled: 'Tuesday, January 5 at 9:00 a.m.' });
    expect(byId('waiting').textContent).toBe('You published this yourself, so nothing waits to go live any more.');
  });

  it('says so when publishing by hand ended a plan that this editor had not shown', () => {
    const note = () => document.getElementById('waiting-ended')?.textContent;
    const words = 'Something was to go live Tuesday, January 5 at 9:00 a.m. It no longer does, because you published this. If it was a different text, it is under “Old versions”.';
    const cancelled = 'Tuesday, January 5 at 9:00 a.m.';
    start(); // opened before someone picked that time
    published();
    expect(note()).toBeUndefined();
    published({ cancelled });
    expect(note()).toBe(words);
    start({ waiting: true }); // its box says it
    published({ cancelled });
    expect(note()).toBeUndefined();
    published({ cancelled }); // another time was picked after that
    expect(note()).toBe(words);
  });

  it.each([[false, 'What is to go live'], [true, 'What was to go live']])('says that throwing the draft away leaves what waits (late: %s)', (late, words) => {
    start({ waiting: true, late });
    document.body.insertAdjacentHTML('beforeend', `<button id="versions-open"></button><dialog id="versions" data-noun="page"><button data-close></button>
      <div class="versions__confirm" hidden><p></p><button data-yes></button><button data-no></button></div><button data-discard></button></dialog>`);
    const run = new Function('window', readWeb('public/assets/versions.js')) as (w: object) => void; // eslint-disable-line @typescript-eslint/no-implied-eval -- runs the shipped script under test
    run({ shEl });
    document.querySelector<HTMLElement>('[data-discard]')?.click();
    expect(document.querySelector('.versions__confirm p')?.textContent).toContain(`${words} Tuesday, January 5 at 9:00 a.m. stays`);
  });
});
