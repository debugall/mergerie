'use strict';
/* Réglages → Général : la jauge d'occupation disque et « Nettoyer maintenant ». */
/* Une taille lisible : les octets ne parlent à personne au-delà du kilo. */
function tailleLisible(o) {
  const n = Number(o) || 0;
  if (n < 1024) return `${n} o`;
  const u = ['Ko', 'Mo', 'Go', 'To'];
  let v = n / 1024; let i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
}
async function mesurerDisque(force) {
  const box = $('#diskUsage');
  if (!box) return;
  box.hidden = false;
  box.innerHTML = `<p class="muted">${esc(tr('settings.disk.measuring'))}</p>`;
  try {
    const d = await api(`/stats/disk${force ? '?force=1' : ''}`);
    const total = d.total || 1;
    box.innerHTML = `<table class="disk-table"><tbody>${(d.categories || []).map((c) => `<tr>
        <td>${esc(tr(`settings.disk.cat.${c.key}`))}</td>
        <td class="disk-size">${esc(tailleLisible(c.octets))}</td>
        <td class="disk-files muted">${esc(tr('settings.disk.files', { n: c.fichiers, count: c.fichiers }))}</td>
        <td class="disk-bar"><span style="width:${Math.max(1, Math.round((c.octets / total) * 100))}%"></span></td>
      </tr>`).join('')}</tbody>
      <tfoot><tr><td>${esc(tr('settings.disk.total'))}</td><td class="disk-size">${esc(tailleLisible(d.total))}</td><td colspan="2" class="muted">${esc(d.data_dir || '')}</td></tr></tfoot></table>`;
  } catch (e) { box.innerHTML = errorBox(explainError(e.message)); }
}
onEl($('#btnDiskMeasure'), 'click', () => mesurerDisque(true));
onEl($('#btnRetentionRun'), 'click', async () => {
  const b = $('#btnRetentionRun');
  const note = $('#retentionBilan');
  // Purge irréversible (rapports, diffs, dossiers de travail…) : un clic direct sur un bouton
  // de réglages, sans le moindre rappel de ce qu'il efface, méritait la même confirmation que
  // les autres gestes destructifs (merge, suppression, reset).
  if (!await confirmDialog({ text: tr('confirm.retention-run'), confirmLabel: tr('settings.disk.clean') })) return;
  try {
    const r = await busy(b, () => api('/retention/run', { method: 'POST' }));
    const bl = r.bilan || {};
    const morceaux = [];
    if (bl.retention) morceaux.push(tr('settings.disk.bilan.jobs', { n: bl.retention.job, count: bl.retention.job, logs: bl.retention.job_log }));
    if (bl.mrs) morceaux.push(tr('settings.disk.bilan.mrs', { n: bl.mrs.mrs, count: bl.mrs.mrs }));
    if (bl.gc) morceaux.push(tr('settings.disk.bilan.gc', { n: bl.gc, count: bl.gc }));
    note.textContent = morceaux.length ? morceaux.join(' · ') : tr('settings.disk.bilan.rien');
    note.hidden = false;
    if (!$('#diskUsage').hidden) mesurerDisque(true);
  } catch (e) { toast(explainError(e.message), true); }
});

/* LES LENTEURS ET LES GESTES RÉPÉTÉS (`/api/mesures`, relevés par `transverse/mesure.js`). Une action se nomme par
   ce qui est écrit dans la page : une clé de libellé est traduite ici, le reste est montré tel quel — c'est un
   repère pour qui corrige, pas une phrase. */
