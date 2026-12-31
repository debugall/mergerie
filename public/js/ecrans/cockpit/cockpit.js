'use strict';
/* LE COCKPIT : ce qui attend l'utilisateur, ce qui tourne, ce qui a abouti — les sessions de codage du jour
   et leur chaîne de validation. Un sous-onglet de Dev IA, relu toutes les trois secondes tant qu'il est affiché : c'est
   l'écran qu'on laisse ouvert pendant que les agents travaillent. Chaque ligne ouvre sa session ; la
   chaîne se lit (et se relance) comme sur la carte de Dev IA. */
// @expose loadCockpit
let cockpitDonnees = null;
let cockpitTimer = null;

function cockpitRaison(r) {
  if (r.quoi === 'base') return tr('cockpit.reason.base', { name: r.nom });
  if (r.quoi === 'branche') return r.cause ? tr('cockpit.reason.branch-diag', { name: r.nom, cause: tr(`task.chaine.diag.cause.${r.cause}`) }) : tr('cockpit.reason.branch', { name: r.nom });
  if (r.quoi === 'scenario') return tr('cockpit.reason.scenario', { detail: r.detail || '' });
  return tr('cockpit.reason.error', { name: r.nom || '', detail: r.detail || '' });
}
function cockpitActions(l, { pret = false } = {}) {
  // Une exploration ou une question libre qui attend : on y répond sur sa carte, rien à faire d'ici.
  if (l.kind === 'explore' || l.kind === 'ask') return '';
  const enCours = !!l.job || l.status === 'running';
  /* Hors dépôt : lancer et éditer comme sa carte ; la suppression reste sur la carte (elle distingue
     « supprimer » de « ranger » selon l'auteur, ce que le cockpit ne sait pas). */
  if (l.kind === 'local') {
    // Sa chaîne tourne sur sa session de validation : c'est là qu'on la relance ou qu'on la fait corriger.
    const val = l.validation_task_id ? `<button type="button" class="btn btn-sm" data-cockpit-open="${l.validation_task_id}" data-kind="code">${svgIco('external')} ${esc(tr('local.chaine.open'))}</button>` : '';
    return `<span class="cockpit-actions">${val}${pret ? `<button type="button" class="btn btn-sm btn-primary" data-cockpit-lrun="${l.local_id}"><svg class="ico"><use href="#i-play"/></svg>${esc(tr('cockpit.journee.go'))}</button>
    <button type="button" class="btn btn-sm" data-cockpit-ledit="${l.local_id}"><svg class="ico"><use href="#i-edit"/></svg>${esc(tr('cockpit.journee.edit'))}</button>` : ''}</span>`;
  }
  return `<span class="cockpit-actions">
    ${pret ? `<button type="button" class="btn btn-sm btn-primary" data-cockpit-run="${l.task_id}"><svg class="ico"><use href="#i-play"/></svg>${esc(tr('cockpit.journee.go'))}</button>
    <button type="button" class="btn btn-sm" data-cockpit-edit="${l.task_id}"><svg class="ico"><use href="#i-edit"/></svg>${esc(tr('cockpit.journee.edit'))}</button>` : ''}
    ${enCours ? '' : `<button type="button" class="btn btn-sm btn-ghost" data-cockpit-del="${l.task_id}" data-cockpit-n="${l.n_ticket || 1}" data-cockpit-key="${esc(l.jira_key || '')}" title="${esc(tr('cockpit.delete.title'))}" aria-label="${esc(tr('cockpit.delete.title'))}"><svg class="ico"><use href="#i-trash"/></svg></button>`}
  </span>`;
}
function cockpitLigne(l, { quoi = null, pret = false } = {}) {
  const local = l.kind === 'local';
  const saveur = ['local', 'explore', 'ask'].includes(l.kind) ? l.kind : 'code';
  const id = local ? l.local_id : l.task_id;
  const projets = (l.projets || []).map((p) => `${esc(p.project)}${p.branch ? ` · <code>${esc(p.branch)}</code>` : ''}`).join(' — ');
  let pourquoi = '';
  if (quoi === 'question') pourquoi = tr('cockpit.why.question');
  else if (quoi === 'plan') pourquoi = tr('cockpit.why.plan');
  else if (quoi === 'criteres') pourquoi = tr('cockpit.why.criteres');
  else if (quoi === 'avis') pourquoi = `${tr('task.fil.avis.pour-moi', { who: (l.avis || {}).par || '?', step: (l.avis || {}).etape ? tr(`task.fil.etape.${l.avis.etape}`) : '' })}${(l.avis || {}).note ? ` — ${l.avis.note}` : ''}`;
  // Hors dépôt, l'erreur est dite par dossier (`erreurs`, plus bas) : pas de « Session en erreur : » vide au-dessus.
  else if (quoi === 'erreur' && !(l.erreurs || []).length) pourquoi = tr('cockpit.why.error', { detail: l.detail || '' });
  else if (quoi === 'chaine') pourquoi = (l.raisons || []).map(cockpitRaison).join(' · ');
  // Hors dépôt : chaque dossier en échec, avec son erreur — même quand un autre attend son plan.
  const erreurs = (l.erreurs || []).map((x) => `<div class="cockpit-pourquoi">${esc(tr('cockpit.why.dir-error', { dir: x.dossier, detail: x.detail }))}</div>`).join('');
  const job = l.job ? `<span class="tag to_review">${esc(l.job.en_file ? tr('cockpit.job.queued') : tr('cockpit.job.running'))}</span> <span class="muted cockpit-job">${esc(l.job.message || '')}</span>` : '';
  const attr = local ? `data-cockpit-local="${id}"` : (saveur === 'code' ? `data-cockpit-task="${id}"` : `data-cockpit-${saveur}="${id}"`);
  return `<div class="cockpit-item${quoi ? ` is-${quoi}` : ''}" ${attr}>
    <div class="cockpit-item-head">
      <button type="button" class="cockpit-titre" data-cockpit-open="${id}" data-kind="${saveur}">${saveur !== 'code' ? `<span class="tag">${esc(tr(`cockpit.kind.${saveur}`))}</span> ` : ''}#${id} ${esc(l.label || '')}</button>
      ${job}
      <span class="spacer"></span>
      ${cockpitActions(l, { pret })}
    </div>
    <div class="meta">${projets}</div>
    ${l.demande ? `<div class="cockpit-pourquoi cockpit-demande">${svgIco('users')} ${esc(l.demande.pour_moi ? tr('task.ask.for-me', { who: l.demande.par || '?' }) : tr('task.ask.asked', { who: l.demande.a }))}${l.demande.note ? ` — ${esc(l.demande.note)}` : ''}</div>` : ''}
    ${pourquoi ? `<div class="cockpit-pourquoi">${esc(pourquoi)}</div>` : ''}${erreurs}
    ${l.workflow ? friseHtml({ id, kind: local ? 'local' : 'code', workflow: l.workflow }) : ''}
  </div>`;
}
/* `plus` : des lignes déjà rendues qui rejoignent la section — les « à toi » des lancements de pipeline. */
function cockpitSection(cle, lignes, rendu, plus = []) {
  const n = lignes.length + plus.length;
  return `<section class="cockpit-sec" data-cockpit-sec="${cle}">
    <h3>${esc(tr(`cockpit.sec.${cle}`))} <span class="seg-count">${n}</span></h3>
    ${n ? plus.join('') + lignes.map(rendu).join('') : `<p class="muted cockpit-vide">${esc(tr(`cockpit.empty.${cle}`))}</p>`}
  </section>`;
}
/* Relu toutes les 3 s : rien ne change, rien ne se réécrit — le focus, une phase dépliée et les animations de
   la frise restent où ils sont. */
