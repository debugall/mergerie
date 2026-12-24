'use strict';
// @expose ouvrirCorrectionChaine, majBaseChaine
/* LA CHAÎNE DE VALIDATION D'UNE SESSION DE CODAGE : le choix dans la fenêtre de session (des
   vérificateurs dans l'ordre où ils tourneront) et son état sur la carte — vérificateur par vérificateur,
   la base puis la branche, l'essai en cours, et « Relancer » quand elle attend l'utilisateur. */

let chaineOrdre = [];          // les vérificateurs cochés, dans l'ordre de passage
let chaineVerifiers = [];
/* Édition d'une session au code poussé dont la chaîne n'a jamais démarré : « Enregistrer et démarrer la chaîne »
   s'offre (posé par `openTaskEdit`). `chaineADemarrer` : ce bouton-là a soumis le formulaire. */
let chaineDemarrable = false;
let chaineADemarrer = false;
let chaineSkillVoulu = '';     // `<repo_id>:<nom>` du skill de diagnostic, gardé pendant que la liste se recharge
let chaineAttenduSource = null; // d'où vient le scénario attendu : 'jira' (le ticket) ou 'saisi' (tapé ici)

/* À l'ouverture de la fenêtre : la chaîne de la session (édition, duplication) ou vide. Tous les
   vérificateurs sont proposés, couvrants ou non : un vérificateur du dépôt de tests ne couvre pas le
   dépôt de l'application, et c'est justement lui qu'on veut. */
/* `scenario` : `{ actif, attendu, attendu_source }` (l'ancien `{ verifier_id, skill }` vaut « coché, sans
   consigne ») ; `verrouille` : l'étape tests a démarré, le scénario attendu ne se modifie plus. */
async function initChaineVerif(ids, skill = null, scenario = null, { verrouille = false } = {}) {
  let sk = skill;
  if (typeof sk === 'string') { try { sk = JSON.parse(sk); } catch { sk = null; } }
  chaineSkillVoulu = sk && sk.name ? `${sk.repo_id}:${sk.name}` : '';
  let sc = scenario;
  if (typeof sc === 'string') { try { sc = JSON.parse(sc); } catch { sc = null; } }
  const actif = !!(sc && sc.actif !== false && (sc.actif || sc.verifier_id));
  const caseScen = $('#taskChaineScen'); if (caseScen) { caseScen.checked = actif; caseScen.disabled = verrouille; }
  const zone = $('#taskChaineScenAttendu');
  if (zone) { zone.value = (actif && sc.attendu) || ''; zone.readOnly = verrouille; }
  chaineAttenduSource = actif && sc.attendu ? (sc.attendu_source || 'saisi') : null;
  const note = $('#taskChaineScenVerrou'); if (note) note.hidden = !verrouille;
  let brut = ids;
  if (typeof brut === 'string') { try { brut = JSON.parse(brut); } catch { brut = []; } }
  chaineOrdre = Array.isArray(brut) ? brut.map(Number).filter(Boolean) : [];
  const filtre = $('#taskChaineFiltre'); if (filtre) filtre.value = '';
  try { const d = await api('/verifiers'); chaineVerifiers = Array.isArray(d) ? d : (d.verifiers || []); } catch { chaineVerifiers = []; }
  chaineOrdre = chaineOrdre.filter((id) => chaineVerifiers.some((v) => v.id === id));
  rendreChaineVerif();
}
function rendreChaineVerif() {
  const el = $('#taskChaineList');
  if (!el) return;
  if (!chaineVerifiers.length) { el.innerHTML = `<p class="muted">${esc(tr('task.chaine.none'))}</p>`; majChaineVerif(); return; }
  el.innerHTML = chaineVerifiers.map((v) => {
    const rang = chaineOrdre.indexOf(v.id);
    return `<label class="task-chaine-row" data-nom="${esc(String(v.name || '').toLowerCase())}"><input type="checkbox" class="task-chaine-pick" value="${v.id}"${rang >= 0 ? ' checked' : ''} />
      <span class="task-chaine-rang">${rang >= 0 ? `${rang + 1}.` : ''}</span> <span>${esc(v.name)}</span></label>`;
  }).join('');
  filtrerChaineVerif();
  majChaineVerif();
  majSkillChaine();
}
/* Les skills du dépôt de tests : ceux des dépôts que couvrent les vérificateurs cochés. */
async function majSkillChaine() {
  const ligne = $('#taskChaineSkillRow'); const sel = $('#taskChaineSkill');
  if (!ligne || !sel) return;
  ligne.hidden = !chaineOrdre.length;
  const rangeeScen = $('#taskChaineScenRow'); if (rangeeScen) rangeeScen.hidden = !chaineOrdre.length;
  if (!chaineOrdre.length) { const b = $('#taskChaineScenBox'); if (b) b.hidden = true; return; }
  const boite = $('#taskChaineScenBox');
  if (boite) boite.hidden = !$('#taskChaineScen').checked;
  majInfoDepotsTests();
  const repos = [...new Set(chaineVerifiers.filter((v) => chaineOrdre.includes(v.id))
    .flatMap((v) => (v.repos || []).map((r) => r.repo_id)))];
  let skills = [];
  try { const d = await api(`/skills?repos=${repos.join(',')}`); skills = (d.items || []).filter((x) => x.kind === 'skill' && x.source === 'repo'); } catch { skills = []; }
  sel.innerHTML = `<option value="">${esc(tr('task.chaine.skill.none'))}</option>`
    + skills.map((x) => `<option value="${esc(`${x.repo_id}:${x.name}`)}">${esc(x.name)} — ${esc(x.project || '')}</option>`).join('');
  sel.value = skills.some((x) => `${x.repo_id}:${x.name}` === chaineSkillVoulu) ? chaineSkillVoulu : '';
}
/* LA LIGNE D'INFORMATION SOUS LA CASE : les dépôts de tests que la chaîne cochée retiendra, et le chemin de
   leur clone local — ou que les tests iront dans les dépôts de la session. Calculée par le serveur, avec la
   même règle que l'étape (surcharge du vérificateur, sinon le réglage commun ; hors dépôts de la session). */
