/* Съели сумели — theme.js
   Светлая тема по умолчанию, тёмная — по кнопке. Выбор запоминается в localStorage.
   Начальная тема ставится ещё в <head> (до отрисовки), чтобы не было вспышки. */
(() => {
  'use strict';

  const KEY = 'syeli-theme';
  const root = document.documentElement;
  const schemeMeta = document.querySelector('meta[name="color-scheme"]');
  const themeColorMeta = document.querySelector('meta[name="theme-color"]');
  const toggles = Array.from(document.querySelectorAll('[data-theme-toggle]'));

  const currentTheme = () => (root.dataset.theme === 'dark' ? 'dark' : 'light');

  function applyTheme(theme) {
    root.dataset.theme = theme;
    if (schemeMeta) schemeMeta.content = theme === 'dark' ? 'dark' : 'only light';
    if (themeColorMeta) themeColorMeta.content = theme === 'dark' ? '#17100F' : '#5B1820';
    toggles.forEach((btn) => {
      const isDark = theme === 'dark';
      btn.setAttribute('aria-pressed', String(isDark));
      btn.setAttribute('aria-label', isDark ? 'Светлая тема' : 'Тёмная тема');
      btn.setAttribute('title', isDark ? 'Включить светлую тему' : 'Включить тёмную тему');
    });
  }

  toggles.forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = currentTheme() === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      try { localStorage.setItem(KEY, next); } catch (e) { /* localStorage недоступен — тема просто не запомнится */ }
    });
  });

  // Если пользователь переключил тему в другой вкладке — подхватываем.
  window.addEventListener('storage', (event) => {
    if (event.key === KEY) applyTheme(event.newValue === 'dark' ? 'dark' : 'light');
  });

  applyTheme(currentTheme());
})();