function mesureEcran(e) {
  // Le LIBELLÉ de l'onglet, pas tout son texte : le bouton porte aussi ses compteurs (« Reviews196 »).
  const libelle = $(`nav button[data-tab="${CSS.escape(e)}"] [data-i18n]`);
  return (libelle && libelle.textContent.trim()) || e;
}
function mesureAction(a) {
  return a.startsWith('i18n:') ? tr(a.slice(5)) : a;
}
function mesureDuree(ms) {
  return ms >= 1000 ? `${(ms / 1000).toLocaleString(I18Nrt.currentLocale(), { maximumFractionDigits: 1 })} s` : `${ms} ms`;
}
async function voirMesures({ vider = true } = {}) {
  const box = $('#mesuresVue');
  if (!box) return;
  // Ce que le navigateur n'a pas encore envoyé part d'abord : on lit aussi la minute en cours.
  if (vider) document.dispatchEvent(new CustomEvent('mergerie:mesures-vider'));
  box.hidden = false;
  box.innerHTML = `<p class="muted">${esc(tr('settings.disk.measuring'))}</p>`;
  let d;
  try { d = await api('/mesures?jours=7'); } catch (e) { box.innerHTML = `<p class="err">${esc(explainError(e.message))}</p>`; return; }
  $('#btnMesuresEffacer').hidden = !d.gestes;
  if (!d.gestes) { box.innerHTML = `<p class="muted" data-mesures-vide>${esc(tr('settings.mesures.vide'))}</p>`; return; }
  const nombre = (x) => Number(x).toLocaleString(I18Nrt.currentLocale(), { maximumFractionDigits: 1 });
  const ligneLente = (r) => `<tr data-mesure-lente="${esc(r.action)}">
      <td>${esc(mesureEcran(r.ecran))}</td><td><code>${esc(mesureAction(r.action))}</code></td>
      <td class="disk-size${r.moyenne_ms >= d.seuil_lent_ms ? ' mesure-lente' : ''}">${esc(mesureDuree(r.moyenne_ms))}</td>
      <td class="disk-size muted">${r.max_ms >= d.plafond_ms ? '≥ ' : ''}${esc(mesureDuree(r.max_ms))}</td><td class="disk-size muted">${esc(nombre(r.n))}</td>
      <td class="muted">${r.appel ? `<code>${esc(r.appel)}</code> ${esc(mesureDuree(r.appel_ms))}` : ''}</td></tr>`;
  const ligneRepetee = (r) => `<tr data-mesure-repetee="${esc(r.action)}">
      <td>${esc(mesureEcran(r.ecran))}</td><td><code>${esc(mesureAction(r.action))}</code></td>
      <td class="disk-size">${esc(nombre(r.par_jour))}</td><td class="disk-size muted">${esc(nombre(r.clics))}</td><td class="disk-size muted">${esc(nombre(r.n))}</td></tr>`;
  const tete = (...cles) => `<thead><tr>${cles.map((c, i) => `<th${i > 1 && c !== 'settings.mesures.col.appel' ? ' class="disk-size"' : ''}>${esc(tr(c))}</th>`).join('')}</tr></thead>`;
  box.innerHTML = `<p class="field-note" data-mesures-total>${esc(tr('settings.mesures.total', { n: d.gestes, count: d.gestes, jours: d.jours_mesures, lents: d.gestes_lents }))}</p>
    <h4>${esc(tr('settings.mesures.lents'))}</h4>
    ${d.lents.length ? `<table class="disk-table mesures-table">${tete('settings.mesures.col.ecran', 'settings.mesures.col.action', 'settings.mesures.col.moyenne', 'settings.mesures.col.pire', 'settings.mesures.col.fois', 'settings.mesures.col.appel')}<tbody>${d.lents.map(ligneLente).join('')}</tbody></table>` : `<p class="muted">${esc(tr('settings.mesures.lents.rien'))}</p>`}
    <h4>${esc(tr('settings.mesures.repetes'))}</h4>
    ${d.repetes.length ? `<table class="disk-table mesures-table">${tete('settings.mesures.col.ecran', 'settings.mesures.col.action', 'settings.mesures.col.par-jour', 'settings.mesures.col.clics', 'settings.mesures.col.fois')}<tbody>${d.repetes.map(ligneRepetee).join('')}</tbody></table>` : `<p class="muted">${esc(tr('settings.mesures.repetes.rien'))}</p>`}`;
}
onEl($('#btnMesuresVoir'), 'click', () => voirMesures());
onEl($('#btnMesuresEffacer'), 'click', async () => {
  if (!await confirmDialog({ text: tr('settings.mesures.effacer.confirm'), confirmLabel: tr('settings.mesures.effacer') })) return;
  try {
    document.dispatchEvent(new CustomEvent('mergerie:mesures-oublier'));
    await api('/mesures', { method: 'DELETE' });
    await voirMesures({ vider: false });
  } catch (e) { toast(explainError(e.message), true); }
});