let infoTestsSeq = 0;
async function majInfoDepotsTests() {
  const el = $('#taskChaineScenInfo');
  if (!el || !$('#taskChaineScen') || !$('#taskChaineScen').checked || !chaineOrdre.length) { if (el) el.textContent = ''; return; }
  const seq = ++infoTestsSeq;
  const repos = (typeof readTargetRows === 'function' ? readTargetRows() : []).map((x) => x.repo_id);
  let d;
  try { d = await api(`/chaine/depots-tests?verifiers=${chaineOrdre.join(',')}&repos=${repos.join(',')}`); } catch (e) { d = { erreur: e.message, depots: [] }; }
  if (seq !== infoTestsSeq) return;
  if (d.erreur) { el.textContent = d.erreur; return; }
  el.textContent = d.depots.length
    ? tr('task.chaine.scen.repos-info', { list: d.depots.map((x) => tr(x.forge_ok ? 'task.chaine.scen.repo-mr' : 'task.chaine.scen.repo-no-forge', { repo: x.project })).join(' · ') })
    : tr('task.chaine.scen.repos-none');
}
/* Ce qui part au serveur : la case, et le scénario attendu avec sa source — `jira` tant qu'il est tel que le
   ticket l'a donné, `saisi` dès qu'on y touche. */
function chaineScenarioValeur() {
  if (!chaineOrdre.length || !$('#taskChaineScen') || !$('#taskChaineScen').checked) return null;
  const attendu = (($('#taskChaineScenAttendu') || {}).value || '').trim();
  return { actif: true, attendu: attendu || null, attendu_source: attendu ? (chaineAttenduSource || 'saisi') : null };
}
/* Le scénario attendu lu dans un ticket (`&&? …`) : posé dans la zone, la case cochée s'il y a une chaîne. */
function poserAttenduJira(texte) {
  const zone = $('#taskChaineScenAttendu');
  if (!zone || !String(texte || '').trim() || zone.readOnly) return;
  zone.value = String(texte).trim();
  chaineAttenduSource = 'jira';
  const c = $('#taskChaineScen'); if (c && chaineOrdre.length) { c.checked = true; majSkillChaine(); }
}
$('#taskChaineScen') && $('#taskChaineScen').addEventListener('change', () => majSkillChaine());
$('#taskChaineScenAttendu') && $('#taskChaineScenAttendu').addEventListener('input', () => { chaineAttenduSource = 'saisi'; });
$('#targetRows') && $('#targetRows').addEventListener('change', () => majInfoDepotsTests());
function chaineSkillValeur() {
  const v = ($('#taskChaineSkill') || {}).value || '';
  const i = v.indexOf(':');
  return chaineOrdre.length && i > 0 ? { repo_id: Number(v.slice(0, i)), name: v.slice(i + 1) } : null;
}
// Le filtre CACHE des lignes sans rien décocher.
function filtrerChaineVerif() {
  const q = (($('#taskChaineFiltre') || {}).value || '').toLowerCase().trim();
  $$('#taskChaineList .task-chaine-row').forEach((r) => { r.hidden = !!q && !r.dataset.nom.includes(q); });
}
/* Une chaîne choisie : l'auto-push se coche (on vérifie du code poussé) et « Vérifier après » s'efface —
   la chaîne le remplace, les deux ensemble vérifieraient deux fois. */
