/* Shared live-preview composer engine for the admin editors. ONE engine for
   every editable surface: a page is an ordered list of typed component blocks
   (hero / heading / text / image+text / cta / …). Used by both the fixed-page
   editor (/admin/edit/[page]) and the campaign-page editor (/admin/pages/[slug]).

   Per-page config arrives as JSON in #cms-composer-config:
     {
       config:  { palette, single, numbered, addLabel },  // engine constraints
       specs:   { [kind]: { label, fields, defaults, locked } },  // the section types (src/lib/blocks.ts);
                                                              // each field carries `empty`, the form's empty state
       blocks:  [{ kind, body }],                          // initial draft blocks
       save:    { url, body },   // POST {…body, …pageMeta, blocks} to autosave the draft
       publish: { url, body },   // POST {…body} to promote draft → live
       base,                     // when the draft was last saved (editor-save.js)
       noun                      // what to call it in messages ('page' if left out)
     }
   Any [data-page-meta] inputs in the document (e.g. a campaign page's title /
   slug / noindex) are merged into every save payload, so the same engine persists
   page metadata alongside the blocks with no extra saver. Loaded as a static asset
   (not bundled) so it stays plain browser JS, shared verbatim by both editors. */
(function () {
  const cfgEl = document.getElementById('cms-composer-config');
  if (!cfgEl) return;
  let CFG;
  try { CFG = JSON.parse(cfgEl.textContent || '{}'); } catch (e) { return; }
  const config = CFG.config || { palette: [], single: null, numbered: false, addLabel: null };
  const blocks = CFG.blocks || [];
  const SAVE = CFG.save || { url: '/api/admin/blocks', body: {} };
  const PUBLISH = CFG.publish || { url: '/api/admin/publish', body: {} };

  const preview = document.getElementById('preview');

  // Extra fields persisted with every save — a campaign page's metadata inputs.
  // Empty on the fixed-page editor (no [data-page-meta] elements there).
  function collectMeta() {
    const meta = {};
    document.querySelectorAll('[data-page-meta]').forEach((el) => {
      const name = el.getAttribute('data-page-meta');
      meta[name] = el.type === 'checkbox' ? el.checked : el.value;
    });
    return meta;
  }

  // Saving, publishing, leaving and the preview frame are shared with the article
  // editor: /assets/editor-save.js, loaded before this file.
  const editor = window.shEditor({
    noun: CFG.noun || 'page',
    delay: 700,
    base: CFG.base,
    save: { url: SAVE.url, body: () => ({ ...SAVE.body, ...collectMeta(), blocks: collect() }) },
    publish: { url: PUBLISH.url, body: () => ({ ...PUBLISH.body }) },
    // The preview shows the page as of the save that redrew it: put back what was
    // typed since. With `again`, sections have moved since and it is redrawn once
    // more: until then nothing on it is matched to the form.
    onPreviewLoad: (doc, newer, again) => {
      matchPage(again ? null : doc);
      if (again) return;
      if (newer) repaint();
      // Typed since that save, in a text that wasn't on the page then: once more.
      const missing = newer && [...unseen].some((box) => box.isConnected && box.value && !drawn.has(box));
      unseen.clear();
      if (missing) saveAndReload();
    },
  });
  const save = () => editor.changed();
  const saveAndReload = () => editor.changed({ reload: true });

  // (Rich text is handled by Lexical — see lib/rich-text-client. It writes
  // serialized HTML into the hidden .rt-value inputs and fires `input` events.)

  // Inline "Remove → are you sure?" so a misclick can't delete content. Works
  // for both a block card (.section__head) and a repeater item (.rep-head).
  function confirmRemove(li, onYes, question = 'Delete this?') {
    const head = li.querySelector('.section__head') ?? li.querySelector('.rep-head');
    const btn = head.querySelector('[data-remove]') ?? head.querySelector('[data-rep-remove]');
    btn.style.display = 'none';
    li.classList.add('confirming');
    const wrap = document.createElement('span');
    wrap.className = 'confirm';
    wrap.innerHTML = question + ' <button type="button" class="yes">Delete</button><button type="button" class="no">Keep</button>';
    head.appendChild(wrap);
    wrap.querySelector('.no').addEventListener('click', () => { wrap.remove(); btn.style.display = ''; li.classList.remove('confirming'); });
    wrap.querySelector('.yes').addEventListener('click', () => { onYes(); });
  }

  // ---- The composer engine: a page is a list of typed component blocks ----
  const list = document.getElementById('composer');
  // The section types — label, editable fields and starting values — come from
  // the server's one list (src/lib/blocks.ts), so this form and the save-time
  // cleaner always agree on what a section holds.
  const SPECS = CFG.specs || {};
  const LOCKED_NOTE = 'This section has a custom layout that this form can’t show. It stays exactly as it is — ask a developer to change it.';
  const UNREADABLE_NOTE = 'This section’s saved content can’t be read, so this form can’t show it. It stays exactly as it is until you remove it — ask a developer if it needs recovering.';
  // A kind this list doesn't know is shown locked rather than crashing the editor.
  const specOf = (kind) => (Object.hasOwn(SPECS, kind) ? SPECS[kind] : { label: 'Unknown section', fields: [], defaults: {}, locked: true });
  const defaultsOf = (kind) => JSON.parse(JSON.stringify(specOf(kind).defaults || {}));
  // Default value for a freshly-added repeater sub-field.
  // A new list item starts from each field's empty state (sent with the field),
  // except formatted text, which starts as an empty paragraph to type into.
  const subDefault = (sf) => sf.t === 'rich' ? '<p></p>' : JSON.parse(JSON.stringify(sf.empty ?? ''));
  const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const esc = window.shEsc;
  // Render one field's editor UI. `attr` is the data-attribute the value input
  // carries — 'data-field' for a block's own fields, 'data-subfield' for a field
  // nested inside a repeater item (so the two never collide when we collect).
  function fieldHtml(f, v, attr = 'data-field') {
    if (f.part) return `<h2 class="part">${f.part}</h2>${fieldHtml({ ...f, part: undefined }, v, attr)}`;
    // data-words: what the box holds is shown on the page as it is (paint).
    if (f.t === 'plain' || f.t === 'url') return `<label class="mini">${f.l}</label><input class="field" ${f.t === 'plain' ? 'data-words' : f.hosts ? '' : 'list="site-addresses"'} ${attr}="${f.n}" aria-label="${esc(f.l)}" value="${esc(v)}">`;
    if (f.t === 'text') return `<label class="mini">${f.l}</label><textarea class="field" rows="3" data-words ${attr}="${f.n}" aria-label="${esc(f.l)}">${esc(v)}</textarea>`;
    if (f.t === 'rich') return `<label class="mini">${f.l}</label><div class="rt" data-rt-label="${esc(f.l)}"><div class="rt-toolbar" role="toolbar" aria-label="Text formatting"><button type="button" data-rt="bold" aria-label="Bold" aria-pressed="false"><b>B</b></button><button type="button" data-rt="italic" aria-label="Italic" aria-pressed="false"><i>I</i></button><button type="button" data-rt="link" aria-label="Link">Link</button>${f.lists ? '<button type="button" data-rt="ul" aria-label="Bullet list">•</button>' : ''}<button type="button" data-rt="undo" title="Undo" aria-label="Undo" disabled>↶</button><button type="button" data-rt="redo" title="Redo" aria-label="Redo" disabled>↷</button></div><div class="rt-editor"></div><input type="hidden" class="rt-value" data-words ${attr}="${f.n}" value="${esc(v)}"></div>`;
    if (f.t === 'toggle') return `<label class="rev"><input type="checkbox" ${attr}="${f.n}" ${v ? 'checked' : ''}> ${f.l}</label>`;
    if (f.t === 'date') return `<label class="mini">${f.l}</label><input class="field" type="date" ${attr}="${f.n}" aria-label="${esc(f.l)}" value="${esc(v)}">`;
    if (f.t === 'select') return `<label class="mini">${f.l}</label><select class="kind" ${attr}="${f.n}" aria-label="${esc(f.l)}">${f.opts.map((o) => `<option value="${o[0]}" ${v === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select>`;
    if (f.t === 'image') return `<label class="mini">${f.l}</label>${window.shPictures.box({ kind: 'image', attrs: `${attr}="${f.n}"`, value: JSON.stringify(v || {}), shows: v ? '' : f.shows })}`;
    if (f.t === 'bgimage') return `<label class="mini">${f.l}</label>${window.shPictures.box({ kind: 'background', attrs: `${attr}="${f.n}"`, value: v || '', shows: v === undefined ? f.shows : '' })}`;
    if (f.t === 'repeater') {
      // Only real items are drawn. A stored entry that is not an object (a
      // hand-edited row) is left out, and so drops out of the next save, which is
      // what the server does with one.
      const items = Array.isArray(v) ? v.filter(isRecord) : [];
      return `<label class="mini">${f.l}</label><div class="rep" data-rep="${f.n}">${items.map((it) => repeaterItemHtml(f, it)).join('')}</div><button type="button" class="btn btn--ghost rep-add" data-rep-add="${f.n}">+ Add ${f.addLabel || 'item'}</button>`;
    }
    return '';
  }
  // One repeater item card: a drag/remove head + its sub-fields (which use
  // data-subfield so a block's own collect() never picks them up).
  // An item carries its whole stored value (data-extra) and the sub-fields it has
  // no stored value for (data-absent), exactly as a section card does.
  function repeaterItemHtml(f, item) {
    const data = isRecord(item) ? item : undefined; // undefined: a new, empty item
    const sub = f.item.map((sf) => fieldHtml(sf, data ? data[sf.n] : undefined, 'data-subfield')).join('');
    const absent = data ? f.item.filter((sf) => !(sf.n in data)).map((sf) => sf.n) : [];
    const carry = `data-extra="${esc(JSON.stringify(data || {}))}" data-absent="${esc(JSON.stringify(absent))}"`;
    return `<div class="rep-item" data-rep-item ${carry}><div class="rep-head"><button type="button" class="rep-grip" title="Drag to reorder" aria-hidden="true" tabindex="-1">⠿</button><button type="button" class="moveb" data-rep-move="up" aria-label="Move up">↑</button><button type="button" class="moveb" data-rep-move="down" aria-label="Move down">↓</button><span class="head-spacer"></span><button type="button" class="btn btn--quiet" data-rep-remove>Remove</button></div>${sub}</div>`;
  }
  // `raw`: the stored body of a section this form cannot interpret (a type it
  // doesn't know, or content that can't be read). It is sent back untouched, and
  // the server keeps it only because it is exactly what is stored.
  function makeCard(kind, data, raw) {
    const li = document.createElement('li');
    li.className = 'section'; li.setAttribute('data-block', ''); li.dataset.kind = kind;
    li.dataset.extra = JSON.stringify(data);
    if (raw !== undefined) li.dataset.raw = raw;
    const spec = raw !== undefined ? { label: specOf(kind).label, fields: [], defaults: {}, locked: true } : specOf(kind);
    // Fields this section has no stored value for. The form still shows them
    // (empty box, unticked switch), but an untouched one is not sent back: a
    // section renders a missing value its own way, and "missing" must stay missing.
    li.dataset.absent = JSON.stringify(spec.fields.filter((f) => !(f.n in data)).map((f) => f.n));
    const fields = spec.locked ? `<p class="muted">${raw !== undefined && Object.hasOwn(SPECS, kind) ? UNREADABLE_NOTE : LOCKED_NOTE}</p>` : spec.fields.map((f) => fieldHtml(data.showImage === false ? { ...f, shows: '' } : f, data[f.n])).join('');
    if (config.single) {
      li.innerHTML = fields; // single fixed block (e.g. hero): no header / drag / remove
    } else {
      const label = config.numbered ? 'Step' : spec.label;
      li.innerHTML = `${addHere(spec.label)}<div class="section__head"><button type="button" class="grip" title="Drag to reorder" aria-hidden="true" tabindex="-1">⠿</button><button type="button" class="moveb" data-move="up" aria-label="Move up">↑</button><button type="button" class="moveb" data-move="down" aria-label="Move down">↓</button><span class="zz-num">${label}</span><span class="section__do"><button type="button" class="btn btn--quiet" data-duplicate>Duplicate</button><button type="button" class="btn btn--quiet" data-remove>Remove</button></span></div>${fields}`;
    }
    showPictures(li);
    return li;
  }
  // The thumbnails of a new card or list item: nothing in it was changed yet.
  const showPictures = (part) => part.querySelectorAll('[data-picture]').forEach((input) => window.shPictures.show(input, true));
  const cards = () => [...list.querySelectorAll('[data-block]')];
  function renumber() {
    if (!config.numbered) return;
    cards().forEach((li, i) => { const n = li.querySelector('.zz-num'); if (n) n.textContent = 'Step ' + (i + 1); });
  }
  // Read one field's value off its input (plain/rich/select/date/bgimage → string,
  // toggle → bool, image → parsed ZigImage). `sel` is data-field or data-subfield.
  function readField(scope, f, sel) {
    const el = scope.querySelector(`[${sel}="${f.n}"]`);
    if (!el) return undefined;
    if (f.t === 'toggle') return el.checked;
    if (f.t === 'image') { try { return JSON.parse(el.value || '{}'); } catch { return {}; } }
    return el.value;
  }
  const parsed = window.shParsed;
  // Is this the form's state for a field with nothing in it? `f.empty` comes with
  // the field from the server's list, so the form and the server use one rule.
  const isFormEmpty = (f, val) => JSON.stringify(val ?? f.empty) === JSON.stringify(f.empty);
  // Once an editor changes a field, its value is a choice — even if they change
  // it back to empty — so it is no longer "missing and untouched".
  function markTouched(e) {
    const el = e.target.closest && e.target.closest('[data-subfield], [data-field]');
    if (!el) return;
    const sub = el.hasAttribute('data-subfield');
    const scope = el.closest(sub ? '[data-rep-item]' : '[data-block]');
    if (!scope) return;
    const name = el.getAttribute(sub ? 'data-subfield' : 'data-field');
    const absent = parsed(scope.dataset.absent, []);
    if (absent.includes(name)) scope.dataset.absent = JSON.stringify(absent.filter((n) => n !== name));
  }
  list.addEventListener('input', markTouched, true);
  list.addEventListener('change', markTouched, true);
  function collectRepeater(li, f) {
    const wrap = li.querySelector(`[data-rep="${f.n}"]`);
    if (!wrap) return [];
    return [...wrap.querySelectorAll(':scope > [data-rep-item]')].map((item) => {
      const obj = parsed(item.dataset.extra, {});
      const absent = parsed(item.dataset.absent, []);
      for (const sf of f.item) {
        const val = readField(item, sf, 'data-subfield');
        if (val === undefined) continue;
        if (absent.includes(sf.n) && isFormEmpty(sf, val)) continue; // was missing, still untouched
        obj[sf.n] = val;
      }
      return obj;
    });
  }
  /** One section's data, as it stands in the form. */
  function dataOf(li) {
    const body = parsed(li.dataset.extra, {});
    const absent = parsed(li.dataset.absent, []);
    for (const f of specOf(li.dataset.kind).fields) {
      const val = f.t === 'repeater' ? collectRepeater(li, f) : readField(li, f, 'data-field');
      if (val === undefined) continue;
      if (absent.includes(f.n) && isFormEmpty(f, val)) continue; // was missing, still untouched
      body[f.n] = val;
    }
    return body;
  }
  const collect = () => cards().map((li) => ({ kind: li.dataset.kind, body: li.dataset.raw ?? JSON.stringify(dataOf(li)) }));
  window.shCollectBlocks = collect;
  window.shCollectMeta = collectMeta;

  // ---- The page in the preview --------------------------------------------------
  // Which part of the page each part of the form is: a section's card, a list item,
  // or the box of a text → its element, and back. Made anew each time the page is
  // drawn, and kept by element, so it stays right while sections are being moved.
  const drawn = new Map(), formOf = new Map();
  let opened = null; // the box a click on the page is opening
  const unseen = new Set(); // boxes typed in while the page was about to be redrawn
  // What a click on the page can open: a text or a picture.
  const isShown = (f) => ['plain', 'text', 'rich', 'image', 'bgimage'].includes(f.t);
  function matchPage(doc) {
    drawn.clear(); formOf.clear();
    if (!doc) return;
    const fields = new Map();
    const pair = (el, part) => { if (el && part) { if (!drawn.has(part)) drawn.set(part, el); formOf.set(el, part); } };
    // A picture may be drawn twice, once for wide screens and once for narrow ones.
    const pairField = (els, box) => { if (box) for (const el of els) { pair(el, box); fields.set(el, box); } };
    cards().forEach((li, i) => {
      const block = doc.querySelector(`[data-cms-block="${i}"]`);
      if (!block) return;
      pair(block, li);
      for (const f of specOf(li.dataset.kind).fields) {
        if (f.t === 'repeater') {
          li.querySelectorAll(`[data-rep="${f.n}"] > [data-rep-item]`).forEach((item, n) => {
            const el = block.querySelector(`[data-cms-item="${n}"]`);
            if (!el) return;
            pair(el, item);
            for (const sf of f.item.filter(isShown)) pairField(el.querySelectorAll(`[data-cms-field="${sf.n}"]`), item.querySelector(`[data-subfield="${sf.n}"]`));
          });
        } else if (isShown(f)) {
          // The section's own field, not one of the same name inside a list item (a step's
          // title, when the section's heading is empty and so not drawn).
          pairField([...block.querySelectorAll(`[data-cms-field="${f.n}"]`)].filter((el) => !el.closest('[data-cms-item]')), li.querySelector(`[data-field="${f.n}"]`));
        }
      }
    });
    window.shEditOnPage(doc, fields, {
      onPlace: (box) => showInForm(box, 'nearest'),
      onOpen: (box) => { opened = box; },
      onElsewhere: (el) => { let at = el; while (at && !formOf.has(at)) at = at.parentElement; if (at) showInForm(formOf.get(at), 'start'); },
    });
    if (added && drawn.has(added)) {
      const el = drawn.get(added);
      added = null;
      // Once it has loaded: until then the browser puts the page back where it was scrolled to.
      const show = () => { if (sideBySide()) el.scrollIntoView({ block: 'center' }); };
      if (doc.readyState === 'complete') show(); else doc.defaultView.addEventListener('load', show, { once: true });
    }
  }
  // On a narrow screen the preview sits below the form: bringing one's place into view
  // would scroll the other, where the person is, out of sight.
  const sideBySide = () => !(window.matchMedia && window.matchMedia('(width <= 920px)').matches);
  const pointOut = (card) => { for (const li of cards()) li.classList.toggle('is-here', li === card); };
  /** Point out the section that part of the form is in, and bring the part into view. */
  function showInForm(part, block) {
    pointOut(part.closest('[data-block]'));
    if (sideBySide()) part.scrollIntoView({ block, behavior: 'smooth' });
  }

  /** Show a text box's words on the page. False when it isn't drawn there (a new section): redraw instead. */
  function paint(box) {
    const el = box.matches('[data-words]') && drawn.get(box);
    if (!el) return false;
    if (box.classList.contains('rt-value')) el.innerHTML = box.value;
    else if (el.textContent !== box.value) el.textContent = box.value; // the same when it was typed on the page: leave the cursor be
    return true;
  }
  // Every text again, after the preview was redrawn from an older save.
  function repaint() { for (const part of drawn.keys()) if (part.matches('[data-words]')) paint(part); }

  list.addEventListener('input', (e) => {
    const box = e.target.closest('[data-field], [data-subfield]');
    if (!box) return;
    if (box.matches(UNDER)) syncMoveButtons(); // what moves along with the one above changes
    // A text that isn't on the page yet is put there by the redraw that is coming, if
    // one is. Otherwise ask for one, as for a switch or a choice, which change the layout.
    if (paint(box)) save();
    else if (box.matches('[data-words]') && editor.redrawDue()) { unseen.add(box); save(); }
    else saveAndReload();
  });

  // ---- Items that sit under another (the menu) -------------------------------------
  // An item with its "under" switch on belongs to the first one above it without. It is
  // moved with that one, and nothing is dropped between an item and what sits under it.
  // The first of all has nothing to sit under: its switch is off (syncMoveButtons).
  const UNDER = '[data-subfield="under"]';
  const isItem = (el) => Boolean(el && el.matches('[data-rep-item]'));
  const isUnder = (el) => isItem(el) && el.querySelector(UNDER)?.checked === true;
  /** What sits under an item, in order. */
  function underIt(item) {
    const out = [];
    if (!isUnder(item)) for (let el = item.nextElementSibling; isUnder(el); el = el.nextElementSibling) out.push(el);
    return out;
  }
  /** After an item was dropped somewhere: what sits under it (`own`) comes along, and what sat under the one above it stays there. */
  function settle(item, own) {
    if (isUnder(item)) return;
    item.after(...own);
    const others = [];
    for (let el = (own.at(-1) || item).nextElementSibling; isUnder(el); el = el.nextElementSibling) others.push(el);
    if (isItem(item.previousElementSibling)) item.before(...others);
  }
  /** Take an item away. What sat under it would otherwise go under the item above. */
  function removeItem(item) {
    for (const el of underIt(item)) el.querySelector(UNDER).checked = false;
    item.remove();
  }

  // Repeater item drag-reorder — one Sortable per repeater container, set up lazily.
  const repSortables = new WeakSet();
  function ensureRepSortable(wrap) {
    if (!window.Sortable || repSortables.has(wrap)) return;
    repSortables.add(wrap);
    let own = [];
    new window.Sortable(wrap, {
      handle: '.rep-grip', animation: 150, ghostClass: 'dragging',
      onStart: (e) => { own = underIt(e.item); },
      onEnd: (e) => { settle(e.item, own); saveAndReload(); syncMoveButtons(); },
    });
  }
  const initRepSortables = (scope) => scope.querySelectorAll('[data-rep]').forEach(ensureRepSortable);

  // Keyboard-accessible reorder (the drag grip is mouse-only): move a block or
  // a repeater item past its same-type sibling.
  function moveEl(el, dir, match) {
    const sib = dir === 'up' ? el.previousElementSibling : el.nextElementSibling;
    if (!sib || !sib.matches(match)) return false;
    if (dir === 'up') el.parentNode.insertBefore(el, sib); else el.parentNode.insertBefore(sib, el);
    return true;
  }
  /** The same for a list item: past the whole item beside it, with what sits under each. */
  function moveItem(item, dir) {
    const own = underIt(item);
    if (isUnder(item)) return moveEl(item, dir, '[data-rep-item]');
    if (dir === 'down') {
      const next = (own.at(-1) || item).nextElementSibling;
      if (!isItem(next)) return false;
      (underIt(next).at(-1) || next).after(item, ...own);
      return true;
    }
    let above = item.previousElementSibling;
    if (!isItem(above)) return false;
    while (isUnder(above) && isItem(above.previousElementSibling)) above = above.previousElementSibling;
    above.before(item, ...own);
    return true;
  }
  // Disable the ↑ of the first / ↓ of the last item so the edge buttons aren't
  // focusable no-ops, and the "under" switch of the first. Runs after every
  // add/remove/reorder.
  function syncMoveButtons() {
    const blocks = cards();
    blocks.forEach((li, i) => {
      const up = li.querySelector('.section__head [data-move="up"]');
      const down = li.querySelector('.section__head [data-move="down"]');
      if (up) up.disabled = i === 0;
      if (down) down.disabled = i === blocks.length - 1;
    });
    for (const wrap of list.querySelectorAll('[data-rep]')) {
      const items = [...wrap.querySelectorAll(':scope > [data-rep-item]')];
      items.forEach((item, i) => {
        const up = item.querySelector('.rep-head [data-rep-move="up"]');
        const down = item.querySelector('.rep-head [data-rep-move="down"]');
        if (up) up.disabled = i === 0;
        const under = item.querySelector(UNDER);
        if (under) under.disabled = i === 0;
        if (under && i === 0) under.checked = false;
        if (down) down.disabled = i + underIt(item).length === items.length - 1;
      });
    }
  }
  // After a move, keep focus on a still-enabled move button of the same item.
  function refocusMove(el, btn) {
    if (!btn.disabled) { btn.focus(); return; }
    const alt = el.querySelector((btn.matches('[data-move]') ? '[data-move]' : '[data-rep-move]') + ':not([disabled])');
    if (alt) alt.focus();
  }
  list.addEventListener('click', (e) => {
    if (e.target.matches('[data-move]')) {
      const li = e.target.closest('[data-block]');
      if (moveEl(li, e.target.getAttribute('data-move'), '[data-block]')) { renumber(); syncMoveButtons(); saveAndReload(); refocusMove(li, e.target); }
      return;
    }
    if (e.target.matches('[data-rep-move]')) {
      const item = e.target.closest('[data-rep-item]');
      if (moveItem(item, e.target.getAttribute('data-rep-move'))) { syncMoveButtons(); saveAndReload(); refocusMove(item, e.target); }
      return;
    }
    if (e.target.matches('[data-add-here]')) { addAbove(e.target.closest('[data-block]')); return; }
    if (e.target.matches('[data-duplicate]')) {
      const li = e.target.closest('[data-block]');
      place(makeCard(li.dataset.kind, li.dataset.raw === undefined ? dataOf(li) : {}, li.dataset.raw), li.nextElementSibling);
      return;
    }
    if (e.target.matches('[data-remove]')) { const li = e.target.closest('[data-block]'); confirmRemove(li, () => { li.remove(); renumber(); syncMoveButtons(); saveAndReload(); }); return; }
    if (e.target.matches('[data-rep-remove]')) { const item = e.target.closest('[data-rep-item]'); confirmRemove(item, () => { removeItem(item); syncMoveButtons(); saveAndReload(); }, underIt(item).length ? 'Delete only this one?' : undefined); return; }
    if (e.target.matches('[data-rep-add]')) {
      const li = e.target.closest('[data-block]');
      const f = specOf(li.dataset.kind).fields.find((x) => x.n === e.target.getAttribute('data-rep-add'));
      const wrap = li.querySelector(`[data-rep="${f.n}"]`);
      const def = {}; for (const sf of f.item) def[sf.n] = subDefault(sf);
      const tmp = document.createElement('div'); tmp.innerHTML = repeaterItemHtml(f, def);
      const node = tmp.firstElementChild; wrap.appendChild(node);
      showPictures(node);
      ensureRepSortable(wrap); syncMoveButtons();
      focusFirst(node, true);
      saveAndReload();
    }
  });
  // Working in a section's form: bring that part of the page into view, unless it is.
  list.addEventListener('focusin', (e) => {
    const li = e.target.closest('[data-block]');
    if (!li) return;
    pointOut(li);
    const fromPage = opened && li.contains(opened); // they are looking at it already
    opened = null;
    if (fromPage || !sideBySide()) return;
    const rich = e.target.closest('.rt');
    const el = drawn.get(rich ? rich.querySelector('.rt-value') : e.target) || drawn.get(li);
    if (!el) return;
    const { top, bottom } = el.getBoundingClientRect();
    const height = el.ownerDocument.documentElement.clientHeight;
    const shown = Math.min(bottom, height) - Math.max(top, 0);
    if (shown < Math.min(bottom - top, height / 2)) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
  if (!config.single && window.Sortable) new window.Sortable(list, { handle: '.grip', animation: 150, ghostClass: 'dragging', onEnd: () => { renumber(); syncMoveButtons(); saveAndReload(); } });

  // ---- Adding sections: at the end, or above any section ---------------------------
  let added = null; // shown on the page once it is drawn there
  /** Start in the first box one can type in. In a new part its sample words are selected, so typing replaces them. */
  function focusFirst(part, isNew) {
    const first = part.querySelector('.field, .kind, .rt-editor, input[type="checkbox"]');
    if (!first) return;
    setTimeout(() => { // a formatted box is only made ready a moment after it is added
      first.focus();
      if (!isNew) return;
      if (first.matches('.rt-editor')) document.getSelection().selectAllChildren(first);
      else if (first.select) first.select();
    });
  }
  function place(li, before, isNew) {
    list.insertBefore(li, before || null);
    renumber(); initRepSortables(li); syncMoveButtons();
    focusFirst(li, isNew);
    added = li;
    saveAndReload();
  }
  function sectionButtons(el, pick) {
    for (const kind of config.palette) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn btn--ghost';
      b.textContent = '+ ' + (config.addLabel || specOf(kind).label);
      b.addEventListener('click', () => pick(kind));
      el.appendChild(b);
    }
  }
  const paletteEl = document.getElementById('palette');
  if (paletteEl) sectionButtons(paletteEl, (kind) => place(makeCard(kind, defaultsOf(kind)), null, true));
  /** The line above a section that adds one there. */
  function addHere(label) {
    return config.palette.length ? `<button type="button" class="add-here" data-add-here aria-label="Add a section above ${esc(label)}">+ Add a section here</button>` : '';
  }
  let chooser, above; // the list of section types, and the section the new one goes above
  function addAbove(li) {
    above = li;
    if (!chooser) {
      chooser = document.createElement('dialog');
      chooser.className = 'chooser';
      chooser.setAttribute('aria-labelledby', 'chooser-title');
      chooser.innerHTML = '<div class="chooser__head"><h2 id="chooser-title">Add a section</h2><button type="button" class="btn btn--quiet" data-close>Cancel</button></div><p class="muted"></p><div class="palette-btns"></div>';
      chooser.querySelector('[data-close]').addEventListener('click', () => chooser.close());
      sectionButtons(chooser.querySelector('.palette-btns'), (kind) => { chooser.close(); place(makeCard(kind, defaultsOf(kind)), above, true); });
      document.body.appendChild(chooser);
    }
    chooser.querySelector('p').textContent = `It goes above “${specOf(li.dataset.kind).label}”.`;
    chooser.showModal();
  }

  // Campaign-page metadata inputs (title / description / noindex / nav) persist
  // through the same autosave — a change schedules a save that carries collectMeta().
  document.querySelectorAll('[data-page-meta]').forEach((el) => {
    el.addEventListener('input', save);
    el.addEventListener('change', save);
  });

  for (const blk of blocks) {
    let data; try { data = JSON.parse(blk.body); } catch {}
    // Never open blank fields over content that couldn't be read: the next save
    // would store the blanks in its place. And never let one section that fails
    // to draw stop the ones after it from loading: fall back to the locked card,
    // which is sent back exactly as stored.
    let card;
    if (isRecord(data) && Object.hasOwn(SPECS, blk.kind)) {
      try { card = makeCard(blk.kind, data); } catch { card = undefined; }
    }
    list.appendChild(card || makeCard(blk.kind, {}, blk.body));
  }
  if (config.single && cards().length === 0) {
    list.appendChild(makeCard(config.single, defaultsOf(config.single)));
  }
  renumber();
  initRepSortables(list);
  syncMoveButtons();
})();
