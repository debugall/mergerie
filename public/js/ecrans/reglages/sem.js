'use strict';
/* La carte des entités (sem) : « Tester » le chemin tapé, sans l'enregistrer. */
document.addEventListener('click', async (e) => {
  const btn = e.target.closest && e.target.closest('#semTest');
  if (!btn) return;
  const out = $('#semTestResult');
  const champ = $('#configForm') ? $('#configForm').elements.sem_bin : null;
  const bin = champ ? champ.value : ($('[name="sem_bin"]') || {}).value;
  out.hidden = false;
  out.textContent = '…';
  try {
    const d = await busy(btn, () => api('/config/sem-test', { method: 'POST', body: { bin: bin || '' } }));
    out.textContent = d.ok ? tr('settings.sem.ok', { version: d.version }) : d.error;
    out.classList.toggle('reglages-sem-ko', !d.ok);
  } catch (err) {
    out.textContent = err.message;
    out.classList.add('reglages-sem-ko');
  }
});

/* Clone partiel + sem : la carte ne sera pas calculée. Dit dès que les deux cases sont cochées. */
function majAvertSem() {
  const avert = $('#semBlobless');
  if (!avert) return;
  const coche = (n) => { const el = document.querySelector(`input[form="configForm"][name="${n}"]`); return !!(el && el.checked); };
  avert.hidden = !(coche('sem_enabled') && coche('clone_blobless'));
}
document.addEventListener('change', (e) => {
  if (e.target && ['sem_enabled', 'clone_blobless'].includes(e.target.name)) majAvertSem();
});
