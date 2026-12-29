'use strict';
/* Reviews — LA CI DE LA FORGE EN DÉTAIL. Le badge « CI » d'une carte (rapports.js) disait vert ou rouge, avec un
 * lien : pour savoir POURQUOI, il fallait aller sur la forge et chercher le job. Il s'ouvre ici sur les jobs du
 * dernier pipeline (GitLab) ou les check-runs de la tête (GitHub), étape par étape ; un job choisi montre la fin de
 * son journal, nettoyée et masquée par le serveur ; un job en échec porte *Enquêter*, qui passe l'extrait à
 * l'enquêteur d'incident — le même geste que sur la console d'un build ou le rapport d'une vérification rouge.
 * Tout est lu au clic : jamais d'appel à la forge pendant le rafraîchissement de la liste.
 *
 * LES GESTES (lot B) : relancer les jobs en échec, annuler ce qui tourne, relancer / annuler / lancer un job, un
 * nouveau pipeline sur la branche de la MR (avec variables chez GitLab, un workflow et ses entrées chez GitHub).
 * Le serveur dit lesquels valent (`gestes` du pipeline et de chaque job) : l'écran n'en propose pas d'autres.
 * Annuler demande confirmation ; après chaque geste, le détail est relu sur la forge. */

const CI_MOD = { mr: null, detail: null, job: null, journal: null, jeton: 0, nouveau: false, workflows: null };
const CI_EXTRAIT_ENQUETE = 200;   // lignes de fin passées à l'enquêteur : l'erreur et ce qui la précède

const ciSigne = (s) => ({ success: '✓', failed: '✗', running: '⋯', pending: '⋯', manual: '▸', canceled: '–', skipped: '–' }[s] || '?');

function ciOuvrir(mrId) {
  const m = (toReviewRows.concat(reportRows)).find((x) => String(x.id) === String(mrId)) || { id: Number(mrId) };
  Object.assign(CI_MOD, { mr: m, detail: null, job: null, journal: null, nouveau: false, workflows: null });
  $('#ciMrTitre').innerHTML = m.iid ? titreMr(m) : '';
  $('#ciModal').hidden = false;
  ciCharger();
}

function ciFermer() { $('#ciModal').hidden = true; CI_MOD.jeton += 1; }

async function ciCharger() {
  const jeton = ++CI_MOD.jeton;
  const box = $('#ciCorps');
  box.innerHTML = skeleton(4);
  let d;
  try { d = await api(`/mrs/${CI_MOD.mr.id}/ci`); }
  catch (e) { if (jeton === CI_MOD.jeton) box.innerHTML = errorBox(explainError(e.message)); return; }
  if (jeton !== CI_MOD.jeton) return;
  CI_MOD.detail = d;
  // Le job qu'on vient lire : celui qu'on regardait s'il existe encore, sinon le premier en échec qui a un journal.
  const jobs = d.jobs || [];
  const garde = CI_MOD.job && jobs.find((j) => j.id === CI_MOD.job);
  const choisi = garde || jobs.find((j) => j.state === 'failed' && j.logs) || null;
  CI_MOD.job = choisi ? choisi.id : null;
  CI_MOD.journal = null;
  ciRendre();
  if (choisi && choisi.logs) ciJournal(choisi.id);
}

function ciJobHtml(j) {
  const actif = CI_MOD.job === j.id;
  const duree = j.duration != null ? `<span class="muted rv-ci-duree">${esc(fmtElapsed(j.duration * 1000))}</span>` : '';
  const tolere = j.allow_failure && j.state === 'failed' ? `<span class="tag" title="${esc(tr('mr.ci.allow-failure-tip'))}">${esc(tr('mr.ci.allow-failure'))}</span>` : '';
  const gestes = (j.gestes || []).map((g) => `<button type="button" class="btn btn-icon btn-sm rv-ci-geste" data-ci-geste="${esc(g)}" data-job="${esc(j.id)}" title="${esc(tr(`mr.ci.job.${g}`, { name: j.name }))}" aria-label="${esc(tr(`mr.ci.job.${g}`, { name: j.name }))}">${svgIco({ relancer: 'reset', annuler: 'stop', lancer: 'play' }[g] || 'play')}</button>`).join('');
  const lien = j.url ? `<a href="${esc(safeUrl(j.url))}" target="_blank" rel="noopener noreferrer" class="rv-ci-lien" title="${esc(tr('mr.ci.open-job'))}" aria-label="${esc(tr('mr.ci.open-job'))}">${svgIco('external')}</a>` : '';
  const corps = `<span class="rv-ci-etat rv-ci-${esc(j.state)}" title="${esc(tr(`mr.ci.state.${j.state}`))}" aria-hidden="true">${ciSigne(j.state)}</span>
      <span class="rv-ci-nom">${esc(j.name)}</span>${tolere}${duree}`;
  return `<li class="rv-ci-job${actif ? ' active' : ''}" data-ci-job-ligne="${esc(j.id)}">
    ${j.logs ? `<button type="button" class="rv-ci-choisir" data-ci-forge-job="${esc(j.id)}" aria-pressed="${actif}">${corps}</button>`
    : `<span class="rv-ci-choisir is-sans" title="${esc(tr(j.stage === 'status' ? 'mr.ci.no-log-status' : 'mr.ci.no-log'))}">${corps}</span>`}
    ${gestes}${lien}</li>`;
}

