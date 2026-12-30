'use strict';
/* LES POINTS D'UN PLAN : les valider un à un, les lancer, les traiter, y joindre un résultat.
 *
 * Sous le graphe (`plan-graphe.js`), le détail du point choisi et ses gestes :
 * - VALIDER : le point est figé — son texte et ses prérequis ne bougeront plus, quoi que l'IA rende à un suivi, une
 *   relance ou une relecture ; il faut que ses prérequis le soient. DÉVALIDER le rend à l'IA ;
 * - LANCER : la fenêtre de session, pré-remplie de ce que le plan dit du point ; la session créée s'affiche ici,
 *   avec sa MR ;
 * - TRAITÉ : à la main, et réversible. Rien ne change dans Jira ;
 * - UN RÉSULTAT : écrit ou déposé (une étude n'a pas de session). Le prochain suivi le donne à l'IA, avec ce qui
 *   est sorti de la dernière session du point ;
 * - un ticket À CRÉER se relie après coup à un ticket Jira qui existe.
 *
 * Choisir un point ne redessine que cette zone : ce qu'on tape dans le suivi, plus bas, reste. */
let planSelection = null;   // la référence du point montré en détail
let planFiltrePoints = '';
let planPointsVus = '';     // les points tels que dessinés : une relecture identique ne redessine rien

const planPointEtat = (x) => `<span class="plan-point-etat is-${esc(x.state)}">${x.state === 'done' ? svgIco('check') : ''}${esc(tr(`jira.plan.item.state.${x.state}`))}</span>`;
const planPointFige = (v, ref) => { const y = (v.items || []).find((i) => i.ref === ref); return !!y && y.state !== 'proposed'; };

function planPointSessionsHtml(x) {
  if (!(x.sessions || []).length) return '';
  return `<div class="plan-point-bloc"><h6>${esc(tr('jira.plan.point.sessions'))}</h6>${x.sessions.map((s) => {
    const mrs = (s.mrs || []).map((m) => `<a class="jira-chip" href="${esc(safeUrl(m.url))}" target="_blank" rel="noopener noreferrer">${svgIco('merge')}${esc(`${m.project} !${m.iid || ''}`)}${m.merged ? ` · ${esc(tr('jira.plan.item.merged'))}` : ''}</a>`).join(' ');
    return `<div class="plan-point-ligne" data-point-session="${esc(`${s.kind}|${s.id}`)}">
        <a href="#/sessions/${s.kind === 'task' ? 'code' : 'local'}/${s.id}">${svgIco(s.kind === 'task' ? 'bot' : 'folder')}${esc(s.label || `#${s.id}`)}</a>
        <span class="chantier-raison">${esc((TASK_STATUS[s.status] || { label: s.status }).label)}</span> ${mrs}</div>`;
  }).join('')}</div>`;
}

function planPointResultatsHtml(v, x, fige) {
  const liste = (x.results || []).map((r) => `<div class="plan-point-resultat" data-point-res="${r.id}">
      <div class="plan-point-resultat-tete"><span class="muted">${esc([r.author, fmtDate(r.created_at)].filter(Boolean).join(' · '))}</span><span class="spacer"></span>
        <button type="button" class="btn btn-icon btn-sm btn-ghost" data-point-res-del="${r.id}" title="${esc(tr('ui.delete'))}" aria-label="${esc(tr('ui.delete'))}">${svgIco('trash')}</button></div>
      ${r.body ? `<div class="plan-point-resultat-texte">${esc(r.body)}</div>` : ''}
      ${r.file_name ? `<a class="jira-chip" href="/api/jira/plans/${v.id}/results/${r.id}/file" target="_blank" rel="noopener noreferrer">${svgIco('clip')}${esc(r.file_name)}</a>` : ''}
    </div>`).join('');
  const ajout = fige ? `<form class="plan-point-resultat-form" data-point-res-form="${esc(x.ref)}">
      <textarea name="body" rows="2" maxlength="20000" placeholder="${esc(tr('jira.plan.point.resultat-ph'))}" aria-label="${esc(tr('jira.plan.point.resultat-ph'))}"></textarea>
      <div class="plan-point-actions">
        <input type="file" name="file" accept="${esc(PJ_ACCEPT_PLAN)}" aria-label="${esc(tr('jira.plan.point.resultat-fichier'))}" />
        <span class="spacer"></span>
        <button type="submit" class="btn btn-sm">${svgIco('clip')}${esc(tr('jira.plan.point.resultat-joindre'))}</button>
      </div>
    </form>` : '';
  if (!liste && !ajout) return '';
  return `<div class="plan-point-bloc"><h6>${esc(tr('jira.plan.point.resultats'))}</h6>
      <p class="muted plan-point-aide">${esc(tr('jira.plan.point.resultat-aide'))}</p>${liste}${ajout}</div>`;
}

