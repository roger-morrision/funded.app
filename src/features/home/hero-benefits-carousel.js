// Phone layout shows 3 of the hero benefit cards at a time; this advances one
// page automatically, pauses while the person is swiping or scrolling it, and
// adds previous/next arrows plus one dot per page.
export function initializeHeroBenefitsCarousel() {
  const list = document.querySelector('.hero-benefit-tags');
  if (!list) return;
  const narrow = matchMedia('(max-width: 560px)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let visible = false, holdUntil = 0;
  const hold = () => { holdUntil = performance.now() + 6000; };
  for (const event of ['pointerdown', 'touchstart', 'wheel']) list.addEventListener(event, hold, {passive: true});
  new IntersectionObserver(entries => { visible = entries[0].isIntersecting; }).observe(list);
  setInterval(() => {
    if (!narrow.matches || reduced.matches || !visible || document.hidden || performance.now() < holdUntil) return;
    const max = list.scrollWidth - list.clientWidth;
    if (max <= 4) return;
    const next = list.scrollLeft + list.clientWidth;
    list.scrollTo({left: next >= max - 4 ? 0 : next, behavior: 'smooth'});
  }, 4000);
  buildControls(list, narrow, hold);
}

function buildControls(list, narrow, hold) {
  const nav = document.createElement('div');
  nav.className = 'hero-benefits-nav';
  nav.hidden = true;
  const arrow = (label, text, direction) => {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'hero-benefits-arrow'; button.textContent = text;
    button.setAttribute('aria-label', label);
    button.addEventListener('click', () => { hold(); goToPage(page() + direction); });
    return button;
  };
  const prev = arrow('Previous benefits', '‹', -1), next = arrow('Next benefits', '›', 1);
  const dots = document.createElement('div');
  dots.className = 'hero-benefits-dots';
  nav.append(prev, dots, next);
  const slot = list.nextElementSibling;
  if (slot?.classList.contains('hero-benefits-control-slot')) slot.append(nav);
  else list.after(nav);
  const pageWidth = () => list.clientWidth;
  const pages = () => Math.max(1, Math.round(list.scrollWidth / Math.max(1, pageWidth())));
  const page = () => Math.min(pages() - 1, Math.round(list.scrollLeft / Math.max(1, pageWidth())));
  function goToPage(index) {
    const target = Math.max(0, Math.min(pages() - 1, index));
    list.scrollTo({left: Math.min(target * pageWidth(), list.scrollWidth - list.clientWidth), behavior: 'smooth'});
  }
  function update() {
    const count = pages();
    nav.hidden = !narrow.matches || count < 2;
    if (nav.hidden) return;
    if (dots.children.length !== count) {
      dots.replaceChildren(...Array.from({length: count}, (_, index) => {
        const dot = document.createElement('button');
        dot.type = 'button'; dot.className = 'hero-benefits-dot';
        dot.setAttribute('aria-label', `Show benefits page ${index + 1} of ${count}`);
        dot.addEventListener('click', () => { hold(); goToPage(index); });
        return dot;
      }));
    }
    const current = page();
    [...dots.children].forEach((dot, index) => dot.setAttribute('aria-current', index === current ? 'true' : 'false'));
    prev.disabled = current === 0;
    next.disabled = current >= count - 1;
  }
  list.addEventListener('scroll', update, {passive: true});
  new ResizeObserver(update).observe(list);
  narrow.addEventListener('change', update);
  update();
}