function ciRendre() {
  const box = $('#ciCorps'); if (!box) return;
  const d = CI_MOD.detail;
  const gestesPipeline = ((d && d.gestes) || []).map((g) => (g === 'nouveau'
    ? `<button type="button" class="btn btn-sm" id="ciNouveau" aria-expanded="${CI_MOD.nouveau}">${svgIco('play')}<span>${esc(tr('mr.ci.new'))}</span></button>`
    : `<button type="button" class="btn btn-sm${g === 'annuler' ? ' btn-danger' : ''}" data-ci-geste="${esc(g)}">${svgIco(g === 'annuler' ? 'stop' : 'reset')}<span>${esc(tr(`mr.ci.pipe.${g}`))}</span></button>`)).join('');
  if (!d || d.state === 'none') {
    box.innerHTML = `<p class="muted">${esc(tr('mr.ci.none'))}</p><div class="rv-ci-tete">${gestesPipeline}</div>${ciNouveauHtml()}`;
    ciNouveauCabler();
    return;
  }
  // Les étapes dans l'ordre où la forge les rend (l'ordre du pipeline), chacune avec ses jobs.
  const etapes = [];
  for (const j of d.jobs) {
    let e = etapes.find((x) => x.nom === j.stage);
    if (!e) { e = { nom: j.stage, jobs: [] }; etapes.push(e); }
    e.jobs.push(j);
  }
  const nb = (s) => d.jobs.filter((j) => j.state === s).length;
  const resume = ['failed', 'running', 'pending', 'success'].filter((s) => nb(s)).map((s) => `<span class="rv-ci-etat rv-ci-${s}" aria-hidden="true">${ciSigne(s)}</span> ${esc(tr(`mr.ci.count.${s}`, { n: nb(s) }))}`).join(' · ');
  box.innerHTML = `<div class="rv-ci-tete">
      <span class="tag rv-ci-verdict rv-ci-${esc(d.state)}">${ciSigne(d.state)} ${esc(tr(`mr.ci.state.${d.state}`))}</span>
      ${d.label ? `<code class="muted">${esc(d.label)}</code>` : ''}
      <span class="muted">${resume}</span>
      <span class="spacer"></span>
      ${gestesPipeline}
      ${d.url ? `<a href="${esc(safeUrl(d.url))}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">${svgIco('external')}<span>${esc(tr('mr.ci.open-forge'))}</span></a>` : ''}
    </div>
    ${ciNouveauHtml()}
    <div class="rv-ci-grille">
      <div class="rv-ci-jobs">${etapes.length ? '' : `<p class="muted">${esc(tr('mr.ci.no-jobs'))}</p>`}${etapes.map((e) => `<div class="rv-ci-etape"><div class="rv-ci-etape-nom">${esc(e.nom || tr('mr.ci.no-stage'))}</div><ul>${e.jobs.map(ciJobHtml).join('')}</ul></div>`).join('')}</div>
      <div class="rv-ci-journal" id="ciJournal">${ciJournalHtml()}</div>
    </div>`;
  ciNouveauCabler();
}

/* NOUVEAU PIPELINE sur la branche de la MR. GitLab : des variables `CLE=valeur`, une par ligne. GitHub : un workflow
   (seul un workflow qui déclare `workflow_dispatch` l'accepte, la forge le dit sinon) et ses entrées, même syntaxe. */
