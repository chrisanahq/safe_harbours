(() => {
  if (new URLSearchParams(location.search).has('preview')) return;
  for (const story of document.querySelectorAll('.story')) {
    const picker = story.querySelector('.picker');
    const tabs = [...picker.querySelectorAll('button')];
    const panels = story.querySelectorAll('.moment');
    function show(index) {
      tabs.forEach((tab, i) => {
        tab.setAttribute('aria-selected', String(i === index));
        tab.tabIndex = i === index ? 0 : -1;
        panels[i].toggleAttribute('inert', i !== index);
      });
    }
    tabs.forEach((tab, i) => {
      panels[i].setAttribute('role', 'tabpanel');
      panels[i].setAttribute('aria-labelledby', tab.id);
      tab.addEventListener('click', () => show(i));
      tab.addEventListener('keydown', (event) => {
        const next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[event.key];
        if (typeof next !== 'number') return;
        event.preventDefault();
        const index = (next + tabs.length) % tabs.length;
        show(index);
        tabs[index].focus();
      });
    });
    show(0);
    story.classList.add('ready');
    picker.hidden = false;
  }
})();
