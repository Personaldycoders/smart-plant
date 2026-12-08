(function () {
  let preference = 'system';
  try { preference = localStorage.getItem('smart_plant_theme') || 'system'; } catch {}
  document.documentElement.dataset.theme = ['light', 'dark'].includes(preference)
    ? preference : window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
})();