const ciEstGithub = () => (CI_MOD.mr && CI_MOD.mr.forge) === 'github';
function ciNouveauHtml() {
  if (!CI_MOD.nouveau) return '';
  const m = CI_MOD.mr || {};
  const gh = ciEstGithub();
  return `<form class="rv-ci-nouveau" id="ciNouveauForm">
      <div class="muted">${tr('mr.ci.new-on', { branch: `<code>${esc(m.source_branch || '')}</code>` })}</div>
      ${gh ? `<label><span>${esc(tr('mr.ci.workflow'))}</span>${comboHtml('ci-workflow', { ph: tr('mr.ci.workflow-ph') })}</label>` : ''}
      <label><span>${esc(tr(gh ? 'mr.ci.inputs' : 'mr.ci.variables'))}</span>
        <textarea id="ciVariables" rows="3" spellcheck="false" placeholder="${esc(tr('mr.ci.variables-ph'))}"></textarea></label>
      <div class="rv-ci-nouveau-actions">
        <button type="submit" class="btn btn-sm btn-primary" id="ciLancer">${svgIco('play')}<span>${esc(tr('mr.ci.run'))}</span></button>
        <button type="button" class="btn btn-sm" id="ciNouveauAnnuler">${esc(tr('ui.cancel'))}</button>
      </div>
    </form>`;
}
function ciNouveauCabler() {
  if (!CI_MOD.nouveau || !ciEstGithub()) return;
  wireCombo($('#ciNouveauForm'), 'ci-workflow', async () => {
    if (!CI_MOD.workflows) CI_MOD.workflows = (await api(`/mrs/${CI_MOD.mr.id}/ci/workflows`)).workflows || [];
    return CI_MOD.workflows.map((w) => ({ value: w.id, label: w.name, hint: w.path }));
  });
}
// `CLE=valeur` par ligne ; une ligne vide ou un commentaire `#` est ignoré ; une clé mal formée est dite, pas devinée.
function ciLireVariables(texte) {
  const out = [];
  for (const brut of String(texte || '').split('\n')) {
    const l = brut.trim();
    if (!l || l.startsWith('#')) continue;
    const i = l.indexOf('=');
    const key = (i < 0 ? l : l.slice(0, i)).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(tr('mr.ci.variables-bad', { line: l }));
    out.push({ key, value: i < 0 ? '' : l.slice(i + 1) });
  }
  return out;
}
async function ciLancerNouveau(btn) {
  let variables;
  try { variables = ciLireVariables($('#ciVariables').value); }
  catch (e) { toast(e.message, true); return; }
  const body = { variables };
  if (ciEstGithub()) {
    body.workflow = ($('#ciNouveauForm .ci-workflow') || {}).value || '';
    if (!body.workflow) { toast(tr('mr.ci.workflow-required'), true); return; }
  }
  try { await busy(btn, () => api(`/mrs/${CI_MOD.mr.id}/ci/run`, { method: 'POST', body })); }
  catch (e) { toast(explainError(e.message), true); return; }
  toast(tr('mr.ci.done.nouveau'));
  CI_MOD.nouveau = false;
  ciApresGeste();
}

/* Un geste sur le pipeline ou un job : annuler se confirme (le travail en cours est perdu), le reste part au clic.
   Puis le détail relu — le badge de la carte aussi, au prochain passage (sa minute de cache est oubliée). */
async function ciGeste(btn) {
  const g = btn.dataset.ciGeste;
  const job = btn.dataset.job || null;
  const j = job && (CI_MOD.detail.jobs || []).find((x) => x.id === job);
  if (g === 'annuler') {
    const ok = await confirmDialog({ title: tr('mr.ci.cancel-title'), text: j ? tr('mr.ci.cancel-job-text', { name: j.name }) : tr('mr.ci.cancel-pipe-text'), confirmLabel: tr('mr.ci.cancel-ok') });
    if (!ok) return;
  }
  try { await busy(btn, () => api(`/mrs/${CI_MOD.mr.id}/ci/action`, { method: 'POST', body: job ? { geste: g, job } : { geste: g } })); }
  catch (e) { toast(explainError(e.message), true); return; }
  toast(tr(`mr.ci.done.${job ? `job-${g}` : g}`, { name: j ? j.name : '' }));
  ciApresGeste();
}
function ciApresGeste() {
  if (CI_MOD.mr) CI_FORGE.delete(CI_MOD.mr.id);
  ciCharger();
}

function ciJournalHtml() {
  const d = CI_MOD.detail;
  const j = CI_MOD.job && d && (d.jobs || []).find((x) => x.id === CI_MOD.job);
  if (!j) return `<p class="muted">${esc(tr('mr.ci.pick-job'))}</p>`;
  const l = CI_MOD.journal;
  if (!l) return skeleton(3);
  if (l.erreur) return errorBox(explainError(l.erreur));
  const note = !l.tronque ? '' : `<span class="muted">${esc(l.lignes == null ? tr('mr.ci.log-truncated-tail', { n: l.montrees }) : tr('mr.ci.log-truncated', { n: l.montrees, total: l.lignes }))}</span>`;
  const enqueter = j.state === 'failed'
    ? `<button type="button" class="btn btn-sm btn-primary" id="ciEnqueter" title="${esc(tr('mr.ci.investigate-tip'))}">${svgIco('search')}<span>${esc(tr('mr.ci.investigate'))}</span></button>` : '';
  return `<div class="rv-ci-journal-tete">
      <strong>${esc(j.name)}</strong>${j.failure_reason ? ` <span class="muted">${esc(j.failure_reason)}</span>` : ''} ${note}
      <span class="spacer"></span>
      <button type="button" class="btn btn-sm" data-copy-txt="${esc(l.texte)}">${svgIco('copy')}<span>${esc(tr('ui.copy'))}</span></button>
      ${enqueter}
    </div>
    <pre class="rv-ci-log" tabindex="0">${l.texte ? esc(l.texte) : `<span class="muted">${esc(tr('mr.ci.log-empty'))}</span>`}</pre>`;
}

