/* The "Old versions" panel in the three admin editors (components/OldVersions.astro).
   Uses /assets/editor-save.js for saving first (shSaveNow), for holding saves while
   the draft is replaced (shStopSaving), and for the preview frame (shLook). */
(function () {
  const dialog = document.getElementById('versions');
  if (!dialog) return;
  const { kind, item, noun } = dialog.dataset;
  const list = dialog.querySelector('.versions__list');
  const error = dialog.querySelector('.versions__error');
  const confirmBox = dialog.querySelector('.versions__confirm');
  const discard = dialog.querySelector('[data-discard]');
  const API = '/api/admin/versions';
  const SIGNED_OUT = 'You’ve been signed out. Sign in again in another tab, then try again.';

  const el = (tag, props, ...children) => { const n = Object.assign(document.createElement(tag), props); n.append(...children); return n; };
  const when = (at) => new Date(at).toLocaleString('en-CA', { timeZone: 'America/Toronto', dateStyle: 'medium', timeStyle: 'short' });
  const fail = (msg) => { error.textContent = msg; error.hidden = false; };

  async function call(url, init) {
    try {
      const res = await fetch(url, { redirect: 'manual', ...init });
      if (res.type === 'opaqueredirect' || res.status === 401) return { ok: false, error: SIGNED_OUT };
      return await res.json();
    } catch { return { ok: false, error: 'Couldn’t reach the server. Check your connection and try again.' }; }
  }

  function ask(question, yes, act) {
    confirmBox.querySelector('p').textContent = question;
    const btn = confirmBox.querySelector('[data-yes]');
    btn.textContent = yes;
    btn.disabled = false;
    btn.onclick = () => { btn.disabled = true; void act(); };
    confirmBox.hidden = false;
    btn.focus();
  }

  // Replace the draft: save what is on screen first, so it is among the kept
  // copies; hold further saves; then open the editor afresh on the new draft.
  async function replaceDraft(body) {
    error.hidden = true;
    if (!(await window.shSaveNow())) { confirmBox.hidden = true; fail('Your latest changes couldn’t be saved first, so nothing was replaced.'); return; }
    const resume = await window.shStopSaving();
    const r = await call(API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (r.ok) { window.location.reload(); return; }
    resume();
    confirmBox.hidden = true;
    fail(r.error || 'That didn’t work, and nothing was changed.');
  }
  const putBack = (v) => { if (!dialog.open) dialog.showModal(); ask(`Put the version from ${when(v.at)} in your draft? What is in your draft now is kept in this list.`, 'Put it back', () => replaceDraft({ action: 'restore', id: v.id })); };

  // Look: the version in the preview, with a bar over it that leads back.
  let bar;
  function endLook() { bar?.remove(); bar = undefined; }
  document.addEventListener('sh-look-ended', endLook);
  function look(v) {
    dialog.close();
    endLook();
    const back = el('button', { type: 'button', className: 'btn btn--ghost', textContent: 'Back to my draft' });
    back.addEventListener('click', () => window.shLook(null));
    const put = el('button', { type: 'button', className: 'btn btn--primary', textContent: 'Put it back' });
    put.addEventListener('click', () => putBack(v));
    bar = el('div', { className: 'looking' }, `You’re looking at the version from ${when(v.at)}`, put, back);
    bar.setAttribute('role', 'status');
    document.querySelector('.preview__bar').after(bar);
    window.shLook(`/admin/versions/${v.id}`);
    bar.scrollIntoView({ block: 'nearest' });
  }

  function row(v, isLive) {
    const who = v.by ? ` by ${v.by}` : '';
    const what = v.reason === 'draft' ? `Unpublished draft, replaced${who}` : `Published${who}`;
    const lookBtn = el('button', { type: 'button', className: 'btn btn--ghost', textContent: 'Look' });
    lookBtn.addEventListener('click', () => look(v));
    const putBtn = el('button', { type: 'button', className: 'btn btn--ghost', textContent: 'Put it back' });
    putBtn.addEventListener('click', () => putBack(v));
    return el('li', {}, el('span', { className: 'versions__what' }, el('strong', { textContent: when(v.at) + (isLive ? ' (live now)' : '') }), el('span', { className: 'muted', textContent: what })), el('span', { className: 'versions__do' }, lookBtn, putBtn));
  }

  document.getElementById('versions-open').addEventListener('click', async () => {
    error.hidden = true;
    confirmBox.hidden = true;
    discard.hidden = true;
    list.replaceChildren(el('li', { textContent: 'Loading…' }));
    dialog.showModal();
    const r = await call(`${API}?${new URLSearchParams({ kind, item })}`);
    list.replaceChildren();
    if (!r.ok) { fail(r.error || 'Couldn’t load the old versions.'); return; }
    // The newest published copy is what visitors see, unless the page is not live at
    // all (one brought back from the trash). Fixed pages always are.
    const isLive = document.getElementById('open-live')?.hidden !== true;
    const live = isLive && r.versions.find((v) => v.reason === 'published');
    list.append(...r.versions.map((v) => row(v, v === live)));
    if (!r.versions.length) list.append(el('li', { className: 'muted', textContent: `Nothing kept yet. The first copy is made the next time you publish this ${noun}.` }));
    // Only with something unpublished, and something live to go back to.
    discard.hidden = document.getElementById('livenote').dataset.pending !== 'true' || !isLive;
  });
  discard.addEventListener('click', () => ask('Throw away everything you haven’t published, and go back to what is live? A copy of your draft is kept in this list.', 'Throw it away', () => replaceDraft({ action: 'discard', kind, item })));
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  confirmBox.querySelector('[data-no]').addEventListener('click', () => { confirmBox.hidden = true; });
})();
