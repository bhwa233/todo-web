(() => {
  // Match the storage key and default used by the site's next-themes provider.
  const media = matchMedia('(prefers-color-scheme: dark)');
  function apply(theme) {
    const selected = theme === 'light' || theme === 'system' ? theme : 'dark';
    document.documentElement.classList.toggle('dark', selected === 'dark' || selected === 'system' && media.matches);
    for (const choice of document.querySelectorAll('[data-theme]')) {
      choice.setAttribute('aria-pressed', String(choice.dataset.theme === selected));
    }
  }
  function load() {
    let theme;
    try { theme = localStorage.getItem('theme'); } catch {}
    apply(theme);
  }
  load();
  media.addEventListener('change', load);
  addEventListener('storage', event => { if (event.key === 'theme') load(); });
  document.addEventListener('DOMContentLoaded', () => {
    load();
    for (const choice of document.querySelectorAll('[data-theme]')) {
      choice.addEventListener('click', () => {
        const theme = choice.dataset.theme;
        try { localStorage.setItem('theme', theme); } catch {}
        apply(theme);
        choice.closest('details').open = false;
      });
    }
  }, { once: true });
})();