function planPointLienHtml(x) {
  if (!x.new) return '';
  if (x.jira) {
    return `<div class="plan-point-ligne">${svgIco('link')}<span>${esc(tr('jira.plan.point.relie'))}</span>
        ${x.jira.url ? `<a href="${esc(safeUrl(x.jira.url))}" target="_blank" rel="noopener noreferrer">${esc(x.jira.key)}</a>` : `<strong>${esc(x.jira.key)}</strong>`}
        <span>${esc(x.jira.summary || '')}</span><span class="spacer"></span>
        <button type="button" class="btn btn-sm btn-ghost" data-point-delier="${esc(x.ref)}">${esc(tr('jira.plan.point.delier'))}</button></div>`;
  }
  return `<form class="plan-point-ligne" data-point-lier="${esc(x.ref)}">${svgIco('link')}
      <input type="text" name="key" maxlength="40" placeholder="${esc(tr('jira.plan.point.relier-ph'))}" aria-label="${esc(tr('jira.plan.point.relier-ph'))}" />
      <button type="submit" class="btn btn-sm" title="${esc(tr('jira.plan.point.relier-titre'))}">${esc(tr('jira.plan.point.relier'))}</button></form>`;
}

function planPointDetailHtml(v, x, enCours) {
  const off = enCours ? ' disabled' : '';
  const manquent = (x.after || []).filter((k) => !planPointFige(v, k));
  const dependants = (v.items || []).filter((y) => (y.after || []).includes(x.ref) && y.state !== 'proposed').map((y) => y.ref);
  const bouton = (etat, cle, { primaire = false, bloque = '' } = {}) => `<button type="button" class="btn btn-sm${primaire ? ' btn-primary' : ''}" data-point-state="${esc(`${x.ref}|${etat}`)}"${
    off || (bloque ? ' disabled' : '')}${bloque ? ` title="${esc(bloque)}"` : ''}>${esc(tr(cle))}</button>`;
  const gestes = x.jira_done ? `<span class="muted plan-point-aide">${esc(tr('jira.plan.point.jira-done'))}</span>` : x.state === 'proposed'
    ? bouton('validated', 'jira.plan.point.valider', { primaire: true, bloque: manquent.length ? tr('jira.plan.point.valider-bloque', { keys: manquent.join(', ') }) : '' })
    : x.state === 'validated'
      ? bouton('done', 'jira.plan.point.traiter', { primaire: true })
        + bouton('proposed', 'jira.plan.point.devalider', { bloque: dependants.length ? tr('jira.plan.point.devalider-bloque', { keys: dependants.join(', ') }) : '' })
      : bouton('validated', 'jira.plan.point.rouvrir');
  // Un ticket déjà terminé hors de l'ordre : on le voit, on n'y fait rien (ni session, ni résultat).
  const fige = x.state !== 'proposed' && !x.outside;
  const lancer = fige ? `<button type="button" class="btn btn-sm" data-point-lancer="${esc(`${x.ref}|code`)}" title="${esc(tr('jira.plan.point.lancer-titre'))}">${svgIco('play')}${esc(tr('jira.plan.point.lancer'))}</button>
      <button type="button" class="btn btn-sm" data-point-lancer="${esc(`${x.ref}|local`)}" title="${esc(tr('jira.plan.point.lancer-titre'))}">${svgIco('folder')}${esc(tr('jira.plan.point.lancer-local'))}</button>` : '';
  const cle = x.new ? `<span class="jira-chip jira-plan-new">${esc(tr('jira.plan.new-badge'))}</span> ${esc(x.ref)}`
    : `<button type="button" class="lien-reglage" data-spec-open="${esc(x.ref)}">${esc(x.ref)}</button>${x.url ? ` <a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener noreferrer" title="${esc(tr('jira.plan.open-jira'))}" aria-label="${esc(tr('jira.plan.open-jira'))}">↗</a>` : ''}`;
  const rang = x.outside ? 0 : (v.items || []).findIndex((y) => y.ref === x.ref) + 1;
  const copier = x.new ? `<button type="button" class="btn btn-sm" data-plan-copy="${esc(x.ref)}">${svgIco('copy')}${esc(tr('jira.plan.btn.copy'))}</button>` : '';
  const apres = (x.after || []).length
    ? `<div class="plan-point-ligne"><span class="muted">${esc(tr('jira.plan.point.apres'))}</span>${x.after.map((k) => `<button type="button" class="lien-reglage" data-point="${esc(k)}">${esc(k)}</button>`).join(' ')}</div>`
    : `<div class="plan-point-ligne muted">${esc(tr('jira.plan.point.sans-prerequis'))}</div>`;
  return `<div class="jira-card plan-point-detail" id="jiraPlanPointDetail" data-point-detail="${esc(x.ref)}">
      <div class="plan-point-tete">${rang ? `<span class="muted">${rang}.</span>` : ''}<strong>${cle}</strong><span class="plan-point-titre">${esc(x.title || '')}</span>
        ${x.status ? `<span class="jira-plan-state is-${esc(x.status_category || 'new')}">${esc(x.status)}</span>` : ''}<span class="spacer"></span>${copier}${planPointEtat(x)}</div>
      ${fige && x.state_by ? `<div class="muted plan-point-aide">${esc(tr('jira.plan.point.fige-par', { by: x.state_by, at: fmtDate(x.state_at) }))}</div>` : ''}
      ${x.why ? `<div class="plan-point-ligne"><span class="muted">${esc(tr('jira.plan.col.why'))}</span><span>${esc(x.why)}</span></div>` : ''}
      ${x.outside ? `<div class="plan-point-ligne muted">${esc(tr('jira.plan.point.hors-ordre'))}</div>` : apres}
      ${x.markdown ? `<div class="md-body">${mdToHtml(x.markdown)}</div>` : ''}
      ${x.complement ? `<div class="plan-point-bloc"><h6>${esc(tr('jira.plan.point.complement'))}</h6>${planComplementHtml(v, x.ref, x.complement, false)}</div>` : ''}
      ${planPointLienHtml(x)}
      <div class="plan-point-actions">${gestes}<span class="spacer"></span>${lancer}</div>
      ${planPointSessionsHtml(x)}
      ${planPointResultatsHtml(v, x, fige)}
    </div>`;
}

