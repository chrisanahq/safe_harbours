(() => {
  const mast = document.querySelector('.mast');
  const directory = mast.querySelector('.directory');
  const toggle = mast.querySelector('.toggle');
  const groups = [...mast.querySelectorAll('.navgroup')];
  const toggles = mast.querySelectorAll('button[aria-controls=directory]');
  let target = null;
  function closeMenu(returnFocus = false) {
    const previous = target;
    target = null;
    mast.classList.remove('opened');
    directory.hidden = true;
    toggles.forEach((t) => t.setAttribute('aria-expanded', 'false'));
    toggle.setAttribute('aria-label', 'Open site menu');
    if (previous && returnFocus) previous.focus({ preventScroll: true });
    mast.dispatchEvent(new Event('menuchange'));
  }
  function sizeMenu() {
    mast.style.setProperty('--window-size', window.innerHeight - mast.getBoundingClientRect().top + 'px');
  }
  window.addEventListener('resize', sizeMenu);
  function openMenu(trigger) {
    sizeMenu();
    if (target === trigger) {
      closeMenu();
      return;
    }
    target = trigger;
    mast.classList.add('opened');
    mast.dispatchEvent(new Event('menuchange'));
    directory.hidden = false;
    toggles.forEach((t) => t.setAttribute('aria-expanded', String(trigger === t)));
    groups.forEach((g, i) => g.classList.toggle('spot', trigger.dataset.group === String(i)));
    directory.scrollTop = 0;
    toggle.setAttribute('aria-label', 'Close site menu');
  }
  toggles.forEach((t) => {
    t.addEventListener('click', (event) => {
      openMenu(t);
      if (target && event.detail === 0) groups[Number(t.dataset.group) || 0].querySelector('a').focus();
    });
    t.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (t !== target) openMenu(t);
        groups[Number(t.dataset.group) || 0].querySelector('a').focus();
      }
    });
  });
  mast.querySelector('.fold').addEventListener('click', () => closeMenu(true));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && target) closeMenu(true);
  });
  document.addEventListener('click', (e) => {
    if (target && (!mast.contains(e.target) || e.target.closest('a'))) closeMenu();
  });
  mast.addEventListener('focusout', (event) => {
    if (target && event.relatedTarget && !mast.contains(event.relatedTarget)) closeMenu();
  });
  function scrollState() {
    mast.classList.toggle('moved', window.scrollY > 22);
    if (target) sizeMenu();
  }
  window.addEventListener('scroll', scrollState, { passive: true });
  scrollState();

  // If an editor chooses longer labels, collapse the menu before links collide.
  const links = mast.querySelector('.navlinks');
  function fitNavigation() {
    mast.classList.remove('compact');
    if (mast.scrollWidth > mast.clientWidth || links.scrollWidth > links.clientWidth)
      mast.classList.add('compact');
  }
  document.fonts?.ready.then(fitNavigation);
  window.addEventListener('resize', fitNavigation);
  fitNavigation();
})();
