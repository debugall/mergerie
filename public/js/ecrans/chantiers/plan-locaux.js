'use strict';
/* Les DÉPÔTS LOCAUX qu'un plan de tickets fait lire en plus des dépôts clonés (« Ordonnancer ») : des projets d'un
   répertoire local de ce poste, choisis par deux listes à recherche. Le brouillon les porte (`b.locaux`,
   `[{ root_id, name }]`) ; ceux du chantier y sont déjà à l'ouverture. */

let planLocalRacine = '';
function planLocauxHtml(b) {
  const nomRacine = (id) => { const r = localRoots.find((x) => x.id === id); return r ? (r.label || r.path) : tr('chantier.locaux.absent'); };
  const lignes = (b.locaux || []).map((d, i) => `<li><span class="jira-spec-url">${svgIco('folder')} ${esc(d.name)}</span> <span class="muted">${esc(nomRacine(d.root_id))}</span>
      <button type="button" class="btn btn-sm" data-plan-local-del="${i}" title="${esc(tr('ui.delete'))}">×</button></li>`).join('');
  const racine = localRoots.find((r) => String(r.id) === String(planLocalRacine)) || localRoots[0];
  planLocalRacine = racine ? String(racine.id) : '';
  const ajout = racine ? `<div class="jira-spec-add" id="jiraPlanLocalForm">
      <span id="jiraPlanLocalRacineBox">${comboHtml('plan-local-racine', { value: racine.id, label: rootLabel(racine), ph: tr('git.navigate.ph.root') })}</span>
      <span id="jiraPlanLocalProjetBox">${comboHtml('plan-local-projet', { value: '', label: '', ph: tr('local.dir-ph') })}</span>
      <button type="button" class="btn btn-sm" data-plan-local-add>${esc(tr('chantier.pages.ajouter'))}</button>
    </div>` : `<span class="field-note">${esc(tr('local.no-root'))}</span>`;
  return `<div class="jira-spec-field" id="jiraPlanLocaux">
      <span class="jira-spec-lbl">${esc(tr('jira.plan.lbl.locaux'))}</span>
      <span class="field-note">${esc(tr('jira.plan.locaux-aide'))}</span>
      <ul class="jira-spec-pages">${lignes}</ul>
      ${ajout}
    </div>`;
}
// Après chaque dessin du formulaire.
function planBrancherLocaux() {
  const rb = $('#jiraPlanLocalRacineBox'); const pb = $('#jiraPlanLocalProjetBox');
  if (!rb || !pb) return;
  wireCombo(rb, 'plan-local-racine', () => localRoots.map((r) => ({ value: r.id, label: rootLabel(r) })));
  wireCombo(pb, 'plan-local-projet', async () => (await localProjectsOf(planLocalRacine))
    .map((x) => ({ value: x.name, label: x.name, hint: x.git && x.branch ? `· ${x.branch}` : '' })));
  $('.plan-local-racine', rb).addEventListener('change', (e) => {
    planLocalRacine = e.target.value;
    const h = $('.plan-local-projet', pb); if (h) { h.value = ''; h.dataset.label = ''; }
    const champ = $('.cb-search', pb); if (champ) champ.value = '';
  });
}

document.addEventListener('click', (e) => {
  if (!PLAN.brouillon || !e.target.closest) return;
  const del = e.target.closest('[data-plan-local-del]');
  if (del) { lireFormPlan(); PLAN.brouillon.locaux.splice(Number(del.dataset.planLocalDel), 1); rendrePlan(); return; }
  if (!e.target.closest('[data-plan-local-add]')) return;
  const h = $('#jiraPlanLocalProjetBox .plan-local-projet');
  if (!h || !h.value) { toast(tr('chantier.locaux.choisir'), true); return; }
  lireFormPlan();
  const b = PLAN.brouillon; const rootId = Number(planLocalRacine);
  if (!b.locaux.some((d) => d.root_id === rootId && d.name === h.value)) b.locaux.push({ root_id: rootId, name: h.value });
  rendrePlan();
});