/* La zone des points : le compte par état, le filtre, le graphe, le détail du point choisi. */
function planPointsHtml(v, enCours) {
  const items = v.items || [];
  if (!items.length) return '';
  if (!items.some((x) => x.ref === planSelection)) planSelection = null;
  const c = v.item_counts || { proposed: 0, validated: 0, done: 0 };
  const choisi = items.find((x) => x.ref === planSelection);
  return `<div class="plan-points-tete">
      <span class="plan-points-compte">${['done', 'validated', 'proposed'].map((k) => `<span class="plan-point-etat is-${k}">${k === 'done' ? svgIco('check') : ''}${c[k] || 0} ${esc(tr(`jira.plan.item.state.${k}`))}</span>`).join('')}</span>
      <span class="spacer"></span>
      ${items.length > 6 ? `<input type="search" id="jiraPlanPointsFiltre" value="${esc(planFiltrePoints)}" placeholder="${esc(tr('jira.plan.point.filtre'))}" aria-label="${esc(tr('jira.plan.point.filtre'))}" />` : ''}
    </div>
    ${planGrapheHtml(v, planSelection)}
    ${choisi ? planPointDetailHtml(v, choisi, enCours) : `<p class="muted plan-point-aide" id="jiraPlanPointDetail">${esc(tr('jira.plan.point.choisir'))}</p>`}`;
}
function planAppliquerFiltrePoints() {
  const q = planFiltrePoints.trim().toLowerCase();
  for (const n of $$('#jiraPlanPoints .plan-noeud')) n.classList.toggle('is-hors-filtre', !!q && !n.dataset.cherche.includes(q));
}
function rendrePointsPlan() {
  const box = $('#jiraPlanPoints');
  const v = PLAN.courant;
  if (!box || !v) return;
  box.innerHTML = planPointsHtml(v, v.status === 'running' || v.status === 'needs_input');
  planPointsVus = JSON.stringify(v.items || []);
  planAppliquerFiltrePoints();
}
function planChoisirPoint(ref) {
  planSelection = planSelection === ref ? null : ref;
  rendrePointsPlan();
  const noeud = $(`#jiraPlanPoints .plan-noeud[data-point="${CSS.escape(ref)}"]`);
  if (noeud && planSelection) noeud.focus({ preventScroll: true });
}
const planApresPoint = (v) => { PLAN.courant = v; rendrePointsPlan(); };
const planFichierEnPiece = (f) => new Promise((ok, ko) => {
  const r = new FileReader();
  r.onload = () => ok({ name: f.name, data: r.result });
  r.onerror = () => ko(new Error(tr('jira.plan.point.resultat-illisible')));
  r.readAsDataURL(f);
});

