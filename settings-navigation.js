'use strict';

const settingsViews = [...document.querySelectorAll('[data-view]')];
const settingsLinks = [...document.querySelectorAll('[data-settings-link]')];
let shownSettingsView;

function renderSettingsView(focusHeading) {
  const requested = location.hash.slice(1);
  const view = settingsViews.find(panel => panel.dataset.view === requested) || settingsViews[0];
  if (view === shownSettingsView) return;
  shownSettingsView = view;
  for (const panel of settingsViews) panel.hidden = panel !== view;
  for (const link of settingsLinks) {
    if (link.dataset.settingsLink === view.dataset.view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (focusHeading) {
    window.scrollTo(0, 0);
    view.querySelector('h2')?.focus({preventScroll: true});
  }
}

function openSettingsView(view) {
  if (location.hash !== '#' + view) location.hash = view;
  renderSettingsView(true);
}

window.addEventListener('hashchange', () => renderSettingsView(true));
renderSettingsView(false);
