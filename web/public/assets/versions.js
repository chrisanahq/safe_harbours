/* The "Old versions" panel in the three admin editors (components/OldVersions.astro).
   Uses /assets/editor-save.js to replace the draft (shWholePage) and for the preview
   frame (shLook), and /assets/admin-request.js for the server. */
(function () {
  const dialog = document.getElementById('versions');
  if (!dialog) return;
  const { kind, item, noun } = dialog.dataset;
  const list = dialog.querySelector('.versions__list');
  const error = dialog.querySelector('.versions__error');
  const confirmBox = dialog.querySelector('.versions__confirm');
  const discard = dialog.querySelector('[data-discard]');
  const status = dialog.querySelector('.versions__status');
  const API = '/api/admin/versions';

  const el = window.shEl;
  const when = (at) => new Date(at).toLocaleString('en-CA', { timeZone: 'America/Toronto', dateStyle: 'medium', timeStyle: 'short' });
  // What was live before copies were kept may have no date.
  const named = (v) => (v.at ? `the version from ${when(v.at)}` : 'the earliest version kept (date not known)');
  const fail = (msg) => { error.textContent = msg; error.hidden = false; };

  // While the draft is being replaced nothing here can be pressed or closed: saving
  // is off, and closing would not stop it.
  let busy = false;
  function setBusy(on) {
    busy = on;
    for (const b of dialog.querySelectorAll('button')) b.disabled = on;
    const yes = confirmBox.querySelector('[data-yes]');
    if (on) yes.textContent = 'One moment…';
  }
  dialog.addEventListener('cancel', (e) => { if (busy) e.preventDefault(); });

  function ask(question, yes, act) {
    confirmBox.querySelector('p').textContent = question;
    const btn = confirmBox.querySelector('[data-yes]');
    btn.textContent = yes;
    btn.onclick = () => void act();
    confirmBox.hidden = false;
    btn.focus();
  }

  // Replace the draft, then open the editor afresh on the new one.
  async function replaceDraft(body) {
    error.hidden = true;
    setBusy(true);
    const r = await window.shWholePage(API, body);
    if (r.ok) { window.location.reload(); return; }
    setBusy(false);
    confirmBox.hidden = true;
    fail(r.error);
  }
  const putBack = (v) => { if (!dialog.open) dialog.showModal(); ask(`Put ${named(v)} in your draft? What is in your draft now is kept in this list.`, 'Put it back', () => replaceDraft({ action: 'restore', id: v.id })); };

  // Look: a kept copy in the preview, with a bar over it that leads back. Also for one that waits to go live (page-actions.js).
  let bar;
  function endLook() { bar?.remove(); bar = undefined; }
  document.addEventListener('sh-look-ended', endLook);
  window.shLookAt = (id, name, ...buttons) => {
    endLook();
    const back = el('button', { type: 'button', className: 'btn btn--ghost', textContent: 'Back to my draft' });
    back.addEventListener('click', () => window.shLook(null));
    bar = el('div', { className: 'looking' }, `You’re looking at ${name}`, ...buttons, back);
    bar.setAttribute('role', 'status');
    document.querySelector('.preview__bar').after(bar);
    window.shLook(`/admin/versions/${id}`);
    bar.scrollIntoView({ block: 'nearest' });
    back.focus();
  };
  function look(v) {
    dialog.close();
    const put = el('button', { type: 'button', className: 'btn btn--primary', textContent: 'Put it back' });
    put.addEventListener('click', () => putBack(v));
    window.shLookAt(v.id, named(v), put);
  }

  function row(v, isLive) {
    const who = v.by ? ` by ${v.by}` : '';
    const what = v.reason === 'draft' ? `Unpublished draft, replaced${who}` : `Published${v.at ? who : ', date not known'}`;
    const lookBtn = el('button', { type: 'button', className: 'btn btn--ghost', textContent: 'Look', ariaLabel: `Look at ${named(v)}` });
    lookBtn.addEventListener('click', () => look(v));
    const putBtn = el('button', { type: 'button', className: 'btn btn--ghost', textContent: 'Put it back', ariaLabel: `Put back ${named(v)}` });
    putBtn.addEventListener('click', () => putBack(v));
    return el('li', {}, el('span', { className: 'versions__what' }, el('strong', { textContent: (v.at ? when(v.at) : 'Earliest version kept') + (isLive ? ' (live now)' : '') }), el('span', { className: 'muted', textContent: what })), el('span', { className: 'versions__do' }, lookBtn, putBtn));
  }

  document.getElementById('versions-open').addEventListener('click', async () => {
    error.hidden = true;
    confirmBox.hidden = true;
    discard.hidden = true;
    list.replaceChildren();
    status.textContent = 'Loading…';
    dialog.showModal();
    const r = await window.shRequest(`${API}?${new URLSearchParams({ kind, item })}`);
    list.replaceChildren();
    if (!r.ok) { status.textContent = ''; fail(r.error); return; }
    const { versions } = r.data;
    status.textContent = versions.length === 1 ? '1 old version' : `${versions.length} old versions`;
    // The newest published copy is what visitors see, unless the page is not live at
    // all (one brought back from the trash) and was not published since it was opened.
    const isLive = dialog.dataset.live === 'true' || document.getElementById('open-live')?.hidden === false;
    const live = isLive && versions.find((v) => v.reason === 'published');
    list.append(...versions.map((v) => row(v, v === live)));
    if (!versions.length) list.append(el('li', { className: 'muted', textContent: `Nothing kept yet. The first copy is made the next time you publish this ${noun}.` }));
    // Only with something unpublished, and something live to go back to.
    discard.hidden = document.getElementById('livenote').dataset.pending !== 'true' || !isLive;
  });
  // What waits to go live is not part of the draft, and stays.
  const andWaiting = () => { const w = document.querySelector('#waiting[data-due]'); return w ? ` What ${w.dataset.late !== undefined ? 'was' : 'is'} to go live ${w.dataset.when} stays: “Don’t publish it” stops that too.` : ''; };
  discard.addEventListener('click', () => ask(`Throw away everything in your draft, and go back to what is live? A copy of your draft is kept in this list.${andWaiting()}`, 'Throw it away', () => replaceDraft({ action: 'discard', kind, item })));
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  confirmBox.querySelector('[data-no]').addEventListener('click', () => { confirmBox.hidden = true; });
})();
