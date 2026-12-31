(() => {
  const root = document.querySelector('.fostering-day');
  const $ = (selector) => root.querySelector(selector);
  const list = (selector) => Array.from(root.querySelectorAll(selector));
  const mast = document.querySelector('.mast');
  // Keep the slide controls visible on a first visit with the consent strip.
  const consent = document.querySelector('#consent');
  if (consent && 'ResizeObserver' in window) {
    new ResizeObserver(() => root.style.setProperty('--notice', consent.offsetHeight + 'px')).observe(consent);
  }
  mast.addEventListener('menuchange', updateClock);
  const reduce =
    typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  const animateIfPossible = (node, frames, options) => {
    if (reduce.matches || typeof node.animate !== 'function') return null;
    try {
      return node.animate(frames, options);
    } catch {
      return null;
    }
  };
  const cover = $('.cover'),
    scenes = list('.scene'),
    photos = list('.photo .frame'),
    times = list('.time'),
    motion = $('.playback');
  const HOLD = 10000;
  let active = scenes.length - 1,
    paused = reduce.matches,
    remaining = HOLD,
    since = 0,
    timer,
    inView = true,
    progress,
    moving = null;
  // Preserve elapsed time while the cover is out of view or navigation is open.
  function stopClock() {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
      remaining = Math.max(0, remaining - (performance.now() - since));
    }
    progress?.pause();
  }
  function updateClock() {
    const available = !document.hidden && inView && !paused && !mast.classList.contains('opened');
    motion.classList.toggle('paused', paused);
    motion.setAttribute('aria-label', paused ? 'Play slideshow' : 'Pause slideshow');
    $('.lead [aria-live]').setAttribute('aria-live', paused ? 'polite' : 'off');
    cover.classList.toggle('manual', paused);
    if (!available) {
      stopClock();
      return;
    }
    if (timer !== undefined) return;
    if (!reduce.matches) {
      if (!progress)
        progress = animateIfPossible(
          times[active].querySelector('i'),
          [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }],
          { duration: HOLD, fill: 'both' },
        );
      else progress.play();
      cover.classList.toggle('no-track', !progress);
    }
    since = performance.now();
    timer = setTimeout(() => select((active + 1) % 3, false), remaining);
  }
  function pause() {
    paused = true;
    updateClock();
    progress?.cancel();
    progress = null;
    remaining = HOLD;
  }
  function select(index, manual = true) {
    if (manual) pause();
    if (active === index) return;
    stopClock();
    progress?.cancel();
    progress = null;
    remaining = HOLD;
    const old = active;
    active = index;
    if (moving) {
      moving.cancel();
      moving = null;
    }
    photos.forEach((photo, i) => {
      photo.classList.toggle('visible', i === active);
      photo.classList.toggle('previous', i === old);
      photo.setAttribute('aria-hidden', String(i !== active));
      times[i].setAttribute('aria-pressed', String(i === active));
      scenes[i].hidden = i !== active;
    });
    moving = animateIfPossible(photos[index], [{ opacity: 0 }, { opacity: 1 }], {
      duration: 650,
      easing: 'cubic-bezier(.25,.1,.25,1)',
    });
    if (moving)
      moving.onfinish = () => {
        photos[old].classList.remove('previous');
        moving = null;
      };
    else photos[old].classList.remove('previous');
    scenes.forEach((s) => s.getAnimations?.().forEach((a) => a.cancel()));
    animateIfPossible(
      scenes[old],
      [
        { opacity: 1, visibility: 'visible' },
        { opacity: 0, visibility: 'visible' },
      ],
      { duration: 140, easing: 'ease-out' },
    );
    animateIfPossible(scenes[index], [{ opacity: 0 }, { opacity: 1 }], {
      duration: 300,
      delay: 112,
      fill: 'backwards',
      easing: 'ease-out',
    });
    updateClock();
  }
  motion.addEventListener('click', () => {
    if (paused) {
      paused = false;
      updateClock();
    } else pause();
  });
  times.forEach((t, i) => {
    t.addEventListener('click', () => select(i));
    t.addEventListener('keydown', (ev) => {
      if (!['ArrowLeft', 'ArrowRight', 'End', 'Home'].includes(ev.key)) return;
      ev.preventDefault();
      const next = ev.key === 'End' ? 2 : ev.key === 'Home' ? 0 : (i + (ev.key === 'ArrowLeft' ? 2 : 1)) % 3;
      times[next].focus({ preventScroll: true });
      select(next);
    });
  });
  cover.addEventListener('focusin', (ev) => {
    if (ev.target !== motion) pause();
  });
  let start;
  cover.addEventListener(
    'touchstart',
    (ev) => {
      start = ev.touches.length === 1 ? ev.touches[0] : null;
    },
    { passive: true },
  );
  cover.addEventListener(
    'touchend',
    (ev) => {
      if (!start) return;
      const t = ev.changedTouches[0],
        dx = t.clientX - start.clientX,
        dy = t.clientY - start.clientY;
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.9) select((active + (dx < 0 ? 1 : 2)) % 3);
      start = null;
    },
    { passive: true },
  );
  document.addEventListener('visibilitychange', updateClock);
  function applyMotion() {
    watchHouse();
    if (reduce.matches) {
      pause();
      moving?.finish();
      root.getAnimations?.({ subtree: true }).forEach((a) => {
        if (a.effect?.getTiming().iterations === 1) a.finish();
      });
    }
  }
  if (reduce.addEventListener) reduce.addEventListener('change', applyMotion);
  else reduce.addListener?.(applyMotion);
  function visiblePart(entry) {
    const next = entry.isIntersecting && entry.intersectionRatio >= 0.12;
    if (inView !== next) {
      inView = next;
      updateClock();
    }
  }
  if (typeof IntersectionObserver === 'function') {
    new IntersectionObserver(([entry]) => visiblePart(entry), { threshold: [0, 0.12] }).observe(cover);
  } else {
    const checkPosition = () => {
      const box = cover.getBoundingClientRect();
      const visible = Math.min(innerHeight, box.bottom) - Math.max(0, box.top);
      visiblePart({ isIntersecting: visible > 0, intersectionRatio: visible / Math.max(1, box.height) });
    };
    window.addEventListener('resize', checkPosition);
    window.addEventListener('scroll', checkPosition, { passive: true });
    checkPosition();
  }
  window.addEventListener('pageshow', updateClock);
  updateClock();
  // Expand one question at a time, keeping the chosen one above the fold.
  const panels = list('.panel'),
    picks = list('.pick');
  picks[0].setAttribute('aria-disabled', 'true');
  function reveal(i) {
    if (panels[i].classList.contains('chosen')) return;
    const gallery = $('.gallery');
    gallery.classList.add('interacted');
    if (gallery.offsetWidth <= 635 && gallery.getBoundingClientRect().top < mast.offsetHeight - 16) {
      const panelTop =
        gallery.getBoundingClientRect().top +
        i * panels.find((p) => !p.classList.contains('chosen')).offsetHeight;
      if (panelTop < mast.offsetHeight)
        window.scrollBy({
          top: panelTop - mast.offsetHeight,
          behavior: reduce.matches ? 'instant' : 'smooth',
        });
    }
    panels.forEach((p, j) => {
      p.classList.toggle('chosen', i === j);
      picks[j].setAttribute('aria-expanded', String(i === j));
      picks[j].setAttribute('aria-disabled', String(i === j));
      p.querySelector('.answer').hidden = i !== j;
    });
  }
  picks.forEach((p, i) => {
    p.addEventListener('click', () => reveal(i));
    p.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? 3 : (i + (e.key === 'ArrowRight' ? 1 : 3)) % 4;
      reveal(next);
      picks[next].focus({ preventScroll: true });
    });
  });
  const night = $('.night'),
    upstairs = night.querySelector('.windowlight');
  let houseObserver;
  function watchHouse() {
    houseObserver?.disconnect();
    night.classList.remove('lit', 'waiting');
    if (reduce.matches || typeof IntersectionObserver !== 'function') return;
    night.classList.add('waiting');
    houseObserver = new IntersectionObserver(
      (entries, observer) => {
        if (observer !== houseObserver || reduce.matches) return;
        for (const entry of entries) {
          // Reset only off screen, so pausing or scrolling back a little won't flicker.
          if (entry.target === night && !entry.isIntersecting) {
            night.classList.replace('lit', 'waiting');
          } else if (entry.target === upstairs && entry.intersectionRatio >= 0.88) {
            night.classList.replace('waiting', 'lit');
          }
        }
      },
      { threshold: [0, 0.88] },
    );
    houseObserver.observe(night);
    houseObserver.observe(upstairs);
  }
  watchHouse();

  // No answers are recorded. Each choice links directly to the relevant guide.
  const pickup = $('.pickup'),
    responses = list('.response'),
    choices = list('.choices button');
  function swapDecision(choice) {
    const chosen = choice < 0 ? pickup : responses[choice];
    for (const panel of [pickup, ...responses]) panel.hidden = panel !== chosen;
    if (choice >= 0) chosen.querySelector('h2').focus({ preventScroll: true });
    const bounds = $('.turn').getBoundingClientRect();
    if (bounds.top < mast.offsetHeight || bounds.bottom > innerHeight) {
      const space = Math.max(14, (innerHeight - mast.offsetHeight - bounds.height) / 2);
      window.scrollBy({
        top: bounds.top - mast.offsetHeight - space,
        behavior: reduce.matches ? 'instant' : 'smooth',
      });
    }
    animateIfPossible(
      chosen,
      [
        { opacity: 0, transform: 'translateX(' + (choice === -1 ? '-' : '') + '12px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 245, easing: 'cubic-bezier(.18,.7,.25,1)' },
    );
  }
  choices.forEach((b, i) => b.addEventListener('click', () => swapDecision(i)));
  responses.forEach((r, i) =>
    r.querySelector('.back').addEventListener('click', () => {
      swapDecision(-1);
      choices[i].focus({ preventScroll: true });
    }),
  );
})();
