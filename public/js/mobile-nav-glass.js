(() => {
  'use strict';

  const nav = document.getElementById('navlinks');
  if (!nav) return;

  function updateActiveGlass() {
    const activeButton = nav.querySelector('button.active:not(.hidden)');
    if (!activeButton) return;

    const navBounds = nav.getBoundingClientRect();
    const buttonBounds = activeButton.getBoundingClientRect();

    nav.style.setProperty('--nav-active-left', `${buttonBounds.left - navBounds.left - nav.clientLeft}px`);
    nav.style.setProperty('--nav-active-top', `${buttonBounds.top - navBounds.top - nav.clientTop}px`);
    nav.style.setProperty('--nav-active-width', `${buttonBounds.width}px`);
    nav.style.setProperty('--nav-active-height', `${buttonBounds.height}px`);
  }

  nav.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('button[data-page]')) {
      requestAnimationFrame(updateActiveGlass);
    }
  });

  new MutationObserver(updateActiveGlass).observe(nav, {
    attributes: true,
    attributeFilter: ['class', 'hidden'],
    subtree: true
  });

  window.addEventListener('resize', updateActiveGlass, { passive: true });
  window.addEventListener('pageshow', updateActiveGlass);
  updateActiveGlass();
})();
