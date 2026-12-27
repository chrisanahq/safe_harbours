/* Drives the site's clean forms (form.sh-form). Each form declares its target
   via data-endpoint (/api/subscribe, /api/contact or /api/apply), a success message via
   data-success, and uses semantic field names (name, first, last, email, phone,
   msg, city). This REPLACES the old Gravity Forms "bridge": there is no input_N
   mapping and no per-form special-casing — the markup is real, so the script is
   generic.

   Responsibilities:
   1) render the Cloudflare Turnstile widgets with our site key
      (window.__TS_KEY, injected by ThemeLayout so it matches the Worker secret),
   2) format/validate input, POST JSON to the form's endpoint (or, for a form
      marked data-multipart, the whole form with its file: the job form), show
      inline field errors + an inline success state,
   3) keep the scroll-to-play behaviour for mirrored autoplay videos. */
(function () {
  // The widget's site key. ThemeLayout sets it (in local development, to
  // Cloudflare's test key). With none set the spam check cannot run, so the
  // forms say they are unavailable instead of pretending to work.
  function tsKey() {
    return window.__TS_KEY && String(window.__TS_KEY).length ? String(window.__TS_KEY) : '';
  }

  // ---- validation helpers ----
  function isValidEmail(s) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '')); }
  function digits(s) { return String(s || '').replace(/\D/g, ''); }
  // Ten digits; no area code here starts with 0 or 1.
  function isValidPhone(s) { return /^[2-9]\d{9}$/.test(phoneDigits(s)); }
  // The number without the country code: "+1 905…" and "1-905…" are the same
  // number as "905…". Only a complete number has one: "16…" is a 416 number whose
  // first digit is being corrected (lib/sanitize.ts phoneDigits is the same rule).
  function phoneDigits(s) { return digits(s).replace(/^1(?=\d{10}$)/, ''); }
  // A file box's limits come from the markup: data-max-bytes and the endings in `accept`.
  function fileProblem(el) {
    var f = el.files && el.files[0];
    if (!f) return '';
    var max = Number(el.getAttribute('data-max-bytes')) || 0;
    var endings = String(el.getAttribute('accept') || '').split(',').filter(function (a) { return a.charAt(0) === '.'; });
    var name = String(f.name || '').toLowerCase();
    var okEnding = !endings.length || endings.some(function (e) { return name.slice(-e.length) === e.toLowerCase(); });
    if (!okEnding || f.size === 0 || (max && f.size > max)) return el.getAttribute('data-err') || 'This file can\u2019t be sent.';
    return '';
  }
  // Never drops a digit: a number that is too long is left as typed, and the
  // check on submit says so.
  function formatPhone(v) {
    var d = phoneDigits(v);
    if (d.length > 10) return v;
    if (d.length > 6) return '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6);
    if (d.length > 3) return '(' + d.slice(0, 3) + ') ' + d.slice(3);
    if (d.length > 0) return '(' + d.slice(0, 3);
    return '';
  }

  // ---- Turnstile: point every widget at our key, then load the API so it
  // auto-renders them and injects each form's cf-turnstile-response input. ----
  function initTurnstile() {
    var widgets = document.querySelectorAll('.cf-turnstile');
    if (!widgets.length || !tsKey()) return;
    for (var i = 0; i < widgets.length; i++) widgets[i].setAttribute('data-sitekey', tsKey());
    if (document.querySelector('script[data-turnstile]')) return;
    var s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
    s.async = true; s.defer = true; s.setAttribute('data-turnstile', '1');
    document.head.appendChild(s);
  }

  // ---- inline errors ----
  function fieldOf(input) { return input.closest ? input.closest('.sh-field') : null; }
  function setFieldError(field, msg) {
    if (!field) return;
    var err = field.querySelector('.sh-err');
    if (err && err.id) {
      var control = field.querySelector('[aria-describedby~="' + err.id + '"]');
      if (control) {
        if (msg) control.setAttribute('aria-invalid', 'true');
        else control.removeAttribute('aria-invalid');
      }
    }
    if (msg) { field.classList.add('sh-field--err'); if (err) err.textContent = msg; }
    else { field.classList.remove('sh-field--err'); if (err) err.textContent = ''; }
  }
  function formError(form, msg) {
    var el = form.querySelector('.sh-form-error');
    if (el) el.textContent = msg || '';
  }

  // Validate required + email/phone formats. Required is driven by the field's
  // `required` attribute; format checks key off type="email"/type="tel" or the
  // field name, so the rules follow the markup with no per-form config.
  function validate(form) {
    var errs = [];
    var inputs = form.querySelectorAll('input[name], textarea[name], select[name]');
    var groups = {};
    for (var i = 0; i < inputs.length; i++) {
      var el = inputs[i];
      if (el.type === 'hidden' || el.name === 'company' || el.name === 'hp' || el.name === 'cf-turnstile-response') continue;
      // A yes/no question: one answer per group, checked once, on its first button.
      if (el.type === 'radio') {
        if (groups[el.name]) continue;
        groups[el.name] = true;
        if (el.hasAttribute('required') && !form.querySelector('input[type="radio"][name="' + el.name + '"]:checked')) {
          errs.push({ el: el, msg: 'Please choose Yes or No' });
        }
        continue;
      }
      // A tick box: required means ticked.
      if (el.type === 'checkbox') {
        if (el.hasAttribute('required') && !el.checked) errs.push({ el: el, msg: 'Required' });
        continue;
      }
      var v = String(el.value || '').trim();
      if (el.hasAttribute('required') && !v) { errs.push({ el: el, msg: 'Required' }); continue; }
      if (el.type === 'file') { var fp = fileProblem(el); if (fp) errs.push({ el: el, msg: fp }); continue; }
      // A number box checks its own min, max and step. Its value reads as empty
      // when what was typed is not a number ("2 yrs"), so check it either way.
      if (el.type === 'number' && el.validity && !el.validity.valid) { errs.push({ el: el, msg: el.getAttribute('data-err') || 'Enter a number' }); continue; }
      if (v && (el.type === 'email' || el.name === 'email') && !isValidEmail(v)) { errs.push({ el: el, msg: 'Enter a valid email address' }); continue; }
      if (v && (el.type === 'tel' || el.name === 'phone') && !isValidPhone(v)) { errs.push({ el: el, msg: phoneDigits(v).length > 10 ? 'Enter a 10-digit phone number. Put an extension in your message.' : 'Enter a 10-digit phone number' }); continue; }
    }
    return errs;
  }

  function buildPayload(form, token) {
    // The job form: every field as the browser sends a form, with its file.
    if (form.hasAttribute('data-multipart')) {
      var fd = new FormData(form);
      fd.delete('cf-turnstile-response');
      fd.set('token', token);
      return fd;
    }
    var get = function (n) { var el = form.querySelector('[name="' + n + '"]'); return el ? String(el.value || '').trim() : ''; };
    var hpEl = form.querySelector('[name="company"], [name="hp"]');
    var hp = hpEl ? String(hpEl.value || '').trim() : '';
    if (/subscribe/.test(form.getAttribute('data-endpoint') || '')) {
      return {
        name: get('name') || (get('first') + ' ' + get('last')).trim(),
        email: get('email'),
        source: form.getAttribute('data-source') || '',
        company: hp,
        token: token,
      };
    }
    var payload = {
      first: get('first'), last: get('last'), email: get('email'), phone: get('phone'), city: get('city'),
      role: form.getAttribute('data-role') || 'Website contact', msg: get('msg'), hp: hp, token: token,
    };
    // Yes/no answers ("yes" or "no"), by question; an unanswered one is left out.
    var chosen = form.querySelectorAll('input[type="radio"]:checked');
    for (var r = 0; r < chosen.length; r++) payload[chosen[r].name] = chosen[r].value;
    return payload;
  }

  function showSuccess(form, msg) {
    var div = document.createElement('div');
    div.className = 'sh-form-ok';
    div.setAttribute('role', 'status');
    div.setAttribute('tabindex', '-1');
    var svg = '<svg viewBox="0 0 52 52" class="sh-ok-check" aria-hidden="true"><circle cx="26" cy="26" r="24"/><path d="M14 27l8 8 16-18"/></svg>';
    var p = document.createElement('p');
    p.textContent = msg;
    div.innerHTML = svg;
    div.appendChild(p);
    if (form.parentNode) form.parentNode.replaceChild(div, form);
    try { div.focus(); } catch (x) {}
  }

  function bind(form) {
    var phoneInput = form.querySelector('input[name="phone"], input[type="tel"]');
    var submitBtn = form.querySelector('[type="submit"]');
    var closed = false;

    // These are newsletter/contact forms, not logins. Tell password managers
    // (1Password/LastPass/Bitwarden/Dashlane) to leave the fields alone — their
    // inline menu was intercepting typing and offering to "save a login".
    // Native browser autofill (the autocomplete=* attrs) still works.
    var pmAttrs = { 'data-1p-ignore': 'true', 'data-lpignore': 'true', 'data-bwignore': 'true', 'data-form-type': 'other' };
    form.querySelectorAll('input, textarea, select').forEach(function (el) {
      for (var k in pmAttrs) el.setAttribute(k, pmAttrs[k]);
    });

    // Format the number, keeping the cursor after the same digit, so a digit can
    // be corrected in the middle. While the number starts with a country code, or a
    // 1 left by a correction, the box is left alone; it is tidied when the visitor leaves the box or sends the form.
    function tidyPhone(done) {
      var was = phoneInput.value;
      if (!done && (/^\s*\+/.test(was) || digits(was).charAt(0) === '1')) return;
      var now = formatPhone(was);
      if (now === was) return;
      var caret = phoneInput.selectionStart;
      var before = caret === null ? 0 : digits(was.slice(0, caret)).length;
      phoneInput.value = now;
      if (done || caret === null) return;
      var at = caret === was.length ? now.length : 0;
      for (var seen = 0; at < now.length && seen < before; at++) if (/\d/.test(now.charAt(at))) seen++;
      try { phoneInput.setSelectionRange(at, at); } catch (x) {}
    }
    if (phoneInput) phoneInput.addEventListener('change', function () { tidyPhone(true); });

    form.addEventListener('input', function (e) {
      var el = e.target;
      if (el === phoneInput) tidyPhone(false);
      setFieldError(fieldOf(el), '');
      if (!closed) formError(form, '');
    }, true);

    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (closed) return;
      formError(form, '');

      var fields = form.querySelectorAll('.sh-field');
      // No spam-check key on this build: say so at once, before asking the
      // visitor to correct anything.
      if (form.querySelector('.cf-turnstile') && !tsKey()) {
        formError(form, 'This form is not available right now. Please call or email us.');
        return;
      }
      for (var i = 0; i < fields.length; i++) setFieldError(fields[i], '');
      if (phoneInput) tidyPhone(true);
      var errs = validate(form);
      if (errs.length) {
        for (var j = 0; j < errs.length; j++) setFieldError(fieldOf(errs[j].el), errs[j].msg);
        try { errs[0].el.focus(); } catch (x) {}
        return;
      }

      var tokenEl = form.querySelector('[name="cf-turnstile-response"]');
      var token = tokenEl ? tokenEl.value : '';
      if (form.querySelector('.cf-turnstile') && !token) {
        formError(form, 'Please complete the verification, then submit again.');
        return;
      }

      var endpoint = form.getAttribute('data-endpoint');
      var payload = buildPayload(form, token);
      var okMsg = form.getAttribute('data-success') || 'Thanks — we got it.';
      if (submitBtn) submitBtn.disabled = true;
      try {
        // FormData sets its own content type (with the boundary between its parts).
        var res = await fetch(endpoint, payload instanceof FormData
          ? { method: 'POST', body: payload }
          : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
        var data = await res.json().catch(function () { return {}; });
        if (res.ok && data.ok) {
          // Conversion event → dataLayer (GTM owns conversions; dataLayer.push
          // catches AJAX submits GTM can't see on its own — gtag is a fallback for
          // non-GTM setups). The event NAME is per-form configurable via
          // window.__SH_FORM_CONV (injected by ThemeLayout), defaulting to the
          // form's data-event (the job form's: an application is not a lead),
          // or the newsletter's sign_up), else generate_lead.
          var formKey = form.getAttribute('data-role') || form.getAttribute('data-source') || '';
          var formSource = form.getAttribute('data-source') || '';
          var conv = (window.__SH_FORM_CONV || {})[formKey] || {};
          var eventName = conv.event || form.getAttribute('data-event') || 'generate_lead';
          window.dataLayer = window.dataLayer || [];
          window.dataLayer.push({ event: eventName, form_id: formKey, form_location: location.pathname, form_source: formSource });
          if (window.gtag) window.gtag('event', eventName, { form_id: formKey, form_location: location.pathname, form_source: formSource });
          // Thank-you: redirect to the per-form page when one is configured (the
          // API returns it; the injected config is a fallback). Both are validated
          // same-origin paths. Otherwise show the inline success message (default).
          var dest = (data && data.redirect) || conv.thankYou || '';
          if (dest) { window.location.assign(dest); return; }
          showSuccess(form, okMsg);
        } else {
          formError(form, (data && data.error) || 'Something went wrong. Please try again, or call us.');
          if (endpoint === '/api/apply' && res.status === 410 && data && data.closed) {
            closed = true;
            var otherJobs = document.createElement('a');
            otherJobs.href = '/careers#job_list';
            otherJobs.textContent = 'See other openings';
            var message = form.querySelector('.sh-form-error');
            if (message) {
              message.append(' ', otherJobs);
              otherJobs.focus();
            }
            return;
          }
          if (window.turnstile) try { window.turnstile.reset(); } catch (x) {}
          if (submitBtn) submitBtn.disabled = false;
        }
      } catch (err) {
        formError(form, 'We could not reach the server. Please try again, or call us.');
        if (window.turnstile) try { window.turnstile.reset(); } catch (x) {}
        if (submitBtn) submitBtn.disabled = false;
      }
    }, true);
  }

  // Autoplay videos (marked data-autoplay by the mirror, preload=none) only
  // load + play once scrolled into view — saves bandwidth/CPU on first paint.
  function initVideos() {
    var vids = document.querySelectorAll('video[data-autoplay]');
    if (!vids.length) return;
    var play = function (v) { v.preload = 'auto'; var p = v.play(); if (p && p.catch) p.catch(function () {}); };
    if (!('IntersectionObserver' in window)) { vids.forEach(play); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { play(en.target); io.unobserve(en.target); } });
    }, { rootMargin: '200px' });
    vids.forEach(function (v) { io.observe(v); });
  }

  function init() {
    initTurnstile();
    initVideos();
    var forms = document.querySelectorAll('form.sh-form');
    for (var i = 0; i < forms.length; i++) bind(forms[i]);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