function majChaineVerif() {
  const f = $('#taskForm');
  const actif = chaineOrdre.length > 0;
  const sel = $('#taskVerifier');
  const ligne = sel && sel.closest('label');
  if (ligne) ligne.hidden = actif;
  if (actif && sel && sel.value) sel.value = '';
  if (actif && f && f.auto_push && !f.auto_push.checked) f.auto_push.checked = true;
  if (taskKind === 'local') majGitLocal('local');   // hors dépôt : la chaîne verrouille l'auto-push
  majBoutonChaine();
}
// Visible en édition d'une session dont la chaîne peut démarrer ; actif dès qu'un vérificateur est coché.
function majBoutonChaine() {
  const b = $('#taskSubmitChaine');
  if (!b) return;
  b.hidden = !(editingTaskId && chaineDemarrable && taskKind === 'code');
  b.disabled = !chaineOrdre.length;
}
$('#taskSubmitChaine') && $('#taskSubmitChaine').addEventListener('click', () => {
  if (!chaineOrdre.length) return;
  chaineADemarrer = true;
  $('#taskForm').requestSubmit();
});
const chaineVerifValeur = () => [...chaineOrdre];
$('#taskChaineSkill') && $('#taskChaineSkill').addEventListener('change', (e) => { chaineSkillVoulu = e.target.value; });

$('#taskChaineFiltre') && $('#taskChaineFiltre').addEventListener('input', filtrerChaineVerif);
$('#taskChaineList') && $('#taskChaineList').addEventListener('change', (e) => {
  const c = e.target.closest && e.target.closest('.task-chaine-pick');
  if (!c) return;
  const id = Number(c.value);
  chaineOrdre = chaineOrdre.filter((x) => x !== id);
  if (c.checked) chaineOrdre.push(id);
  rendreChaineVerif();
});
// Décocher l'auto-push retire la chaîne : elle ne pourrait rien vérifier.
document.addEventListener('change', (e) => {
  if (!e.target.closest || !e.target.matches('#taskForm [name="auto_push"]') || e.target.checked || !chaineOrdre.length) return;
  chaineOrdre = [];
  rendreChaineVerif();
  toast(tr('task.chaine.dropped'));
});

/* ---------- Sur la carte ---------- */

const CHAINE_ICONE = { pass: '✓', broken: '✗', running: '⟳', queued: '…', todo: '·', waiting: '·' };
/* L'ÉTAPE TESTS SUR LA CARTE : ce qui a été écrit, où, par quel vérificateur c'est prouvé, et la merge request
   d'un dépôt de tests (brouillon jusqu'au vert, puis prête). Un bloc par dépôt touché ; « Demandé / Écrit » quand l'utilisateur a donné un scénario
   attendu ; ambre pour ce qui demande un regard (un test existant modifié, du code touché à cette étape). Un
   « déjà couvert » dit les tests cités et la raison — jamais « couverture prouvée » : le contrôle prouve que
   le test existe, pas qu'il exerce le changement ; c'est pourquoi il attend qu'un humain confirme. */
const comptesFichiers = (d) => [['ajoutes', 'added'], ['modifies', 'modified'], ['supprimes', 'deleted']]
  .filter(([k]) => d[k].length).map(([k, cle]) => tr(`task.chaine.tests.${cle}`, { n: d[k].length, count: d[k].length })).join(', ');
function depotTestsHtml(taskId, d) {
  const ou = d.zone === 'tests'
    ? `<code>${esc(d.branche)}</code>${d.mr_url ? ` · <a href="${esc(safeUrl(d.mr_url))}" target="_blank" rel="noopener">!${esc(String(d.mr_iid))}</a>
      <span class="tag task-tests-mr is-${d.mr_pret ? 'prete' : 'brouillon'}">${esc(tr(d.mr_pret ? 'task.chaine.tests.mr-ready' : 'task.chaine.tests.mr-draft'))}</span>` : ''}${d.mr_erreur
      ? ` <span class="tag stale" title="${esc(d.mr_erreur)}">${esc(tr('task.chaine.tests.mr-error'))}</span>` : ''}`
    : `${d.mr_url ? `<a href="${esc(safeUrl(d.mr_url))}" target="_blank" rel="noopener">!${esc(String(d.mr_iid))}</a>` : ''}`;
  return `<div class="task-tests-depot" data-tests-depot="${d.repo_id}">
    <span class="task-tests-zone is-${esc(d.zone)}">${esc(tr(`task.chaine.tests.zone.${d.zone}`))}</span>
    <strong>${esc(d.project)}</strong> <span class="muted">${esc(comptesFichiers(d) || tr('task.chaine.tests.nothing'))}</span> ${ou}
    ${d.sha_final ? `<button type="button" class="btn btn-sm" data-tests-diff="${taskId}" data-repo="${d.repo_id}"><svg class="ico ico-sm"><use href="#i-eye"/></svg>${esc(tr('mr.btn.diff'))}</button>` : ''}
  </div>`;
}
/* « POINTS D'ATTENTION » (et non « À faire » : rien ne se coche, et la chaîne peut être validée) : ce qui demande ton regard dans les tests, chaque entrée avec son geste — un commit de tests à relire,
   un test existant modifié (son diff), du code touché à l'étape tests. Rien à faire : pas de bloc. */