async function ciJournal(jobId) {
  CI_MOD.job = jobId;
  CI_MOD.journal = null;
  const jeton = CI_MOD.jeton;
  for (const li of $$('#ciCorps [data-ci-job-ligne]')) {
    const actif = li.dataset.ciJobLigne === jobId;
    li.classList.toggle('active', actif);
    const b = $('[data-ci-forge-job]', li); if (b) b.setAttribute('aria-pressed', String(actif));
  }
  const box = $('#ciJournal'); if (box) box.innerHTML = ciJournalHtml();
  let l;
  try { l = await api(`/mrs/${CI_MOD.mr.id}/ci/jobs/${encodeURIComponent(jobId)}/log`); }
  catch (e) { l = { erreur: e.message }; }
  if (jeton !== CI_MOD.jeton || CI_MOD.job !== jobId) return;
  CI_MOD.journal = l;
  const b2 = $('#ciJournal'); if (!b2) return;
  b2.innerHTML = ciJournalHtml();
  const pre = $('.rv-ci-log', b2); if (pre) pre.scrollTop = pre.scrollHeight;   // l'erreur est en bas
}

/* L'extrait pour l'enquêteur : d'où il vient (dépôt, MR, branche, job), puis la fin du journal. Ce journal est écrit
   par ce que la CI a exécuté — le code de la branche, ses dépendances : il est encadré par un délimiteur tiré au
   hasard (qu'il ne peut pas refermer), avec la consigne de le lire comme des données ; les noms venus de la forge
   tiennent sur une ligne, sans de quoi imiter le cadre. La demande reste à relire avant de lancer. */
const ciUneLigne = (v) => String(v == null ? '' : v).replace(/[\r\n\t`<>]+/g, ' ').slice(0, 200).trim();
function ciDelimiteur() {
  const o = new Uint8Array(9); crypto.getRandomValues(o);
  return `JOURNAL-CI-${[...o].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}
async function ciEnqueter() {
  const m = CI_MOD.mr || {};
  const j = (CI_MOD.detail.jobs || []).find((x) => x.id === CI_MOD.job);
  const l = CI_MOD.journal;
  if (!j || !l || !l.texte) return;
  const delim = ciDelimiteur();
  const fin = l.texte.split('\n').slice(-CI_EXTRAIT_ENQUETE).join('\n').split(delim).join('');
  const tete = tr('mr.ci.investigate-head', { job: ciUneLigne(j.name), stage: ciUneLigne(j.stage) || '—', project: ciUneLigne(m.project), iid: m.iid || '', branch: ciUneLigne(m.source_branch), delim });
  const texte = `${tete}\n\n<<<${delim}\n${fin}\n${delim}>>>`;
  ciFermer();
  await enqueterSurTexte(texte);
}

document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-ci-ouvrir]');
  if (!b) return;
  e.preventDefault();
  e.stopPropagation();
  ciOuvrir(b.dataset.ciOuvrir);
});
$('#ciCorps').addEventListener('click', (e) => {
  const g = e.target.closest('[data-ci-geste]');
  if (g) { ciGeste(g); return; }
  /* `data-ci-forge-job`, PAS `data-ci-job` : ce nom-là appartient au plugin Jenkins, qui ouvre un job Jenkins au
     clic sur tout élément qui le porte. Les deux écoutaient le même clic — le journal de la forge s'ouvrait, et
     par-dessus une fenêtre « Jenkins : le job 901 est introuvable ». */
  const j = e.target.closest('[data-ci-forge-job]');
  if (j) { ciJournal(j.dataset.ciForgeJob); return; }
  if (e.target.closest('#ciEnqueter')) { ciEnqueter(); return; }
  if (e.target.closest('#ciNouveau')) { CI_MOD.nouveau = !CI_MOD.nouveau; ciRendre(); if (CI_MOD.nouveau) { const v = $('#ciVariables'); if (v) v.focus(); } return; }
  if (e.target.closest('#ciNouveauAnnuler')) { CI_MOD.nouveau = false; ciRendre(); }
});
$('#ciCorps').addEventListener('submit', (e) => {
  if (e.target.id !== 'ciNouveauForm') return;
  e.preventDefault();
  ciLancerNouveau($('#ciLancer'));
});
$('#ciRafraichir').addEventListener('click', ciCharger);
$('#ciFermer').addEventListener('click', ciFermer);
fermerAuFond('#ciModal', ciFermer, { salissable: false });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#ciModal').hidden) ciFermer(); });
