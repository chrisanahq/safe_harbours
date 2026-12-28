/* "Copy", "Change the address", "Take offline" (components/PageActions.astro) and
   "Publish later" (components/EditorHead.astro) in the three admin editors. Uses
   /assets/editor-save.js to save what is on screen first (shWholePage),
   /assets/admin-request.js for the server and /assets/versions.js to look at a copy. */
(function () {
  const row = document.getElementById('page-actions');
  if (!row) return;
  const { kind, item } = row.dataset;
  const API = '/api/admin/page-actions';
  const byId = (id) => document.getElementById(id);
  const waiting = byId('waiting');
  const rowError = byId('page-actions-error');
  const say = (at, msg) => { at.textContent = msg; at.hidden = !msg; };

  /** Hold a button, with other words on it, while something is on its way. It stays held when that opens another page. */
  async function during(btn, words, work) {
    const was = btn.textContent;
    btn.disabled = true;
    btn.textContent = words;
    const url = await work();
    if (url) return true;
    btn.disabled = false;
    btn.textContent = was;
    return false;
  }
  // The browser's Back button may bring this page back as it was left.
  window.addEventListener('pageshow', (e) => { if (e.persisted) window.location.reload(); });

  const copy = byId('page-copy');
  copy?.addEventListener('click', () => during(copy, 'Copying…', async () => {
    say(rowError, '');
    const r = await window.shWholePage(API, { action: 'copy', kind, item }, { stays: true });
    if (r.ok) window.location.assign(r.data.open);
    else say(rowError, r.error);
    return r.ok;
  }));

  /** A window that asks first. Its button does it; then the editor opens afresh. */
  function asks(dialog, body, url = API) {
    if (!dialog) return;
    const form = dialog.querySelector('form');
    const error = dialog.querySelector('.versions__error');
    const yes = form.querySelector('[type="submit"]');
    const close = form.querySelector('[data-close]');
    close.addEventListener('click', () => dialog.close());
    // While it is being done, closing would not stop it.
    dialog.addEventListener('cancel', (e) => { if (yes.disabled) e.preventDefault(); });
    dialog.addEventListener('close', () => say(error, ''));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      close.disabled = true;
      void during(yes, 'One moment…', async () => {
        say(error, '');
        const r = await window.shWholePage(url, { ...body(), kind, item });
        if (!r.ok) say(error, r.error);
        // replace(): the browser's Back button must not lead to the old address.
        else if (r.data.open) window.location.replace(r.data.open);
        else window.location.reload();
        return r.ok;
      }).then((leaving) => { close.disabled = leaving; });
    });
  }

  const moveTo = byId('move-to');
  asks(byId('move-dialog'), () => ({ action: 'move', to: moveTo.value }));
  byId('page-move')?.addEventListener('click', () => {
    say(rowError, '');
    moveTo.value = item;
    byId('move-dialog').showModal();
    moveTo.select();
  });

  asks(byId('offline-dialog'), () => ({ action: 'offline' }));
  const offline = byId('take-offline');
  offline?.addEventListener('click', async () => {
    say(rowError, '');
    let r;
    await during(offline, 'One moment…', async () => { r = await window.shRequest(`${API}?${new URLSearchParams({ kind, item })}`); });
    if (!r.ok) { say(rowError, r.error); return; }
    const { links, inMenu } = r.data;
    byId('offline-links').hidden = !links.length;
    byId('offline-links').querySelector('ul').replaceChildren(...links.map((title) => window.shEl('li', { textContent: title })));
    byId('offline-menu').hidden = !inMenu;
    byId('offline-waiting').hidden = !waiting?.dataset.due;
    offline.focus(); // it was held, and closing the window comes back to it
    byId('offline-dialog').showModal();
  });

  // --- "Publish later" -----------------------------------------------------------
  const LATER = '/api/admin/later';
  const id = Number(waiting?.dataset.id);
  const laterBtn = byId('publish-later');
  const laterDialog = byId('later-dialog');
  let action;
  asks(laterDialog, () => ({ action, id, day: byId('later-day').value, time: byId('later-time').value }), LATER);
  function pickTime(what, title, yes) {
    action = what;
    byId('later-title').textContent = title;
    laterDialog.querySelector('[type="submit"]').textContent = yes;
    byId('later-new').hidden = what !== 'set';
    laterDialog.showModal();
  }
  laterBtn?.addEventListener('click', () => pickTime('set', 'Publish later', 'Publish at this time'));

  // The box that says what waits to go live, while there is something.
  if (!waiting) return;
  waiting.querySelector('[data-time]').addEventListener('click', () => pickTime('time', 'Change the time', 'Change the time'));
  waiting.querySelector('[data-look]').addEventListener('click', () => window.shLookAt(id, `what goes live ${waiting.dataset.when}`));
  for (const btn of waiting.querySelectorAll('[data-do]')) {
    btn.addEventListener('click', () => during(btn, 'One moment…', async () => {
      const error = waiting.querySelector('.versions__error');
      say(error, '');
      // Nothing is saved until the page is there again, so nothing can be typed either.
      const editor = waiting.closest('.editor');
      editor.inert = true;
      const r = await window.shWholePage(LATER, { action: btn.dataset.do, kind, item, id });
      if (r.ok) window.location.reload();
      else { editor.inert = false; say(error, r.error); }
      return r.ok;
    }));
  }
  /** It no longer waits: say why instead. */
  function ended(words) {
    delete waiting.dataset.due;
    waiting.setAttribute('role', 'status');
    waiting.replaceChildren(window.shEl('p', { textContent: words }));
  }
  document.addEventListener('sh-published', () => {
    if (waiting.dataset.due) ended(`You published this yourself, so nothing more goes live ${waiting.dataset.when}`);
    else waiting.hidden = true;
    byId('livenote').hidden = false;
    laterBtn.hidden = false;
  });
  // Its time comes while this is open. (Longer than a browser can wait: not worth waiting for.)
  const left = Date.parse(waiting.dataset.due) - Date.now();
  if (left > 0 && left < 2 ** 31) setTimeout(() => { if (waiting.dataset.due) ended('It’s time for this to go live. Reload the page to see it.'); }, left);
})();
