// A short ordered list of sections. Re-evaluate at the reading line on jumps,
// scrolling and reflow (including images and fonts loading above the list).
export function followSections(sections: Element[], line: () => number, change: (index: number) => void) {
  let current = -1;
  let frame = 0;
  function update() {
    frame = 0;
    const top = line();
    const index = sections.findLastIndex(section => section.getBoundingClientRect().top <= top);
    if (index === current) return;
    current = index;
    change(index);
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(update);
  }
  const observer = new ResizeObserver(schedule);
  observer.observe(document.body);
  for (const section of sections) observer.observe(section);
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  update();
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
    window.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', schedule);
  };
}
