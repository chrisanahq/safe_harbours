/* Typing on the page itself, in the preview of the page and article editors.

     window.shEditOnPage(doc, fields, { onPlace, onElsewhere });

   doc          the preview, freshly loaded
   fields       Map: an element on the page → its box in the form. Plain text is typed
                right there and goes through its box, so saving and cleaning are the
                box's own. Formatted text has its toolbar in the form: a click opens
                its box, with the cursor at the word that was clicked.
   onPlace      (box) someone started typing in that box's text on the page
   onElsewhere  (element) a click on anything that is not one of the fields */
(function () {
  const CSS = `
    [data-sh-types] { cursor: text !important; user-select: text !important; -webkit-user-select: text !important; }
    [data-sh-opens] { cursor: pointer; }
    [data-sh-types]:hover, [data-sh-opens]:hover { outline: 2px dashed #2f6fed !important; outline-offset: 4px; box-shadow: 0 0 0 4px rgb(255 255 255 / 60%) !important; }
    [data-sh-types]:focus { outline: 2px solid #2f6fed !important; outline-offset: 4px; box-shadow: 0 0 0 4px rgb(255 255 255 / 60%) !important; white-space: pre-wrap; }
    [data-sh-types]:empty:focus::before { content: attr(aria-label); opacity: 0.6; }`;

  // Where someone is typing on the page: { box, from, to }. When the preview is
  // redrawn under them, they are put back there.
  let place = null;

  const isFormatted = (box) => box.classList.contains('rt-value');
  const nameOf = (box) => ((box.labels && box.labels[0]) || box.previousElementSibling || box).textContent.trim();
  const oneLine = (s) => s.replace(/\s*[\r\n]+\s*/g, ' ');

  /** How far into `el`'s text a spot in it is. */
  function offsetIn(el, node, at) {
    const r = el.ownerDocument.createRange();
    r.selectNodeContents(el);
    r.setEnd(node, at);
    return r.toString().length;
  }
  /** The spot that far into `el`'s text: [node, offset]. */
  function spotAt(el, offset) {
    const texts = el.ownerDocument.createTreeWalker(el, 4 /* text */);
    let left = offset, last = null;
    while (texts.nextNode()) {
      last = texts.currentNode;
      if (left <= last.length) return [last, left];
      left -= last.length;
    }
    return last ? [last, last.length] : [el, 0];
  }
  function select(el, from, to) {
    el.ownerDocument.getSelection().setBaseAndExtent(...spotAt(el, from), ...spotAt(el, to));
  }

  /** Open a box in the form, at the words clicked on the page when it holds formatted text. */
  function open(box, el) {
    if (!isFormatted(box)) { box.focus({ preventScroll: true }); box.scrollIntoView({ block: 'center' }); return; }
    const whole = box.closest('.rt');
    const surface = whole.querySelector('.rt-editor');
    // The paragraph clicked, and the same one in the box.
    const { anchorNode: node, anchorOffset: at } = el.ownerDocument.getSelection();
    const on = node && el.contains(node) ? [...el.children].find((c) => c.contains(node)) : null;
    const same = on && surface.children[[...el.children].indexOf(on)];
    surface.focus({ preventScroll: true });
    if (same) {
      const spot = same.textContent === on.textContent ? offsetIn(on, node, at) : same.textContent.length;
      select(same, spot, spot);
    }
    // The box with its toolbar; in one too tall for that, the paragraph. At once, so
    // that typing straight away doesn't cut a slow scroll short.
    (same && whole.offsetHeight > window.innerHeight * 0.7 ? same : whole).scrollIntoView({ block: 'center' });
  }

  window.shEditOnPage = function (doc, fields, { onPlace = () => {}, onElsewhere = () => {} } = {}) {
    const style = doc.createElement('style');
    style.textContent = CSS;
    doc.head.appendChild(style);
    for (const [el, box] of fields) {
      // A <summary> takes the space bar for itself, so its text is edited in the form.
      if (isFormatted(box) || el.localName === 'summary') { el.dataset.shOpens = ''; continue; }
      el.setAttribute('contenteditable', 'plaintext-only');
      if (el.isContentEditable === false) { el.removeAttribute('contenteditable'); el.dataset.shOpens = ''; continue; } // an older browser
      el.dataset.shTypes = '';
      el.setAttribute('role', 'textbox');
      el.setAttribute('aria-label', nameOf(box));
      el.setAttribute('draggable', 'false'); // a link would be dragged instead of its words selected
    }
    const typed = (e) => (e.target.closest ? e.target.closest('[data-sh-types]') : null);
    const on = (name, fn) => doc.addEventListener(name, fn, true);

    on('focusin', (e) => {
      const el = typed(e);
      if (!el) return;
      const box = fields.get(el);
      if (el.textContent !== box.value) el.textContent = box.value;
      if (!place || place.box !== box) place = { box, from: 0, to: 0 };
      onPlace(box);
    });
    on('focusout', () => { if (doc.defaultView) place = null; }); // not when the page is only being redrawn
    on('selectionchange', () => {
      const s = doc.getSelection();
      const el = place && s.anchorNode && [...fields.keys()].find((k) => fields.get(k) === place.box);
      if (el && el.contains(s.anchorNode) && el.contains(s.focusNode)) Object.assign(place, { from: offsetIn(el, s.anchorNode, s.anchorOffset), to: offsetIn(el, s.focusNode, s.focusOffset) });
    });
    on('input', (e) => {
      const el = typed(e);
      if (!el) return;
      const box = fields.get(el);
      if (el.textContent === '') el.replaceChildren(); // the browser leaves a line break behind
      box.value = el.textContent;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // The site's own keys (an FAQ question opens on the space bar) are off while typing.
    on('keydown', (e) => {
      const el = typed(e);
      if (!el) return;
      e.stopPropagation();
      if ((e.key === 'Enter' && !e.isComposing) || e.key === 'Escape') { e.preventDefault(); el.blur(); }
    });
    // Always one line of plain text, whichever way it gets there.
    on('beforeinput', (e) => {
      if (typed(e) && /^(insertParagraph|insertLineBreak|insertFromDrop|format)/.test(e.inputType)) e.preventDefault();
    });
    on('paste', (e) => {
      if (!typed(e)) return;
      e.preventDefault();
      doc.execCommand('insertText', false, oneLine(e.clipboardData.getData('text/plain')));
    });
    for (const name of ['dragover', 'drop']) on(name, (e) => e.preventDefault()); // a dropped file would replace the page

    on('click', (e) => {
      const el = typed(e);
      if (el) {
        e.preventDefault();
        // A click in a question that is open moves the cursor; it doesn't close it.
        if (el.getAttribute('aria-expanded') === 'true') e.stopPropagation();
        return;
      }
      if (!doc.getSelection().isCollapsed) return; // selecting words, to copy them
      const opens = e.target.closest && e.target.closest('[data-sh-opens]');
      if (!opens) { onElsewhere(e.target); return; }
      if (opens.localName !== 'summary') e.preventDefault();
      open(fields.get(opens), opens);
    });

    if (!place) return;
    const [back] = [...fields].find(([, box]) => box === place.box) || [];
    if (!back || back.dataset.shTypes === undefined) { place = null; return; }
    const { from, to } = place;
    back.focus({ preventScroll: true });
    select(back, from, to);
  };
})();