function aFaireTestsHtml(taskId, sc) {
  const items = [];
  for (const d of sc.depots) {
    if (d.relu === false) {
      items.push(`<li><span>${esc(tr('task.chaine.todo.review', { repo: d.project }))}</span>${d.sha_final ? ` <button type="button" class="btn btn-sm" data-tests-diff="${taskId}" data-repo="${d.repo_id}"><svg class="ico ico-sm"><use href="#i-eye"/></svg>${esc(tr('mr.btn.diff'))}</button>` : ''}</li>`);
    }
    for (const f of [...d.modifies, ...d.supprimes].filter((x) => d.tests.includes(x))) {
      items.push(`<li><button type="button" class="tag task-tests-alerte" data-tests-diff="${taskId}" data-repo="${d.repo_id}" data-path="${esc(f)}" title="${esc(f)}">${esc(tr('task.chaine.tests.existing-changed'))} · ${esc(f.split('/').pop())}</button></li>`);
    }
  }
  for (const c of sc.code_modifie) {
    items.push(`<li><span class="tag task-tests-alerte" title="${esc(c.fichiers.join('\n'))}">${esc(tr('task.chaine.tests.code-changed', { sha: String(c.sha || '').slice(0, 8), repo: c.project || '' }))}</span></li>`);
  }
  return items.length ? `<div class="task-chaine-afaire"><span class="task-chaine-afaire-titre">${esc(tr('task.chaine.todo.title'))}</span><ul>${items.join('')}</ul></div>` : '';
}
/* « COUVERT SELON L'IA — À CONFIRMER » : l'agent n'a rien écrit et cite des tests existants. Rien ne se valide sur sa
   parole : les fichiers cités (chacun s'ouvre), sa raison, un fait relevé sans IA — le fichier n'a pas bougé entre la
   base et la branche, il passait donc déjà sans le changement —, puis Confirmer, ou Rejeter avec une raison
   (obligatoire), qui part dans la reprise de l'écriture. */