let cockpitHtml = '';
function renderCockpit(d) {
  const box = $('#cockpitBox');
  if (!box) return;
  // Les lancements de pipeline : leurs « à toi » dans la colonne existante, une ligne par lancement ouvert —
  // et rien du tout quand il n'y en a aucun.
  const html = cockpitSection('a_toi', d.a_toi, (l) => cockpitLigne(l, { quoi: l.quoi }), plCockpitAToi())
    + plCockpitHtml()
    + cockpitSection('pret', d.pret || [], (l) => cockpitLigne(l, { pret: true }))
    + cockpitSection('en_cours', d.en_cours, (l) => cockpitLigne(l))
    + cockpitSection('termine', d.termine, (l) => cockpitLigne(l));
  if (html === cockpitHtml && box.firstElementChild) return;
  // Une réponse en cours de frappe sur un « à toi » de pipeline : réécrire la boîte l'effacerait, avec le focus.
  // Envoyée, la zone se vide (`PL_ACTIONS.repondre`) et la relecture suivante passe.
  if ($$('.pl-atoi textarea', box).some((t) => t.value.trim() || t === document.activeElement)) return;
  cockpitHtml = html;
  friseHorloge();
  box.innerHTML = html;
}
async function loadCockpit() {
  try { cockpitDonnees = await api('/cockpit'); } catch (e) { const b = $('#cockpitBox'); if (b) b.innerHTML = errorBox(explainError(e.message)); cockpitHtml = ''; return; }
  renderCockpit(cockpitDonnees);
  // Relu tant que le sous-onglet est à l'écran ; arrêté dès qu'on en sort.
  if (!cockpitTimer) {
    cockpitTimer = setInterval(() => {
      if (!$('#tab-task.active.vue-cockpit')) { clearInterval(cockpitTimer); cockpitTimer = null; return; }
      if (!document.hidden) api('/cockpit').then((d) => { cockpitDonnees = d; renderCockpit(d); }).catch(() => {});
    }, 3000);
  }
}
$('#cockpitBox') && $('#cockpitBox').addEventListener('click', async (e) => {
  if (!e.target.closest) return;
  const o = e.target.closest('[data-cockpit-open]');
  if (o) { ouvrirSession(Number(o.dataset.cockpitOpen), ['local', 'explore', 'ask'].includes(o.dataset.kind) ? o.dataset.kind : 'code'); return; }
  const lrun = e.target.closest('[data-cockpit-lrun]');
  if (lrun) {
    try { await busy(lrun, () => api(`/local-tasks/${lrun.dataset.cockpitLrun}/run`, { method: 'POST', body: {} })); toast(tr('toast.session-lancee')); }
    catch (err) { toast(explainError(err.message), true); }
    loadCockpit(); refreshStatus();
    return;
  }
  const led = e.target.closest('[data-cockpit-ledit]');
  if (led) { openLocalTaskEdit(Number(led.dataset.cockpitLedit)); return; }
  const run = e.target.closest('[data-cockpit-run]');
  if (run) {
    try { await busy(run, () => api(`/tasks/${run.dataset.cockpitRun}/run`, { method: 'POST', body: {} })); toast(tr('toast.session-lancee')); }
    catch (err) { toast(explainError(err.message), true); }
    loadCockpit(); refreshStatus();
    return;
  }
  const ed = e.target.closest('[data-cockpit-edit]');
  if (ed) { openTaskEdit(Number(ed.dataset.cockpitEdit)); return; }
  const del = e.target.closest('[data-cockpit-del]');
  if (del) await supprimerElementCockpit(del);
});
/* Supprimer un élément : la session — et, si elle vient d'un ticket, toutes celles du même ticket. Confirmé dans
   la fenêtre de l'application (jamais `confirm()`), qui dit combien partent. */
async function supprimerElementCockpit(b) {
  const n = Number(b.dataset.cockpitN) || 1;
  const key = b.dataset.cockpitKey;
  const ok = await confirmDialog({
    title: tr('cockpit.delete.title'),
    text: key ? tr('cockpit.delete.text-ticket', { key, n, count: n }) : tr('cockpit.delete.text'),
    confirmLabel: tr('cockpit.delete.ok'),
  });
  if (!ok) return;
  try {
    const r = await api('/cockpit/supprimer', { method: 'POST', body: { task_id: Number(b.dataset.cockpitDel) } });
    toast(tr('cockpit.delete.done', { n: r.supprimees.length, count: r.supprimees.length }));
  } catch (err) { toast(explainError(err.message), true); }
  loadCockpit();
}
