'use strict';
/* « CRITÈRES D'ABORD », CÔTÉ ÉCRAN : la ligne de la carte (« critères à valider », puis « critères validés »), et la
   fenêtre qui les montre — le brouillon à corriger (ajouter, retirer, mode de preuve, vérificateur, dépôt), les
   questions du relevé, la validation, la version gelée, puis le verdict de la lecture finale, critère par critère,
   avec ce qu'un humain a tranché. « Prouvé » (une exécution l'a vu) et « selon lecture » (l'avis d'un agent) ne se
   confondent nulle part. La logique vit dans `session/criteres*.js` ; ici, on montre et on envoie. */
// @expose ouvrirCriteres, criteresBoutonMrHtml, lancerLectureCriteres

let critTache = null;
let critVue = null;
let critEdition = false;        // modifier la liste validée : la saisie part dans une nouvelle version
let critSuivi = null;

const critModal = () => $('#critModal');
const critCourt = (s) => String(s || '').slice(0, 8);

/** La ligne de la carte d'une session : rien sans l'option ; « à valider » (avec le bouton qui ouvre la fenêtre) ;
    « validés » ensuite, qui la rouvre à tout moment, avec le bilan du verdict quand il y en a un. */
function criteresCarte(t) {
  const c = t && t.criteres;
  if (!c) return '';
  if (c.etat === 'a_relever') return '';
  const ouvrir = (cls, texte) => `<button type="button" class="btn btn-sm ${cls}" data-crit-open="${t.id}">${svgIco('check')}${esc(texte)}</button>`;
  if (c.etat === 'a_valider') {
    const quoi = c.questions ? tr('task.crit.card.questions') : c.n ? tr('task.crit.card.to-validate', { n: c.n, count: c.n }) : tr('task.crit.card.empty');
    return `<div class="sessions-crit-carte is-attente"><span class="tag needs-input">${esc(tr('task.crit.card.pending'))}</span> <span>${esc(quoi)}</span> ${ouvrir('btn-primary', tr('task.crit.btn.read'))}</div>`;
  }
  const b = c.bilan;
  const verdict = !b ? '' : b.lecture === 'fresh'
    ? `<span class="muted">${esc(tr('task.crit.card.verdict', { held: b.tenus, total: b.total, proven: b.prouves }))}${b.ouverts ? ` · <strong>${esc(tr('task.crit.card.open', { n: b.ouverts, count: b.ouverts }))}</strong>` : ''}</span>`
    : `<span class="muted">${esc(tr(`task.crit.lecture.${b.lecture}`))}</span>`;
  return `<div class="sessions-crit-carte">${ouvrir('', tr('task.crit.btn.validated', { n: c.n, count: c.n }))} ${verdict}</div>`;
}

/* LE BOUTON DE LA MERGE REQUEST (menu ⋯ du rapport) : la lecture finale ne part JAMAIS d'elle-même — une boucle de
   convergence pousse plusieurs fois, un verdict par push serait aussitôt périmé. Présent quand la session d'origine a
   des critères validés (l'en-tête de décision en porte la ligne). */
function criteresBoutonMrHtml(d) {
  const dec = (d && d.decision) || {};
  const x = [...(dec.unknowns || []), ...(dec.todo || []), ...(dec.info || [])].find((i) => String(i.code).startsWith('criteria') && i.task_id);
  if (!x) return '';
  return `<button id="aCriteres" role="menuitem" data-task="${Number(x.task_id)}" title="${esc(tr('task.crit.btn.check-mr-title'))}">${esc(tr('task.crit.btn.check'))}</button>`;
}
/** Lance la lecture finale, puis ouvre la fenêtre des critères qui la suit jusqu'au verdict. */
async function lancerLectureCriteres(taskId, bouton = null) {
  const go = async () => {
    try {
      await avecConfigAgent((accord) => api(`/tasks/${taskId}/criteria/check`, { method: 'POST', body: accord }));
      toast(tr('task.crit.toast.check'));
      if (typeof refreshStatus === 'function') refreshStatus();
      ouvrirCriteres(taskId);
    } catch (e) { if (!e.annule) toast(explainError(e.message), true); }
  };
  return bouton ? busy(bouton, go) : go();
}