document.addEventListener('input', (e) => {
  if (e.target.id !== 'jiraPlanPointsFiltre') return;
  planFiltrePoints = e.target.value;
  planAppliquerFiltrePoints();
});
document.addEventListener('click', async (e) => {
  if (!e.target.closest || !e.target.closest('#jiraPlanResult')) return;
  const v = PLAN.courant; if (!v) return;
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  try {
    if (d.point) { planChoisirPoint(d.point); return; }
    if (d.pointState) {
      const [ref, state] = d.pointState.split('|');
      planApresPoint(await busy(b, () => api(`/jira/plans/${v.id}/items/${encodeURIComponent(ref)}/state`, { method: 'POST', body: { state } })));
      return;
    }
    if (d.pointDelier) {
      planApresPoint(await busy(b, () => api(`/jira/plans/${v.id}/items/${encodeURIComponent(d.pointDelier)}/link`, { method: 'POST', body: { key: '' } })));
      return;
    }
    if (d.pointResDel) {
      if (!await confirmDialog({ text: tr('jira.plan.point.resultat-confirm'), confirmLabel: tr('ui.delete') })) return;
      planApresPoint(await api(`/jira/plans/${v.id}/results/${d.pointResDel}`, { method: 'DELETE' }));
      return;
    }
    if (d.pointLancer) {
      const [ref, kind] = d.pointLancer.split('|');
      const brief = await busy(b, () => api(`/jira/plans/${v.id}/items/${encodeURIComponent(ref)}/brief`));
      const w = PLAN.chantier || {};
      // La fenêtre de session habituelle : on y choisit dépôts et branches, on relit le texte, on lance soi-même.
      await nouvelleSessionDansChantier(w.uid, w.name, kind, null, { locaux: chantierPage ? chantierPage.local_dirs : [], point: { plan_id: v.id, ref: brief.ref, prompt: brief.prompt, label: brief.label } });
    }
  } catch (err) { toast(explainError(err.message), true); }
});
document.addEventListener('submit', async (e) => {
  const f = e.target;
  if (!f.dataset || !(f.dataset.pointLier || f.dataset.pointResForm) || !PLAN.courant) return;
  e.preventDefault();
  const v = PLAN.courant;
  const btn = f.querySelector('button[type="submit"]');
  try {
    if (f.dataset.pointLier) {
      const key = f.key.value.trim();
      if (!key) return;
      planApresPoint(await busy(btn, () => api(`/jira/plans/${v.id}/items/${encodeURIComponent(f.dataset.pointLier)}/link`, { method: 'POST', body: { key } })));
      return;
    }
    const fichier = f.file.files[0];
    const body = { body: f.body.value, file: fichier ? await planFichierEnPiece(fichier) : null };
    if (!body.body.trim() && !body.file) return;
    planApresPoint(await busy(btn, () => api(`/jira/plans/${v.id}/items/${encodeURIComponent(f.dataset.pointResForm)}/results`, { method: 'POST', body })));
    toast(tr('jira.plan.point.resultat-joint'));
  } catch (err) { toast(explainError(err.message), true); }
});
