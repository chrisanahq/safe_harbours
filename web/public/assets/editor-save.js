/* Saving, publishing and the preview frame, for both admin editors (composer.js
   and the article editor), so there is one copy of the rules:

   - Saves run one at a time. A change made while one is on its way is sent
     after it, so an older save can never land on top of a newer one.
   - Nothing typed is lost by leaving: a link in the editor waits for the save, and
     while anything is unsaved the browser asks before closing or reloading (a
     reload would open the older draft). Left anyway, the last change is still sent.
   - A sign-in that has run out is named as that, not as a connection problem.
   - The preview only shows the page being edited: its links and forms are off.

   Use: const editor = window.shEditor({
          noun,                       // 'page' or 'article', for the messages
          delay,                      // ms of quiet before a save
          base,                       // when the draft was last saved; sent with a save, which is refused if someone else has saved since
          save:    { url, body() },   // body() is read when the save is sent
          publish: { url, body() },
          onSaved(data),              // the server's answer to a save
          onPublished(),
          onPreviewLoad(doc, newer),  // newer: something changed since the save it shows
        });
        editor.changed({ reload });   // something changed; reload: redraw the preview
   Loaded before the editor's own script, as a plain browser script. */
(function () {
  const NO_ANSWER_MS = 30000; // a save nobody answers counts as failed, so the next one can go

  window.shEditor = function (opts) {
    const byId = (id) => document.getElementById(id);
    const saveEl = byId('save');
    const errbar = byId('errbar');
    const errmsg = byId('errmsg');
    const retryBtn = byId('retry');
    const preview = byId('preview');
    const publishBtn = byId('publish');
    const livenote = byId('livenote');

    // `rev` counts changes; `saved` is the count the last good save held.
    let rev = 0, saved = 0, previewRev = 0;
    let running = null, timer, reloadDue = false, failed = false, publishing = false, stopped = false;
    let retry = () => flush();
    let base = opts.base;
    const saveBody = () => JSON.stringify({ ...opts.save.body(), base });

    const setState = (s) => {
      saveEl.dataset.state = s;
      saveEl.textContent = s === 'saving' ? 'Saving…' : s === 'error' ? 'Not saved' : 'Saved';
    };
    const markPending = (p) => {
      publishBtn.disabled = !p || publishing;
      livenote.dataset.pending = String(p);
      livenote.textContent = p
        ? 'You have unpublished changes. Click “Publish changes” to put them on the live site.'
        : `This ${opts.noun} is up to date with the live site.`;
    };

    // The way back in after a sign-in runs out: a new tab, so nothing typed here is lost.
    const signIn = document.createElement('a');
    signIn.href = '/admin'; signIn.target = '_blank'; signIn.rel = 'noopener'; signIn.textContent = 'Sign in'; signIn.hidden = true;
    retryBtn.before(signIn);
    function show(msg, { again = false, signedOut = false } = {}) {
      errmsg.textContent = msg;
      retryBtn.hidden = !again;
      signIn.hidden = !signedOut;
      errbar.hidden = false;
    }
    const hide = () => { errbar.hidden = true; };
    function showFailure(r, doing) {
      if (r.signedOut) show('You’ve been signed out, so this isn’t saved yet. Open “Sign in”, then come back here and click “Try again”.', { again: true, signedOut: true });
      else if (r.offline) show(`Couldn’t ${doing} your changes — check your connection.`, { again: true });
      // A request the server refused would be refused again: no "Try again".
      else show(r.error || `Couldn’t ${doing} your changes.`, { again: r.status >= 500 });
    }

    // Post JSON and say what happened. Never throws.
    async function post(target, body) {
      try {
        // An expired Cloudflare sign-in answers with a redirect to its sign-in page,
        // on another domain. Followed, that fails like a lost connection; not
        // followed, it can be told apart.
        const res = await fetch(target.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, redirect: 'manual', signal: AbortSignal.timeout ? AbortSignal.timeout(NO_ANSWER_MS) : undefined });
        if (res.type === 'opaqueredirect' || res.status === 401) return { ok: false, signedOut: true };
        const data = await res.json();
        return { ok: data.ok === true, error: data.error, status: res.status, data };
      } catch { return { ok: false, offline: true }; }
    }

    const reloadPreview = () => { try { preview.contentWindow.location.reload(); } catch { preview.src = preview.getAttribute('src'); } };

    async function run() {
      setState('saving');
      while (waiting()) {
        const at = rev;
        const reload = reloadDue;
        reloadDue = false;
        retry = () => flush();
        const r = await post(opts.save, saveBody());
        if (!r.ok) {
          reloadDue = reloadDue || reload;
          failed = true;
          setState('error'); showFailure(r, 'save');
          return false;
        }
        saved = at;
        if (r.data.base) base = r.data.base;
        failed = false;
        hide();
        if (opts.onSaved) opts.onSaved(r.data);
        // Accepted, but something in it could not be used: say what.
        if (r.data.notes && r.data.notes.length) show(r.data.notes.join(' '));
        if (reload && !looking) { previewRev = at; reloadPreview(); }
      }
      setState('saved');
      return true;
    }
    /** Save now whatever is waiting. Resolves to whether everything is saved. */
    function flush() {
      clearTimeout(timer);
      if (!running) running = run().finally(() => { running = null; });
      return running;
    }
    function changed({ reload = false } = {}) {
      window.shLook(null); // typing goes into the draft, so show that
      rev++;
      if (reload) reloadDue = true;
      setState('saving');
      markPending(true);
      clearTimeout(timer);
      if (!stopped) timer = setTimeout(flush, opts.delay);
    }

    async function publish() {
      if (publishing) return;
      publishing = true;
      publishBtn.disabled = true; publishBtn.textContent = 'Publishing…';
      const done = (pending) => { publishing = false; publishBtn.textContent = 'Publish changes'; markPending(pending); };
      // Put what is on screen into the draft first. If that is refused or fails,
      // stop: publishing now would put the older draft live and report success.
      rev++;
      if (!(await flush())) { done(true); return; }
      const at = rev;
      const r = await post(opts.publish, JSON.stringify(opts.publish.body()));
      if (!r.ok) { done(true); retry = publish; showFailure(r, 'publish'); return; }
      done(rev !== at); // typed on while it was publishing
      const live = byId('open-live'); // its first publish: there is a live page to open now
      if (live) live.hidden = false;
      if (opts.onPublished) opts.onPublished();
    }
    publishBtn.addEventListener('click', publish);
    retryBtn.addEventListener('click', () => { hide(); void retry(); });

    // --- leaving -----------------------------------------------------------------
    const waiting = () => !stopped && saved !== rev;
    // A link in the editor's own chrome: finish the save, then go. If it can't be
    // saved, stay, with the reason on screen.
    document.addEventListener('click', (e) => {
      const a = e.target.closest && e.target.closest('a[href]');
      // Not a link in the text being edited: a click there only moves the cursor.
      if (!a || a.closest('.rt-editor') || !waiting() || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      // The draft in its own tab: open the tab now, while the click allows it, and
      // show the draft once it holds the last words. Other new tabs are unaffected.
      if (a.target) {
        const tab = a.id === 'open-draft' ? window.open('', '_blank') : null;
        if (!tab) return;
        e.preventDefault();
        tab.opener = null;
        void flush().then(() => { tab.location.href = a.href; });
        return;
      }
      e.preventDefault();
      void flush().then((ok) => { if (ok) window.location.assign(a.href); });
    });
    window.addEventListener('beforeunload', (e) => {
      if (waiting()) e.preventDefault();
    });
    window.addEventListener('pagehide', () => {
      if (!waiting() || failed) return;
      try { void fetch(opts.save.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: saveBody(), keepalive: true }).catch(() => {}); } catch { /* too big to send while closing: the browser asked before leaving */ }
    });
    // Before the page is deleted: a save that lands after that would bring it back.
    // Resolves once nothing is on its way, to a function that turns saving on again
    // (for a delete that failed).
    window.shStopSaving = async () => {
      clearTimeout(timer);
      stopped = true;
      if (running) await running;
      return () => { stopped = false; if (waiting()) void flush(); };
    };

    /** Save now whatever is waiting (the "Old versions" panel). */
    window.shSaveNow = () => (waiting() ? flush() : Promise.resolve(running ?? true));

    // --- the preview frame ----------------------------------------------------------
    // Show something else in it (an old version), or the draft again with null.
    const draftSrc = preview.getAttribute('src');
    let looking = false;
    window.shLook = (src) => {
      if (!src && !looking) return;
      looking = Boolean(src);
      preview.src = src || draftSrc;
      if (!src) document.dispatchEvent(new Event('sh-look-ended'));
    };
    preview.addEventListener('load', () => {
      let doc;
      try { doc = preview.contentDocument; } catch { return; }
      if (!doc || !doc.head) return;
      // Keep it clean: no cookie banner, no Astro dev toolbar.
      const s = doc.createElement('style');
      s.textContent = '#consent, astro-dev-toolbar { display: none !important; }';
      doc.head.appendChild(s);
      // Following a link would leave the page being edited, and the next change
      // would be drawn on whatever page that is. Links within the page still work.
      doc.addEventListener('click', (e) => {
        const a = e.target.closest && e.target.closest('a[href]');
        if (a && !a.getAttribute('href').startsWith('#')) e.preventDefault();
      }, true);
      doc.addEventListener('submit', (e) => { e.preventDefault(); e.stopImmediatePropagation(); }, true);
      if (opts.onPreviewLoad && !looking) opts.onPreviewLoad(doc, rev !== previewRev && rev !== 0);
    });

    return { changed, flush, show };
  };
})();
