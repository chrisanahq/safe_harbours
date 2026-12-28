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
          base,                       // what this editor is looking at (lib/history.ts currentStamp); a save is refused if someone else has changed it since
          save:    { url, body() },   // body() is read when the save is sent
          publish: { url, body() },
          onSaved(data),              // the server's answer to a save
          onPublished(),
          onPreviewLoad(doc, newer),  // newer: something changed since the save it shows
        });
        editor.changed({ reload });   // something changed; reload: redraw the preview
   Loaded before the editor's own script, as a plain browser script. Talks to the
   server through /assets/admin-request.js. */
(function () {
  window.shEditor = function (opts) {
    const byId = (id) => document.getElementById(id);
    const saveEl = byId('save');
    const errbar = byId('errbar');
    const errmsg = byId('errmsg');
    const retryBtn = byId('retry');
    const preview = byId('preview');
    const draftSrc = preview.getAttribute('src');
    const publishBtn = byId('publish');
    const laterBtn = byId('publish-later'); // its own work is in page-actions.js
    const holdPublish = (held) => { publishBtn.disabled = held; if (laterBtn) laterBtn.disabled = held; };
    const livenote = byId('livenote');

    // `rev` counts changes; `saved` is the count the last good save held.
    let rev = 0, saved = 0, previewRev = 0;
    let running = null, timer, reloadDue = false, redrawing = false, awaited = false, failed = false, publishing = false, stopped = false;
    let retry = () => flush();
    let base = opts.base;
    // Each save carries a mark of its own, and the marks of those before it since the
    // last one known to be saved, so the server can tell this editor's own saves from
    // someone else's: a failed one may have been stored all the same.
    let unanswered = [];
    const saveBody = () => {
      const saveId = crypto.randomUUID();
      const body = { ...opts.save.body(), base, saveId, mine: unanswered };
      unanswered = [...unanswered, saveId];
      return body;
    };
    let refused = false; // someone else changed the page: nothing more is saved from here

    const setState = (s) => {
      saveEl.dataset.state = s;
      saveEl.textContent = s === 'saving' ? 'Saving…' : s === 'error' ? 'Not saved' : 'Saved';
    };
    const markPending = (p) => {
      holdPublish(!p || publishing);
      livenote.dataset.pending = String(p);
      if (p && byId('open-live')?.hidden) return; // not live at all: it says so already
      livenote.textContent = p
        ? 'You have unpublished changes. Click “Publish changes” to put them on the live site.'
        : `This ${opts.noun} is up to date with the live site.`;
    };

    // The way back in after a sign-in runs out: a new tab, so nothing typed here is lost.
    const signIn = document.createElement('a');
    signIn.href = '/admin'; signIn.target = '_blank'; signIn.rel = 'noopener'; signIn.textContent = 'Sign in'; signIn.hidden = true;
    // The way on after someone else changed the page.
    const reloadBtn = document.createElement('button');
    reloadBtn.type = 'button'; reloadBtn.textContent = 'Reload and see the latest'; reloadBtn.hidden = true;
    reloadBtn.addEventListener('click', () => window.location.reload());
    retryBtn.before(signIn, reloadBtn);
    function show(msg, { again = false, signedOut = false, reload = false } = {}) {
      errmsg.textContent = msg;
      retryBtn.hidden = !again;
      signIn.hidden = !signedOut;
      reloadBtn.hidden = !reload;
      errbar.hidden = false;
    }
    const hide = () => { errbar.hidden = true; };
    function showFailure(r, doing) {
      if (r.signedOut) show('You’ve been signed out, so this isn’t saved yet. Open “Sign in”, then come back here and click “Try again”.', { again: true, signedOut: true });
      else if (r.offline) show(`Couldn’t ${doing} your changes — check your connection.`, { again: true });
      else if (r.status === 409) show(r.error, { reload: true });
      // A request the server refused would be refused again: no "Try again".
      else show(r.error || `Couldn’t ${doing} your changes.`, { again: r.status >= 500 });
    }

    const reloadPreview = () => {
      awaited = true;
      let before = null;
      // Still showing an old version, or on its way back from one: go to the draft instead.
      try {
        before = preview.contentDocument;
        const at = preview.contentWindow.location;
        if (/^\/admin\/versions\//.test(at.pathname)) at.replace(draftSrc); else at.reload();
      } catch { preview.src = draftSrc; }
      whenThere(before);
    };

    async function run() {
      setState('saving');
      while (waiting()) {
        const at = rev;
        const reload = reloadDue;
        reloadDue = false;
        redrawing = reload;
        retry = () => flush();
        const r = await window.shRequest(opts.save.url, { json: saveBody() });
        if (r.ok) unanswered = [];
        if (!r.ok) {
          reloadDue = reloadDue || reload;
          failed = true;
          // Nothing from here can be saved any more: say so once, and let links and the
          // reload go without asking.
          if (r.status === 409) { refused = true; stopped = true; clearTimeout(timer); }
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
      if (refused) return Promise.resolve(false);
      if (!running) running = run().finally(() => { running = null; redrawing = false; });
      return running;
    }
    function changed({ reload = false } = {}) {
      window.shLook(null); // typing goes into the draft, so show that
      if (refused) { rev++; setState('error'); return; }
      rev++;
      if (reload) reloadDue = true;
      setState('saving');
      markPending(true);
      clearTimeout(timer);
      if (!stopped) timer = setTimeout(flush, opts.delay);
    }

    async function publish() {
      if (publishing || refused) return;
      window.shLook(null); // it is the draft that goes live, so show that
      publishing = true;
      holdPublish(true); publishBtn.textContent = 'Publishing…';
      const done = (pending) => { publishing = false; publishBtn.textContent = 'Publish changes'; markPending(pending); };
      // Put what is on screen into the draft first. If that is refused or fails,
      // stop: publishing now would put the older draft live and report success.
      rev++;
      if (!(await flush())) { done(true); return; }
      const at = rev;
      const r = await window.shRequest(opts.publish.url, { json: opts.publish.body() });
      if (!r.ok) { done(true); retry = publish; showFailure(r, 'publish'); return; }
      // Its first publish: there is a live page to open now, and to take offline.
      const live = byId('open-live');
      const offline = byId('take-offline');
      if (live) live.hidden = false;
      if (live && offline) offline.hidden = false;
      done(rev !== at); // typed on while it was publishing
      document.dispatchEvent(new CustomEvent('sh-published', { detail: r.data }));
      if (opts.onPublished) opts.onPublished();
    }
    publishBtn.addEventListener('click', publish);
    retryBtn.addEventListener('click', () => { hide(); void retry(); });

    // --- leaving -----------------------------------------------------------------
    const extraSavers = [];
    window.shRegisterSaver = (saver) => { extraSavers.push(saver); };
    const waiting = () => !stopped && saved !== rev;
    const anyWaiting = () => waiting() || extraSavers.some((s) => s.waiting());
    const flushAll = async () => {
      const main = waiting() ? flush() : Promise.resolve(running ?? true);
      const [mainOk, ...extraOk] = await Promise.all([main, ...extraSavers.map((s) => s.flush())]);
      return mainOk && extraOk.every(Boolean);
    };
    // A link in the editor's own chrome: finish the save, then go. If it can't be
    // saved, stay, with the reason on screen.
    document.addEventListener('click', (e) => {
      const a = e.target.closest && e.target.closest('a[href]');
      // Not a link in the text being edited: a click there only moves the cursor.
      if (!a || a.closest('.rt-editor') || !anyWaiting() || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      // The draft in its own tab: open the tab now, while the click allows it, and
      // show the draft once it holds the last words. Other new tabs are unaffected.
      if (a.target) {
        const tab = a.id === 'open-draft' ? window.open('', '_blank') : null;
        if (!tab) return;
        e.preventDefault();
        tab.opener = null;
        void flushAll().then(() => { tab.location.href = a.href; });
        return;
      }
      e.preventDefault();
      void flushAll().then((ok) => { if (ok) window.location.assign(a.href); });
    });
    window.addEventListener('beforeunload', (e) => {
      if (anyWaiting()) e.preventDefault();
    });
    window.addEventListener('pagehide', () => {
      if (!waiting() || failed) return;
      try { void fetch(opts.save.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(saveBody()), keepalive: true }).catch(() => {}); } catch { /* too big to send while closing: the browser asked before leaving */ }
    });
    // Before the page is deleted: a save that lands after that would bring it back.
    // Resolves once nothing is on its way, to a function that turns saving on again
    // (for a delete that failed).
    window.shStopSaving = async () => {
      clearTimeout(timer);
      stopped = true;
      if (running) await running;
      const resumeExtras = await Promise.all(extraSavers.map((s) => s.stop()));
      return () => {
        stopped = refused;
        if (waiting()) void flush();
        for (const r of resumeExtras) r();
      };
    };

    /** Save now whatever is waiting (including registered side panels such as SEO). */
    const saveNow = async () => {
      const main = refused || waiting() ? flush() : Promise.resolve(running ?? true);
      const [mainOk, ...extraOk] = await Promise.all([main, ...extraSavers.map((s) => s.flush())]);
      return mainOk && extraOk.every(Boolean);
    };
    /** What this editor is looking at, to send with a request that replaces the draft. */
    const seen = () => ({ base, mine: unanswered });
    /**
     * Ask for something done with the whole page ("Old versions", "Take offline"…): what
     * is on screen is saved first, so it is part of it, and nothing more is saved from
     * here unless it failed. `stays`: this page is left as it is, so saving goes on.
     * Resolves to the server's answer (admin-request.js).
     */
    window.shWholePage = async (url, body, { stays = false } = {}) => {
      if (!(await saveNow())) return { ok: false, error: 'Your latest changes couldn’t be saved first, so nothing was changed. The reason is at the top of the page.' };
      const resume = await window.shStopSaving();
      const r = await window.shRequest(url, { json: { ...body, ...seen() } });
      if (!r.ok || stays) resume();
      return r.offline ? { ...r, error: `No answer came back, so it may or may not have been done. ${stays ? 'Look on the list' : 'Reload the page'} to see.` } : r;
    };

    // --- the preview frame ----------------------------------------------------------
    // Show something else in it (an old version), or the draft again with null.
    let looking = false;
    window.shLook = (src) => {
      if (!src && !looking) return;
      looking = Boolean(src);
      // replace(): the browser's Back button leaves the editor, not the old version.
      let before = null;
      try { before = preview.contentDocument; preview.contentWindow.location.replace(src || draftSrc); } catch { preview.src = src || draftSrc; }
      whenThere(before);
      if (!src) document.dispatchEvent(new Event('sh-look-ended'));
    };
    let ready; // the page made ready last
    function makeReady() {
      let doc;
      try { doc = preview.contentDocument; } catch { return; }
      if (!doc || !doc.head || doc === ready) return;
      ready = doc;
      awaited = false;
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
      if (opts.onPreviewLoad && !looking) opts.onPreviewLoad(doc, rev !== previewRev && rev !== 0, reloadDue || redrawing);
    }
    // As soon as the page's text is there, not only once its pictures are: until then
    // what is typed on it would be lost. `before`: the page that is being replaced.
    let watch;
    function whenThere(before) {
      let tries = 0;
      clearInterval(watch);
      watch = setInterval(() => {
        let doc = null;
        try { doc = preview.contentDocument; } catch { /* not a page of ours (yet) */ }
        if (doc && doc !== before && doc.readyState !== 'loading' && doc.URL !== 'about:blank') makeReady();
        if ((doc && doc === ready && doc !== before) || ++tries > 200) clearInterval(watch);
      }, 50);
    }
    preview.addEventListener('load', () => { awaited = false; makeReady(); });
    whenThere(null);
    /** Is the page about to be redrawn from a save that is on its way or done? */
    const redrawDue = () => reloadDue || redrawing || awaited;

    /** Draw the draft again. Not over an old version someone went to look at: leaving that draws it. */
    const redraw = () => { if (!looking) reloadPreview(); };
    return { changed, flush, show, redrawDue, redraw };
  };
})();