function couvertAConfirmerHtml(taskId, sc) {
  const c = sc.couvert;
  const fichiers = c.par.map((p) => {
    const ouvrir = p.repo_id ? `<button type="button" class="btn btn-sm" data-tests-diff="${taskId}" data-repo="${p.repo_id}" data-path="${esc(p.chemin)}"><svg class="ico ico-sm"><use href="#i-eye"/></svg>${esc(tr('task.chaine.couvert.voir'))}</button>` : '';
    const fait = p.inchange === true ? `<span class="tag task-tests-alerte" title="${esc(tr('task.chaine.couvert.inchange-title'))}">${esc(tr(c.base_verte ? 'task.chaine.couvert.inchange-base' : 'task.chaine.couvert.inchange'))}</span>` : '';
    return `<li><code>${esc(`${p.project}:${p.chemin}`)}</code> ${ouvrir} ${fait}</li>`;
  }).join('');
  return `<div class="task-tests-a-confirmer" data-couvert-task="${taskId}">
    <span class="task-chaine-afaire-titre">${esc(tr('task.chaine.couvert.titre'))}</span>
    <ul>${fichiers}</ul>
    ${c.raison ? `<span class="task-chaine-preuve">${esc(tr('task.chaine.couvert.raison-agent', { raison: c.raison }))}</span>` : ''}
    <textarea rows="2" maxlength="2000" data-couvert-raison data-garde-texte="couvert-${taskId}" placeholder="${esc(tr('task.chaine.couvert.rejet-ph'))}" aria-label="${esc(tr('task.chaine.couvert.rejet-ph'))}"></textarea>
    <div class="task-tests-a-confirmer-gestes">
      <button type="button" class="btn btn-sm btn-primary" data-couvert-decision="confirmer" data-task="${taskId}">${esc(tr('task.chaine.couvert.confirmer'))}</button>
      <button type="button" class="btn btn-sm" data-couvert-decision="rejeter" data-task="${taskId}" disabled>${esc(tr('task.chaine.couvert.rejeter'))}</button>
    </div>
  </div>`;
}
document.addEventListener('input', (e) => {
  const zone = e.target.closest && e.target.closest('[data-couvert-task] [data-couvert-raison]');
  const btn = zone && zone.closest('[data-couvert-task]').querySelector('[data-couvert-decision="rejeter"]');
  if (btn) btn.disabled = !zone.value.trim();
});
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-couvert-decision]');
  if (!b || b.disabled) return;
  const zone = b.closest('[data-couvert-task]').querySelector('[data-couvert-raison]');
  const decision = b.dataset.couvertDecision;
  try {
    await busy(b, () => api(`/tasks/${b.dataset.task}/chaine/couvert`, { method: 'POST', body: { decision, raison: zone ? zone.value : '' } }));
    if (zone) zone.value = '';
    toast(tr(decision === 'confirmer' ? 'task.chaine.couvert.confirme' : 'task.chaine.couvert.rejete'));
  } catch (err) { toast(explainError(err.message), true); }
  loadTasks();
});
function scenarioChaineHtml(taskId, sc) {
  if (!sc) return '';
  // L'en-tête dit l'issue ; ce qui est en cours (écriture, correction, rejeu) est dans la phrase du haut.
  let statut = '';
  if (sc.final === 'couvert') statut = `<span class="tag task-chaine-diag is-branche">${esc(tr('task.chaine.tests.covered'))}</span>`;
  else if (sc.a_confirmer) statut = `<span class="tag task-tests-alerte">${esc(tr('task.chaine.tests.covered-confirm'))}</span>`;
  else if (sc.final === 'vert') statut = `<span class="tag task-chaine-diag is-branche">${esc(tr('task.chaine.tests.green'))}</span>`;
  const couvert = sc.a_confirmer && sc.couvert ? couvertAConfirmerHtml(taskId, sc) : (sc.couvert ? `<div class="task-tests-couvert">${sc.couvert.par.map((p) => `<span class="tag">${esc(tr('task.chaine.tests.covered-by', { repo: p.project, path: p.chemin }))}</span>`).join(' ')}
    ${sc.couvert.raison ? `<span class="task-chaine-preuve">${esc(sc.couvert.raison)}</span>` : ''}
    ${sc.couvert.confirme_par || sc.couvert.confirme_at ? `<span class="muted">${esc(tr('task.chaine.couvert.confirme-par', { who: sc.couvert.confirme_par || '—', when: sc.couvert.confirme_at ? fmtDateHour(sc.couvert.confirme_at) : '' }))}</span>` : ''}</div>` : '');
  // Une seule liste des fichiers écrits, chacun avec ce qui lui est arrivé.
  const marque = (cle) => `<span class="task-tests-marque is-${cle}">${esc(tr(`task.chaine.tests.mark.${cle}`))}</span>`;
  const ecrits = sc.depots.flatMap((d) => [...d.ajoutes.map((f) => [d, f, 'new']), ...d.modifies.map((f) => [d, f, 'modified']), ...d.supprimes.map((f) => [d, f, 'deleted'])]);
  const ouvert = demandeEcritOuvert.has(taskId);
  const demande = sc.attendu ? `<details class="task-tests-demande" data-tests-demande="${taskId}"${ouvert ? ' open' : ''}>
      <summary>${esc(tr('task.chaine.tests.asked-written'))}</summary>
      <div class="task-tests-colonnes"><div><h5>${esc(tr('task.chaine.tests.asked'))}</h5><pre>${esc(sc.attendu)}</pre></div>
      <div><h5>${esc(tr('task.chaine.tests.written'))}</h5>${ecrits.length || sc.couvert
        ? `<ul>${ecrits.length
          ? ecrits.map(([d, f, cle]) => `<li><code>${esc(`${d.project}:${f}`)}</code> ${marque(cle)}</li>`).join('')
          : sc.couvert.par.map((p) => `<li><code>${esc(`${p.project}:${p.chemin}`)}</code></li>`).join('')}</ul>`
        : `<p class="muted">${esc(tr('task.chaine.tests.nothing-yet'))}</p>`}</div></div>
    </details>` : '';
  return `<div class="task-chaine-scenario">
    <div class="task-tests-tete"><span class="task-chaine-nom">${esc(tr('task.chaine.tests.label'))}</span> ${statut}</div>
    ${sc.erreur ? `<span class="task-chaine-erreur">${esc(sc.erreur)}</span>` : ''}
    ${aFaireTestsHtml(taskId, sc)}${couvert}${sc.depots.map((d) => depotTestsHtml(taskId, d)).join('')}${demande}
  </div>`;
}
/* La cellule « avec les tests » d'un vérificateur : son rejeu après l'écriture, ouvert sur son rapport. */
function rejeuChaineHtml(sc, verifierId) {
  const r = sc && sc.rejeu && sc.rejeu.find((x) => x.verifier_id === verifierId);
  return r ? coteChaineHtml('tests', r) : '';
}
/* LA CHAÎNE SUR LA CARTE, en quatre étages, du plus urgent au plus ancien :
   1. une phrase — ce qui se passe maintenant, ou ce qui t'attend — et les gestes ;
   2. la grille des vérificateurs (base, branche, avec les tests), une ligne chacun ;
   3. les tests : « À faire » d'abord (ce qui demande ton regard, chaque entrée avec son action), puis où ils sont ;
   4. l'historique, replié : les diagnostics, corrections et mises à jour avec la base déjà conclus.
   Un fait passé ne se montre plus à côté de l'état présent : « diagnostic : la base » sous une branche verte
   faisait croire à un rouge. */