function fermerCriteres() {
  if (critSuivi) { clearTimeout(critSuivi); critSuivi = null; }
  critModal().hidden = true;
  critTache = null; critVue = null; critEdition = false;
  if (typeof renderTasks === 'function') renderTasks();
}

/** Ouvre la fenêtre des critères d'une session (depuis sa carte, sa frise, ou l'en-tête de décision d'une MR). */
async function ouvrirCriteres(taskId) {
  critTache = Number(taskId); critEdition = false;
  $('#critBody').innerHTML = skeleton(4);
  critModal().hidden = false;
  await rechargerCriteres();
}

async function rechargerCriteres() {
  if (critSuivi) { clearTimeout(critSuivi); critSuivi = null; }
  if (!critTache) return;
  try { critVue = await api(`/tasks/${critTache}/criteria`); } catch (e) { toast(explainError(e.message), true); return; }
  if (!critVue.actif) { $('#critBody').innerHTML = `<p class="muted">${esc(tr('err.crit.inactif'))}</p>`; return; }
  rendreCriteres();
  // Un relevé ou une lecture en cours : on relit jusqu'à ce qu'il rende la main.
  const enCours = critVue.occupee || critVue.lecture_en_cours || (critVue.lecture && critVue.lecture.statut === 'running');
  if (enCours && !critModal().hidden) critSuivi = setTimeout(rechargerCriteres, 2000);
}

