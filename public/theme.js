/* Preferência visual neste navegador. Nunca contém dados da agenda. */
(() => {
  const key = 'agenda-barbearia.aparencia';
  const root = document.documentElement;
  function apply(value) {
    const theme = value === 'classic' ? 'classic' : 'current';
    if (theme === 'classic') root.dataset.theme = 'classic';
    else delete root.dataset.theme;
    return theme;
  }
  let saved;
  try { saved = localStorage.getItem(key); } catch { /* armazenamento opcional */ }
  let current = apply(saved);
  document.addEventListener('DOMContentLoaded', () => {
    const picker = document.getElementById('theme-choice');
    if (!picker) return;
    const choices = [...picker.querySelectorAll('input[type=radio]')];
    function sync() { for (const choice of choices) choice.checked = choice.value === current; }
    sync();
    picker.hidden = false;
    picker.addEventListener('change', event => {
      if (!choices.includes(event.target) || !event.target.checked) return;
      current = apply(event.target.value);
      try { localStorage.setItem(key, current); } catch { /* mantém a opção nesta página */ }
    });
  });
})();