const CHAINE_COTE_LIBELLE = { base: 'task.chaine.base', head: 'task.chaine.head', tests: 'task.chaine.tests' };
const ACTIF_CHAINE = new Set(['running', 'queued']);
function maintenantChaine(c) {
  const sc = c.scenario;
  if (c.maj && c.maj.en_cours) return tr('task.chaine.maj-running', { base: c.maj.base });
  const d = c.steps.find((s) => s.diag && s.diag.en_cours);
  if (d) return tr(d.diag.corriger ? 'task.chaine.now.fixing' : 'task.chaine.now.diag', { name: d.verifier_name || '?', n: d.diag.rounds, max: d.diag.max });
  if (sc && sc.en_cours === 'ecrire') return tr('task.chaine.tests.writing');
  if (sc && sc.en_cours === 'corriger') return tr('task.chaine.tests.fixing', { n: sc.corrections, max: sc.max });
  for (const s of c.steps) {
    const rejeu = sc && sc.rejeu ? sc.rejeu.find((x) => x.verifier_id === s.verifier_id) : null;
    for (const [quoi, cote] of [['base', s.base], ['head', s.head], ['tests', rejeu]]) {
      if (!cote || !ACTIF_CHAINE.has(cote.etat)) continue;
      const essai = cote.essai > 1 ? ` · ${tr('task.chaine.attempt', { n: cote.essai })}` : '';
      return `${tr(cote.etat === 'queued' ? 'task.chaine.now.queued' : 'task.chaine.now.running', { name: s.verifier_name || '?', cote: tr(CHAINE_COTE_LIBELLE[quoi]) })}${essai}`;
    }
  }
  if (c.status !== 'attention') return '';
  const base = c.steps.find((s) => s.base.etat === 'broken');
  if (base) return tr('task.chaine.now.base-broken', { name: base.verifier_name || '?' });
  const head = c.steps.find((s) => s.head.etat === 'broken');
  if (head) return tr('task.chaine.now.head-broken', { name: head.verifier_name || '?' });
  if (sc && sc.a_confirmer) return tr('task.chaine.now.covered-confirm');
  if (sc && sc.erreur) return tr('task.chaine.now.tests-error');
  return c.steps.some((s) => s.erreur) ? tr('task.chaine.now.error') : '';
}
function coteChaineHtml(quoi, c) {
  const essai = (c.etat === 'running' || c.etat === 'queued' || c.etat === 'todo') && c.essai > 1 ? ` ${tr('task.chaine.attempt', { n: c.essai })}` : '';
  const titre = tr(`task.chaine.state.${c.etat}`);
  const lien = c.verification_id ? ` data-chaine-verif="${c.verification_id}" role="button" tabindex="0"` : '';
  return `<span class="task-chaine-cote is-${esc(c.etat)}" title="${esc(`${tr(CHAINE_COTE_LIBELLE[quoi])} : ${titre}`)}"${lien}>${esc(tr(CHAINE_COTE_LIBELLE[quoi]))} ${CHAINE_ICONE[c.etat] || '·'}${esc(essai)}</span>`;
}
/* Le diagnostic qui EXPLIQUE un rouge présent : sa cause, et sa preuve dessous (deux lignes, le reste au survol). */
function diagPresentHtml(d) {
  if (!d || d.en_cours || !d.cause || d.cause === 'branche') return '';
  return `<span class="tag task-chaine-diag is-${esc(d.cause)}">${esc(tr(`task.chaine.diag.cause.${d.cause}`))}</span>`
    + (d.preuve ? `<span class="task-chaine-preuve" title="${esc(d.preuve)}">${esc(d.preuve)}</span>` : '');
}
// « commit poussé <sha> » / « aucun commit » : ce qu'un tour fini a laissé sur la branche.
const pousseHtml = (d) => (d.pousse == null ? '' : `<span class="tag ${d.pousse ? 'verify ok' : 'muted'} task-chaine-pousse">${esc(d.pousse ? tr('cockpit.wf.diag.pushed', { sha: d.sha || '' }) : tr('cockpit.wf.diag.no-commit'))}</span>`);
/* La dernière mise à jour avec la base, conclue : le commit poussé — par Mergerie (merge propre) ou par l'agent. */
function majChaineHtml(m) {
  if (!m || !m.base || m.en_cours) return '';
  if (m.conflits && m.agent_pousse != null) {
    return `<span class="tag ${m.agent_pousse ? 'verify ok' : 'muted'} task-chaine-maj">${esc(tr(m.agent_pousse ? 'task.chaine.maj-agent-pushed' : 'task.chaine.maj-agent-none', { base: m.base }))}</span>`;
  }
  return m.sha ? `<span class="tag verify ok task-chaine-maj">${esc(tr('task.chaine.maj-pushed', { base: m.base, sha: m.sha }))}</span>` : '';
}
/* L'historique : ce qui est conclu, le plus récent d'abord. Un diagnostic qui explique un rouge présent reste
   dans la grille, pas ici. */
