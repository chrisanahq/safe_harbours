/* One way for every admin screen to ask the server for something (loaded by
   AdminLayout). It never throws and never waits for ever:

     const r = await window.shRequest(url, { json, method, body, timeout });

   r.ok is true when the server said so; r.data is its answer. Otherwise r.error
   says what to tell the editor, and one of these may be set: r.signedOut,
   r.offline (no answer: it may or may not have been done), r.status. */
(function () {
  /** Make an element: its properties, then what goes in it. */
  window.shEl = (tag, props, ...children) => { const n = Object.assign(document.createElement(tag), props); n.append(...children); return n; };

  /** Text, safe to put in HTML. */
  window.shEsc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  /** Read JSON; `fallback` when it can't be read or holds nothing. */
  window.shParsed = (json, fallback) => { try { return JSON.parse(json || '') ?? fallback; } catch { return fallback; } };

  /** A formatted text box, as HTML: src/lib/rich-text-client.ts brings it to life. `attrs`: for the input that holds its value. */
  window.shRichBox = ({ label, value = '', attrs = '', lists = false }) => `<div class="rt" data-rt-label="${window.shEsc(label)}"><div class="rt-toolbar" role="toolbar" aria-label="Text formatting"><button type="button" data-rt="bold" aria-label="Bold" aria-pressed="false"><b>B</b></button><button type="button" data-rt="italic" aria-label="Italic" aria-pressed="false"><i>I</i></button><button type="button" data-rt="link" aria-label="Link">Link</button>${lists ? '<button type="button" data-rt="ul" aria-label="Bullet list">•</button>' : ''}<button type="button" data-rt="undo" title="Undo" aria-label="Undo" disabled>↶</button><button type="button" data-rt="redo" title="Redo" aria-label="Redo" disabled>↷</button></div><div class="rt-editor"></div><input type="hidden" class="rt-value" ${attrs} value="${window.shEsc(value)}"></div>`;

  const NO_ANSWER_MS = 30000;
  window.shRequest = async function (url, { json, method, body, timeout = NO_ANSWER_MS } = {}) {
    try {
      const res = await fetch(url, {
        method: method || (json === undefined && body === undefined ? 'GET' : 'POST'),
        ...(json === undefined ? { body } : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }),
        // An expired Cloudflare sign-in answers with a redirect to its sign-in page,
        // on another domain. Followed, that fails like a lost connection; not
        // followed, it can be told apart.
        redirect: 'manual',
        signal: AbortSignal.timeout ? AbortSignal.timeout(timeout) : undefined,
      });
      if (res.type === 'opaqueredirect' || res.status === 401) {
        return { ok: false, signedOut: true, error: 'You’ve been signed out. Sign in again in another tab, then try again.' };
      }
      const data = await res.json();
      return { ok: data.ok === true, status: res.status, error: data.error || 'That didn’t work. Please try again.', data };
    } catch {
      return { ok: false, offline: true, error: 'Couldn’t reach the server. Check your connection and try again.' };
    }
  };
})();
