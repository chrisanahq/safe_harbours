/* "Copy", "Change the address" and "Take offline" in the three admin editors
   (components/PageActions.astro). Uses /assets/editor-save.js to save what is on
   screen first (shWholePage), and /assets/admin-request.js for the server. */
(function () {
  const row = document.getElementById('page-actions');
  if (!row) return;
  const { kind, item } = row.dataset;
  const API = '/api/admin/page-actions';
  const byId = (id) => document.getElementById(id);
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
  function asks(dialog, body) {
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
        const r = await window.shWholePage(API, { ...body(), kind, item });
        // replace(): the browser's Back button must not lead to the old address.
        if (r.ok) window.location.replace(r.data.open);
        else say(error, r.error);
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
    offline.focus(); // it was held, and closing the window comes back to it
    byId('offline-dialog').showModal();
  });
})();