function historiqueChaine(c) {
  const entrees = [];
  c.steps.forEach((s) => {
    const d = s.diag;
    if (!d || d.en_cours || (!d.cause && d.pousse == null)) return;
    if (s.head.etat === 'broken' && d.cause && d.cause !== 'branche') return;
    const quoi = tr(d.corriger ? 'task.chaine.histo.fix' : 'task.chaine.histo.diag');
    const cause = d.cause ? ` <span class="tag task-chaine-diag is-${esc(d.cause)}">${esc(tr(`task.chaine.diag.cause.${d.cause}`))}</span>` : '';
    entrees.push({ at: d.at, html: `<span class="task-chaine-histo-quoi">${esc(s.verifier_name || '?')} · ${esc(quoi)}</span>${cause} ${pousseHtml(d)}${d.preuve ? `<span class="task-chaine-preuve">${esc(d.preuve)}</span>` : ''}` });
  });
  const m = majChaineHtml(c.maj);
  if (m) entrees.push({ at: c.maj.at, html: `<span class="task-chaine-histo-quoi">${esc(tr('task.chaine.histo.maj'))}</span> ${m}` });
  return entrees.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
}
function chaineHtml(t) {
  const c = t && t.chaine;
  if (!c || !c.steps || !c.steps.length) return '';
  const sc = c.scenario;
  const avecTests = !!(sc && sc.rejeu && sc.rejeu.length);
  const etapes = c.steps.map((s) => `<li class="task-chaine-etape">
      <span class="task-chaine-nom">${esc(s.verifier_name || '?')}</span>
      ${coteChaineHtml('base', s.base)} ${coteChaineHtml('head', s.head)} ${avecTests ? rejeuChaineHtml(sc, s.verifier_id) || '<span></span>' : ''}
      ${s.head.etat === 'broken' ? diagPresentHtml(s.diag) : ''}
      ${s.erreur ? `<span class="task-chaine-erreur">${esc(s.erreur)}</span>` : ''}
    </li>`).join('');
  /* Les gestes, un seul primaire : mettre à jour avec la base (branche en retard), sinon corriger (rien n'a changé
     depuis le rouge), sinon relancer. */
  const aCorriger = c.status === 'attention' ? c.steps.findIndex((s) => s.corrigeable) : -1;
  const r = c.status === 'attention' ? c.retard : null;
  const maj = r
    ? `<button type="button" class="btn btn-sm btn-primary" data-chaine-maj="${t.id}" title="${esc(tr('task.chaine.maj-title', { base: r.base }))}">${svgIco('merge')}${esc(tr('task.chaine.maj-n', { base: r.base, n: r.commits, count: r.commits }))}</button>${r.conflits ? ` <span class="tag muted task-chaine-maj-conflits">${esc(tr('task.chaine.maj-conflicts'))}</span>` : ''}` : '';
  const corriger = aCorriger >= 0
    ? `<button type="button" class="btn btn-sm${c.rejeu_sans_changement && !r ? ' btn-primary' : ''}" data-chaine-corriger="${t.id}" data-index="${aCorriger}" title="${esc(tr('task.chaine.fix-title'))}">${svgIco('bot')}${esc(tr('task.chaine.fix'))}</button>` : '';
  const relancer = c.status === 'attention'
    ? `<button type="button" class="btn btn-sm" data-chaine-relancer="${t.id}"${c.rejeu_sans_changement ? ` title="${esc(tr('task.chaine.relaunch-same-title'))}"` : ''}>${esc(tr(c.rejeu_sans_changement ? 'task.chaine.relaunch-same' : 'task.chaine.relaunch'))}</button>` : '';
  const maintenant = maintenantChaine(c);
  const histo = historiqueChaine(c);
  const histoOuvert = chaineDepliees.has(t.id);
  const historique = histo.length ? `<details class="task-chaine-histo" data-chaine-histo="${t.id}"${histoOuvert ? ' open' : ''}>
      <summary>${esc(tr('task.chaine.histo.title', { n: histo.length }))}</summary>
      <ol>${histo.map((e) => `<li>${e.at ? `<span class="muted task-chaine-histo-quand">${esc(depuis(e.at))}</span>` : ''}${e.html}</li>`).join('')}</ol>
    </details>` : '';
  return `<div class="task-chaine is-${esc(c.status)}" data-chaine-task="${t.id}">
    <div class="task-chaine-tete"><span class="task-chaine-titre">${esc(tr(`task.chaine.status.${c.status}`))}</span>
      ${maintenant ? `<span class="task-chaine-maintenant">${c.status === 'running' ? '<span class="task-chaine-pulse"></span>' : ''}${esc(maintenant)}</span>` : ''}
      <span class="task-chaine-gestes">${maj} ${corriger} ${relancer}</span></div>
    <ol class="task-chaine-etapes${avecTests ? ' avec-tests' : ''}">${etapes}</ol>
    ${scenarioChaineHtml(t.id, sc)}${historique}</div>`;
}
// « Demandé / Écrit » ouvert : le choix tient au rafraîchissement de la liste.
const demandeEcritOuvert = new Set();
document.addEventListener('toggle', (e) => {
  const d = e.target && e.target.closest && e.target.closest('[data-tests-demande]');
  if (!d) return;
  const id = Number(d.dataset.testsDemande);
  if (d.open) demandeEcritOuvert.add(id); else demandeEcritOuvert.delete(id);
}, true);
// « Voir le diff » d'un dépôt touché à l'étape tests — ou d'un seul fichier (un test existant modifié).
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-tests-diff]');
  if (!b) return;
  await openSessionDiff(`/tasks/${b.dataset.testsDiff}/chaine/tests/${b.dataset.repo}`);
  if (b.dataset.path && typeof selectFile === 'function') selectFile(b.dataset.path);
});
// L'historique ouvert le reste au rafraîchissement de la liste.
const chaineDepliees = new Set();
document.addEventListener('toggle', (e) => {
  const d = e.target && e.target.closest && e.target.closest('[data-chaine-histo]');
  if (!d) return;
  const id = Number(d.dataset.chaineHisto);
  if (d.open) chaineDepliees.add(id); else chaineDepliees.delete(id);
}, true);
document.addEventListener('click', async (e) => {
  const v = e.target.closest && e.target.closest('[data-chaine-verif]');
  if (v) { openVerifyReport(Number(v.dataset.chaineVerif)); return; }
  const m = e.target.closest && e.target.closest('[data-chaine-maj]');
  if (m) { majBaseChaine(Number(m.dataset.chaineMaj), m); return; }
  const f = e.target.closest && e.target.closest('[data-chaine-corriger]');
  if (f) { ouvrirCorrectionChaine(Number(f.dataset.chaineCorriger), Number(f.dataset.index), f); return; }
  const b = e.target.closest && e.target.closest('[data-chaine-relancer]');
  if (!b) return;
  try {
    await busy(b, () => api(`/tasks/${b.dataset.chaineRelancer}/chaine/relancer`, { method: 'POST' }));
    toast(tr('task.chaine.relaunched'));
  } catch (err) { toast(explainError(err.message), true); }
  loadTasks();
});