const MODES_CRIT = ['test', 'verificateur', 'lecture'];
function ligneEdition(c, v) {
  const depots = v.depots || [];
  const verifs = v.verifiers || [];
  return `<li class="sessions-crit-ligne" data-cid="${esc(c.cid || '')}" data-origin="${esc(c.origin || '')}">
    <span class="sessions-crit-id">${esc(c.cid || '+')}</span>
    <div class="sessions-crit-champs">
      <textarea class="sessions-crit-enonce" rows="2" maxlength="500" aria-label="${esc(tr('task.crit.field.statement'))}" placeholder="${esc(tr('task.crit.field.statement-ph'))}">${esc(c.statement || '')}</textarea>
      ${c.origin ? `<p class="sessions-crit-origine muted">${esc(tr('task.crit.field.origin', { origin: c.origin }))}</p>` : ''}
      <div class="sessions-crit-meta">
        <label><span>${esc(tr('task.crit.field.mode'))}</span><select class="sessions-crit-mode">${MODES_CRIT.map((m) => `<option value="${m}"${c.proof_mode === m ? ' selected' : ''}>${esc(tr(`task.crit.mode.${m}`))}</option>`).join('')}</select></label>
        <label class="sessions-crit-verif"${c.proof_mode === 'verificateur' ? '' : ' hidden'}><span>${esc(tr('task.crit.field.verifier'))}</span><select class="sessions-crit-verifier">
          <option value="">${esc(tr('task.crit.field.verifier-pick'))}</option>${verifs.map((x) => `<option value="${x.id}"${Number(c.verifier_id) === x.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
        ${depots.length > 1 ? `<label><span>${esc(tr('task.crit.field.repo'))}</span><select class="sessions-crit-depot"><option value="">${esc(tr('task.crit.field.repo-all'))}</option>
          ${depots.map((d) => `<option value="${d.repo_id}"${Number(c.repo_id) === d.repo_id ? ' selected' : ''}>${esc(d.project)}</option>`).join('')}</select></label>` : ''}
        <label class="inline-check" title="${esc(tr('task.crit.field.hypothesis-tip'))}"><input type="checkbox" class="sessions-crit-hyp"${c.hypothesis ? ' checked' : ''} /> ${esc(tr('task.crit.field.hypothesis'))}</label>
        <button type="button" class="btn btn-sm sessions-crit-retirer" title="${esc(tr('task.crit.btn.remove'))}">${svgIco('trash')}<span>${esc(tr('task.crit.btn.remove'))}</span></button>
      </div>
    </div>
  </li>`;
}
function lireSaisie() {
  return $$('#critBody .sessions-crit-ligne').map((li) => ({
    cid: li.dataset.cid || null,
    statement: li.querySelector('.sessions-crit-enonce').value,
    origin: li.dataset.origin || '',
    proof_mode: li.querySelector('.sessions-crit-mode').value,
    verifier_id: Number((li.querySelector('.sessions-crit-verifier') || {}).value) || null,
    repo_id: Number((li.querySelector('.sessions-crit-depot') || {}).value) || null,
    hypothesis: li.querySelector('.sessions-crit-hyp').checked ? 1 : 0,
  }));
}

function blocQuestions(s) {
  return `<div class="sessions-crit-questions"><p>${esc(tr('task.crit.questions.intro'))}</p>
    ${(s.questions || []).map((q) => `<div class="sessions-crit-question" data-qid="${esc(q.id)}"><p><strong>${esc(q.question)}</strong></p>
      ${q.context ? `<p class="muted">${esc(q.context)}</p>` : ''}
      ${q.options ? `<select class="sessions-crit-reponse"><option value=""></option>${q.options.map((o) => `<option value="${esc(o.label)}">${esc(o.label)}</option>`).join('')}</select>`
    : '<textarea class="sessions-crit-reponse" rows="2"></textarea>'}</div>`).join('')}
    <button type="button" class="btn btn-primary" data-crit-answer="${s.id}">${esc(tr('task.crit.btn.answer'))}</button></div>`;
}

function blocEdition(s, v, { depuisValidee = false } = {}) {
  const liste = s.criteres || [];
  const erreur = s.pass_error ? `<p class="sessions-crit-alerte">${svgIco('alert')} ${esc(tr('task.crit.pass-error'))}</p>` : '';
  const hyp = liste.some((c) => c.hypothesis) ? `<p class="field-note">${esc(tr('task.crit.hypothesis-note'))}</p>` : '';
  return `${erreur}${depuisValidee ? `<p class="field-note">${esc(tr('task.crit.new-version-note', { version: s.version }))}</p>` : ''}
    <ol class="sessions-crit-liste" id="critListe">${liste.map((c) => ligneEdition(c, v)).join('')}</ol>${hyp}
    <p><button type="button" class="btn btn-sm" id="critAjouter"${liste.length >= v.max ? ' disabled' : ''}>${svgIco('plus')}${esc(tr('task.crit.btn.add'))}</button>
      <span class="muted">${esc(tr('task.crit.max', { max: v.max }))}</span></p>
    <div class="sessions-crit-actions">
      ${depuisValidee
    ? `<button type="button" class="btn" id="critAnnuler">${esc(tr('ui.cancel'))}</button>
         <button type="button" class="btn btn-primary" data-crit-save="${s.id}">${esc(tr('task.crit.btn.save-version'))}</button>`
    : `<button type="button" class="btn" data-crit-save="${s.id}">${esc(tr('task.crit.btn.save'))}</button>
         <button type="button" class="btn btn-primary" data-crit-validate="${s.id}"${liste.length ? '' : ' disabled'}>${svgIco('check')}${esc(tr('task.crit.btn.validate'))}</button>`}
    </div>
    ${depuisValidee ? '' : `<details class="sessions-crit-retours"><summary>${esc(tr('task.crit.feedback.title'))}</summary>
      <textarea id="critRetours" rows="3" placeholder="${esc(tr('task.crit.feedback.ph'))}"></textarea>
      <button type="button" class="btn btn-sm" data-crit-revise="${s.id}">${esc(tr('task.crit.btn.revise'))}</button>
      <button type="button" class="btn btn-sm" data-crit-releve="1">${esc(tr('task.crit.btn.releve'))}</button></details>`}`;
}

function ligneLecture(c, v) {
  const nom = (v.depots || []).find((d) => d.repo_id === c.repo_id);
  const verif = c.verifier_id ? (v.verifiers || []).find((x) => x.id === c.verifier_id) : null;
  return `<li class="sessions-crit-lu"><span class="sessions-crit-id">${esc(c.cid)}</span>
    <span class="tag">${esc(tr(`task.crit.mode.${c.proof_mode}`))}${verif ? ` · ${esc(verif.name)}` : ''}</span>${nom ? `<span class="tag">${esc(nom.project)}</span>` : ''}${c.hypothesis ? `<span class="tag">${esc(tr('task.crit.field.hypothesis'))}</span>` : ''}
    <span class="sessions-crit-texte">${esc(c.statement)}</span>${c.origin ? `<span class="muted"> — ${esc(tr('task.crit.field.origin', { origin: c.origin }))}</span>` : ''}</li>`;
}

/* Le verdict retenu d'une ligne, en mots : « tenu, prouvé », « tenu, selon lecture », « non tenu », « non vérifiable ». */
function verdictCrit(l) {
  const r = l.retenu;
  if (!r) return `<span class="tag muted">${esc(tr('task.crit.verdict.none'))}</span>`;
  const cls = r.retenu === 'held' ? (r.force === 'proven' ? 'ok' : 'warn') : r.retenu === 'not_held' ? 'ko' : 'muted';
  const quoi = r.retenu === 'held' ? tr(r.force === 'proven' ? 'task.crit.verdict.held-proven' : 'task.crit.verdict.held-reading') : tr(`task.crit.verdict.${r.retenu}`);
  const epreuve = r.epreuve ? ` <span class="tag ${r.epreuve === 'probed' ? 'ok' : 'muted'}">${esc(tr(`task.crit.probe.${r.epreuve}`))}</span>` : '';
  return `<span class="tag verify ${cls}">${esc(quoi)}</span>${epreuve}`;
}
function ligneVerdict(l, v, peutTrancher) {
  const c = l.critere || {};
  const r = l.retenu || {};
  const lu = r.lu || {};
  const preuve = lu.preuve && lu.preuve !== '-'
    ? (c.proof_mode === 'test' && r.verification_id ? `<button type="button" class="btn-link" data-crit-verif="${r.verification_id}"><code>${esc(lu.preuve)}</code></button>` : `<code>${esc(lu.preuve)}</code>`) : '';
  const motif = r.motif ? `<p class="sessions-crit-motif">${esc(tr(`task.crit.motif.${r.motif}`))}</p>` : '';
  const autres = r.epreuve === 'other-test' && (r.autres || []).length ? `<p class="muted">${esc(tr('task.crit.probe.other-names', { names: r.autres.join(' · ') }))}</p>` : '';
  const decision = l.decision ? `<p class="sessions-crit-decision">${esc(tr('task.crit.decision.by', { decision: tr(`task.crit.decision.${l.decision.decision}`), who: l.decision.author || '—', at: fmtDateHour(l.decision.created_at), reason: l.decision.reason }))}</p>` : '';
  const form = peutTrancher ? `<details class="sessions-crit-trancher"${l.ouvert ? ' open' : ''}><summary>${esc(tr(l.decision ? 'task.crit.decide.again' : r.retenu === 'held' ? 'task.crit.decide.contest' : 'task.crit.decide.title'))}</summary>
      <div class="sessions-crit-trancher-corps" data-crit-decide="${esc(l.cid)}">
        <select class="sessions-crit-decision-choix">${['held', 'not_held', 'dropped'].map((d) => `<option value="${d}">${esc(tr(`task.crit.decision.${d}`))}</option>`).join('')}</select>
        <textarea class="sessions-crit-raison" rows="2" maxlength="4000" placeholder="${esc(tr('task.crit.decide.reason-ph'))}"></textarea>
        <button type="button" class="btn btn-sm btn-primary" data-crit-decide-go="${esc(l.cid)}" disabled>${esc(tr('task.crit.decide.go'))}</button>
      </div></details>` : '';
  return `<li class="sessions-crit-verdict${l.ouvert ? ' is-ouvert' : ''}" data-cid="${esc(l.cid)}">
    <div class="sessions-crit-verdict-tete"><span class="sessions-crit-id">${esc(l.cid)}</span> ${verdictCrit(l)} <span class="sessions-crit-texte">${esc(c.statement || '')}</span></div>
    ${preuve || lu.raison ? `<p>${preuve}${preuve && lu.raison ? ' — ' : ''}${esc(lu.raison || '')}</p>` : ''}${motif}${autres}${decision}${form}
  </li>`;
}

function blocVerdict(v) {
  const l = v.lecture;
  const etat = !l ? 'absent' : l.statut === 'done' ? (l.stale ? 'stale' : 'fresh') : l.statut;
  const sha = l && l.heads ? l.heads.map((h) => critCourt(h.sha)).join(', ') : '';
  const entete = etat === 'fresh' ? tr('task.crit.lecture.fresh-at', { at: fmtDateHour(l.finished_at), sha })
    : etat === 'error' ? tr('task.crit.lecture.error-detail', { error: l.error || '' }) : tr(`task.crit.lecture.${etat}`);
  const b = v.bilan;
  const resume = b && etat === 'fresh' ? `<p class="sessions-crit-resume">${esc(tr('task.crit.summary', { held: b.tenus, total: b.total, proven: b.prouves, reading: b.lecture_seule }))}${b.eprouves ? ` · ${esc(tr('task.crit.summary-probed', { n: b.eprouves, count: b.eprouves }))}` : ''}${b.ouverts ? ` · <strong>${esc(tr('task.crit.card.open', { n: b.ouverts, count: b.ouverts }))}</strong>` : ''}</p>` : '';
  const lignes = b && l && l.statut === 'done' ? `<ol class="sessions-crit-verdicts">${b.lignes.map((x) => ligneVerdict(x, v, !l.stale)).join('')}</ol>` : '';
  const occupe = v.lecture_en_cours || (l && l.statut === 'running');
  const ep = v.epreuve || {};
  const epreuve = ep.disponible && etat === 'fresh'
    ? `<button type="button" class="btn btn-sm" data-crit-probe="1" title="${esc(tr('task.crit.btn.probe-title'))}">${svgIco('bolt')}${esc(tr('task.crit.btn.probe', { n: ep.n, count: ep.n }))}</button>` : '';
  const probes = (ep.probes || []).map((p) => `<button type="button" class="btn btn-sm" data-crit-probe-open="${p.id}">${esc(tr('task.crit.probe.see', { status: tr(`probe.status.${p.status}`) }))}</button>`).join(' ');
  const j = v.jira || {};
  const jira = j.key && j.configured && etat === 'fresh'
    ? `<button type="button" class="btn btn-sm" data-crit-jira="verdict" title="${esc(tr('task.crit.jira.budget'))}">${esc(tr(j.verdict_commentaire ? 'task.crit.jira.verdict-update' : 'task.crit.jira.verdict', { key: j.key }))}</button>` : '';
  return `<section class="sessions-crit-section"><h4>${esc(tr('task.crit.verdict.title'))}</h4>
    <p class="muted">${esc(entete)}</p>${resume}${lignes}
    <div class="sessions-crit-actions"><button type="button" class="btn btn-sm${etat === 'absent' || etat === 'stale' ? ' btn-primary' : ''}" data-crit-check="1" title="${esc(tr('task.crit.btn.check-title'))}"${occupe ? ' disabled' : ''}>${svgIco('play')}${esc(tr(occupe ? 'task.crit.lecture.running' : 'task.crit.btn.check'))}</button>${epreuve}${probes}${jira}</div></section>`;
}

function rendreCriteres() {
  const v = critVue;
  const b = v.brouillon;
  const s = v.validee;
  $('#critTitle').textContent = tr('task.crit.title');
  const parts = [];
  if (v.occupee && !s && !b) parts.push(`<p class="muted">${esc(tr('task.crit.releve-running'))}</p>`);
  if (v.demande_changee) {
    parts.push(`<p class="sessions-crit-alerte">${svgIco('alert')} ${esc(tr('task.crit.demand-changed'))} <button type="button" class="btn btn-sm" data-crit-releve="1">${esc(tr('task.crit.btn.releve'))}</button></p>`);
  }
  if (b && (!s || b.version > s.version)) {
    parts.push(`<p class="sessions-crit-etat"><span class="tag needs-input">${esc(tr('task.crit.state.draft', { version: b.version }))}</span>${s ? ` <span class="muted">${esc(tr('task.crit.state.still-valid', { version: s.version }))}</span>` : ''}</p>`);
    parts.push(b.questions && b.questions.length && !b.criteres.length ? blocQuestions(b) : blocEdition(b, v));
  } else if (s && critEdition) {
    parts.push(blocEdition(s, v, { depuisValidee: true }));
  } else if (s) {
    const j = v.jira || {};
    parts.push(`<p class="sessions-crit-etat"><span class="tag verify ok">${esc(tr('task.crit.state.validated', { version: s.version }))}</span>
      <span class="muted">${esc(tr('task.crit.state.by', { who: s.validated_by || '—', at: fmtDateHour(s.validated_at), hash: critCourt(s.list_hash) }))}</span></p>
      <ol class="sessions-crit-liste">${s.criteres.map((c) => ligneLecture(c, v)).join('')}</ol>
      <div class="sessions-crit-actions"><button type="button" class="btn btn-sm" id="critModifier">${svgIco('edit')}${esc(tr('task.crit.btn.edit'))}</button>
      ${j.key && j.configured ? `<button type="button" class="btn btn-sm" data-crit-jira="criteres" title="${esc(tr('task.crit.jira.budget'))}">${esc(tr(j.criteres_commentaire ? 'task.crit.jira.update' : 'task.crit.jira.publish', { key: j.key }))}</button>` : ''}</div>`);
  }
  if (s) parts.push(blocVerdict(v));
  $('#critBody').innerHTML = parts.join('');
  cablerCriteres();
}

function cablerCriteres() {
  const corps = $('#critBody');
  const maj = () => {
    const ok = $$('#critBody .sessions-crit-ligne').length > 0;
    const go = corps.querySelector('[data-crit-validate]'); if (go) go.disabled = !ok;
  };
  corps.querySelectorAll('.sessions-crit-mode').forEach((sel) => sel.addEventListener('change', () => {
    const li = sel.closest('.sessions-crit-ligne');
    li.querySelector('.sessions-crit-verif').hidden = sel.value !== 'verificateur';
  }));
  corps.querySelectorAll('.sessions-crit-retirer').forEach((bt) => bt.addEventListener('click', () => { bt.closest('.sessions-crit-ligne').remove(); maj(); }));
  const ajouter = $('#critAjouter');
  if (ajouter) ajouter.addEventListener('click', () => {
    $('#critListe').insertAdjacentHTML('beforeend', ligneEdition({ cid: '', statement: '', proof_mode: 'test' }, critVue));
    const li = $('#critListe').lastElementChild;
    li.querySelector('.sessions-crit-mode').addEventListener('change', (e) => { li.querySelector('.sessions-crit-verif').hidden = e.target.value !== 'verificateur'; });
    li.querySelector('.sessions-crit-retirer').addEventListener('click', () => { li.remove(); maj(); });
    li.querySelector('.sessions-crit-enonce').focus();
    ajouter.disabled = $$('#critBody .sessions-crit-ligne').length >= critVue.max;
    maj();
  });
  const modifier = $('#critModifier'); if (modifier) modifier.addEventListener('click', () => { critEdition = true; rendreCriteres(); });
  const annuler = $('#critAnnuler'); if (annuler) annuler.addEventListener('click', () => { critEdition = false; rendreCriteres(); });
  corps.querySelectorAll('[data-crit-decide]').forEach((bloc) => {
    const raison = bloc.querySelector('.sessions-crit-raison');
    const go = bloc.querySelector('[data-crit-decide-go]');
    raison.addEventListener('input', () => { go.disabled = !raison.value.trim(); });
  });
}

const critEnvoyer = (bouton, fn) => busy(bouton, async () => {
  try { await fn(); } catch (e) { if (!e.annule) toast(explainError(e.message), true); }
});
document.addEventListener('click', (e) => {
  const cible = e.target.closest && e.target.closest('[data-crit-open]');
  if (cible) { ouvrirCriteres(Number(cible.dataset.critOpen)); return; }
  if (!critTache || !e.target.closest || !e.target.closest('#critModal')) return;
  if (e.target.closest('#critClose')) { fermerCriteres(); return; }
  const b = e.target.closest('button');
  if (!b) return;
  const base = `/tasks/${critTache}/criteria`;
  if (b.dataset.critSave) {
    critEnvoyer(b, async () => {
      critVue = await api(`${base}/${b.dataset.critSave}`, { method: 'PUT', body: { criteres: lireSaisie() } });
      critEdition = false; toast(tr('task.crit.toast.saved')); rendreCriteres();
    });
  } else if (b.dataset.critValidate) {
    critEnvoyer(b, async () => {
      const apres = await api(`${base}/${b.dataset.critValidate}`, { method: 'PUT', body: { criteres: lireSaisie() } });
      const id = apres.brouillon ? apres.brouillon.id : b.dataset.critValidate;
      const r = await api(`${base}/${id}/validate`, { method: 'POST' });
      toast(tr(r.job ? 'task.crit.toast.validated-run' : 'task.crit.toast.validated'));
      if (typeof refreshStatus === 'function') refreshStatus();
      await rechargerCriteres();
    });
  } else if (b.dataset.critRevise) {
    const retours = ($('#critRetours') || {}).value || '';
    if (!retours.trim()) { toast(tr('err.crit.retours-requis'), true); return; }
    critEnvoyer(b, async () => {
      await avecConfigAgent((accord) => api(`${base}/${b.dataset.critRevise}/revise`, { method: 'POST', body: { retours, ...accord } }));
      toast(tr('task.crit.toast.revise')); if (typeof refreshStatus === 'function') refreshStatus(); await rechargerCriteres();
    });
  } else if (b.dataset.critReleve) {
    critEnvoyer(b, async () => { await avecConfigAgent((accord) => api(`${base}/releve`, { method: 'POST', body: accord })); toast(tr('task.crit.toast.releve')); await rechargerCriteres(); });
  } else if (b.dataset.critAnswer) {
    const reponses = $$('#critBody .sessions-crit-question').map((q) => ({ id: q.dataset.qid, answer: q.querySelector('.sessions-crit-reponse').value }));
    critEnvoyer(b, async () => {
      await avecConfigAgent((accord) => api(`${base}/${b.dataset.critAnswer}/answer`, { method: 'POST', body: { reponses, ...accord } }));
      toast(tr('task.crit.toast.answered')); await rechargerCriteres();
    });
  } else if (b.dataset.critCheck) {
    critEnvoyer(b, async () => { await avecConfigAgent((accord) => api(`${base}/check`, { method: 'POST', body: accord })); toast(tr('task.crit.toast.check')); await rechargerCriteres(); });
  } else if (b.dataset.critDecideGo) {
    const bloc = b.closest('[data-crit-decide]');
    critEnvoyer(b, async () => {
      critVue = await api(`${base}/decide`, { method: 'POST', body: { cid: b.dataset.critDecideGo, decision: bloc.querySelector('.sessions-crit-decision-choix').value, reason: bloc.querySelector('.sessions-crit-raison').value } });
      toast(tr('task.crit.toast.decided')); rendreCriteres();
    });
  } else if (b.dataset.critJira) {
    critEnvoyer(b, async () => {
      critVue = await api(`${base}/jira`, { method: 'POST', body: { quoi: b.dataset.critJira } });
      toast(tr(critVue.publie && critVue.publie.mis_a_jour ? 'task.crit.toast.jira-updated' : 'task.crit.toast.jira-posted', { key: critVue.publie ? critVue.publie.key : '' }));
      rendreCriteres();
    });
  } else if (b.dataset.critProbe) {
    critEnvoyer(b, async () => { critVue = await api(`${base}/probe`, { method: 'POST', body: {} }); toast(tr('task.crit.toast.probe')); rendreCriteres(); await rechargerCriteres(); });
  } else if (b.dataset.critProbeOpen) {
    ouvrirDetailEpreuve(Number(b.dataset.critProbeOpen));
  } else if (b.dataset.critVerif) {
    openVerifyReport(Number(b.dataset.critVerif));
  }
});