/* « CORRIGER AVEC L'AGENT » : le prompt qui partira, relu et ajusté avant le lancement. La carte et la frise (Dev IA,
   Supervision) ouvrent la même fenêtre. `bouton` : celui qui l'a ouverte, en attente pendant la lecture. */
const correctionChaine = { taskId: null, index: 0, origine: '' };
async function ouvrirCorrectionChaine(taskId, index, bouton = null) {
  let d;
  try { d = await busy(bouton, () => api(`/tasks/${taskId}/chaine/corriger?index=${Number(index) || 0}`)); }
  catch (err) { toast(explainError(err.message), true); return; }
  Object.assign(correctionChaine, { taskId, index: Number(index) || 0, origine: d.consigne || '' });
  $('#chaineCorrigerTitre').textContent = d.verifier_name ? tr('task.chaine.fix.modal-title-of', { name: d.verifier_name }) : tr('task.chaine.fix.modal-title');
  $('#chaineCorrigerConsigne').value = correctionChaine.origine;
  $('#chaineCorrigerModal').hidden = false;
  $('#chaineCorrigerConsigne').focus();
  $('#chaineCorrigerConsigne').setSelectionRange(0, 0);
  $('#chaineCorrigerConsigne').scrollTop = 0;
}
const fermerCorrectionChaine = () => { $('#chaineCorrigerModal').hidden = true; };
$('#chaineCorrigerAnnuler').addEventListener('click', fermerCorrectionChaine);
$('#chaineCorrigerReset').addEventListener('click', () => { $('#chaineCorrigerConsigne').value = correctionChaine.origine; });
$('#chaineCorrigerGo').addEventListener('click', async (e) => {
  const { taskId, index } = correctionChaine;
  try {
    await busy(e.currentTarget, () => api(`/tasks/${taskId}/chaine/corriger`, { method: 'POST', body: { index, consigne: $('#chaineCorrigerConsigne').value } }));
    fermerCorrectionChaine();
    toast(tr('task.chaine.fixing'));
  } catch (err) { toast(explainError(err.message), true); return; }
  if ($('#tab-task.active.vue-cockpit')) loadCockpit(); else loadTasks();
  refreshStatus();
});

/* « METTRE À JOUR AVEC LA BASE ET RELANCER » : la carte et la frise. Le merge propre part sans IA ; en conflit, la
   session les résout. Dans les deux cas, la chaîne rejoue la branche ensuite. */
async function majBaseChaine(taskId, bouton = null) {
  try {
    const r = await busy(bouton, () => api(`/tasks/${taskId}/chaine/maj-base`, { method: 'POST' }));
    const base = (r.maj_resultat && r.maj_resultat.base) || '';
    toast(tr(r.maj_resultat && r.maj_resultat.conflits ? 'task.chaine.maj-agent' : 'task.chaine.maj-done', { base }));
  } catch (err) { toast(explainError(err.message), true); }
  if ($('#tab-task.active.vue-cockpit')) loadCockpit(); else loadTasks();
  refreshStatus();
}
