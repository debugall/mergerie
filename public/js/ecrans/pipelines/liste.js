'use strict';
/* Dev IA → Pipelines : la liste. En tête ce qui attend quelqu'un (« À toi », avec la réponse sur place), puis ce
   qui tourne (une ligne compacte par lancement : les nœuds parcourus, dans l'ordre), et les pipelines — recherche,
   déclencheur, dernier lancement, gestes par ligne. Les lancements finis ou arrêtés se déplient SOUS leur pipeline
   (les dix derniers ; « Tout voir » pour l'historique entier). Ce fichier tient l'état commun de l'écran (`PL`), sa
   relecture périodique et le rendu ; les gestes vivent dans `gestes.js`.

   UN GESTE SE VOIT TOUT DE SUITE. Répondre à un « à toi », arrêter, lancer : l'écran prend l'effet attendu au clic
   (`partis`, `arretes`, `partants`) sans attendre le serveur ; sa réponse confirme, ou défait et dit pourquoi.

   RELU, PAS RÉÉCRIT. Toutes les trois secondes tant qu'un lancement est ouvert et que l'écran est affiché, toutes
   les quinze sinon (un déclencheur automatique peut partir seul). Chaque section compare son HTML à celui d'avant :
   rien n'a changé, rien ne bouge — ni le champ de recherche, ni une réponse en cours de frappe. */
// @expose plActiver, plAfficherListe, plCharger

const PL = {
  pipelines: [], ouverts: [], modeles: null, origines: {}, catalogue: null,
  charge: false, seq: 0, tic: 0, html: {}, nAToi: -1,
  deplies: new Map(),    // pipeline déplié → { runs, total } : ses lancements finis ou arrêtés
  partis: new Set(),     // « à toi » auxquels on vient de répondre (voir `plCleAToi`)
  arretes: new Set(),    // lancements qu'on vient d'arrêter
  partants: [],          // lancements demandés, pas encore créés : { nom }
  actif: false,   // suit `pipelinesActifs` de /api/status (la politique peut les couper)
};
/* ACTIVÉS OU NON (Réglages → Général). Coupés : plus aucune relecture, rien dans le cockpit, la palette ni le bouton
   d'un ticket — l'écran d'avant les pipelines. Rallumés : on relit tout de suite ce qui est ouvert. */
function plActiver(on) {
  const avant = PL.actif;
  PL.actif = !!on;
  if (!PL.actif) { PL.pipelines = []; PL.ouverts = []; }
  if (PL.actif && !avant) plChargerOuverts();
}
/* Les gestes de l'écran, par nom : `data-action="pl-…"` sur un bouton mène ici (voir `gestes.js`). */
const PL_ACTIONS = {};

const plIci = () => !!$('#tab-task.active.vue-pipelines');
const plSurLancement = () => plIci() && !$('#plLancement').hidden;
/* LES NŒUDS DE PLUGIN : leurs libellés sont dans le dictionnaire du plugin (`<plugin>.node.<id>.name`…), l'éditeur
   les lit sous les noms du cœur (`pl.noeud.<type>.nom`…). Le catalogue les sert déjà traduits (`textes`, lus côté
   serveur) ; on les pose, langue par langue, sans jamais écraser un libellé du cœur (`pl.choix.*`, `pl.sortie.*` sont
   partagés). */
function plAliasPlugins(cat) {
  for (const d of (cat && cat.types) || []) {
    for (const [lang, textes] of Object.entries(d.textes || {})) {
      const dict = I18Nrt.dict[lang];
      if (!dict) continue;
      for (const [cle, texte] of Object.entries(textes)) if (dict[cle] == null) dict[cle] = texte;
    }
  }
}
async function plCatalogue() {
  if (!PL.catalogue) { PL.catalogue = await api('/pipeline-node-types'); plAliasPlugins(PL.catalogue); }
  return PL.catalogue;
}
const plNomType = (type) => (type ? tr(`pl.noeud.${type}.nom`) : tr('plui.decl.aucun'));
const plFin = (r) => r.finished_at || r.stopped_at || r.started_at || '';

/* ---------- Ce qu'on dit d'un lancement ---------- */

/* Ses entrées en une ligne : le ticket, le nombre de dépôts, la merge request. */
function plResumeEntrees(run) {
  const out = [];
  for (const v of Object.values((run && run.entrees) || {})) {
    if (Array.isArray(v) && v.length && v[0] && v[0].key) out.push(v.map((x) => x.key).join(', '));
    else if (Array.isArray(v) && v.length && v[0] && v[0].repo_id != null) {
      const mr = v.find((x) => x.mr_iid);
      out.push(mr ? `!${mr.mr_iid}` : tr('plui.resume.depots', { n: v.length, count: v.length }));
    } else if (v && typeof v === 'object' && v.key) out.push(v.summary ? `${v.key} « ${v.summary} »` : v.key);
  }
  return out.join(' · ');
}
/* L'état d'un lancement, dit en mots ET en couleur : terminé se précise (vert, avec des échecs). */
function plEtatRun(r) {
  if (r.etat === 'termine') return r.outcome === 'avec_echecs' ? { cle: 'avec_echecs', cls: 'pl-rouge' } : { cle: 'termine', cls: 'pl-vert' };
  if (r.etat === 'a_toi') return { cle: 'a_toi', cls: 'pl-ambre' };
  if (r.etat === 'en_cours') return { cle: 'en_cours', cls: 'pl-bleu' };
  return { cle: 'arrete', cls: '' };
}
const plPuceEtat = (r) => { const e = plEtatRun(r); return `<span class="pl-tag ${e.cls}">${esc(tr(`plui.etat.${e.cle}`))}</span>`; };

/* La ligne compacte : les passages, dans l'ordre où ils ont eu lieu ; un nœud rejoué porte son tour (↺ 2). Au-delà
   de huit, le début est replié — c'est la fin qui dit où on en est. */
const PL_CLASSE_NOEUD = { fait: 'pl-n-fait', en_cours: 'pl-n-cours', en_file: 'pl-n-cours', a_toi: 'pl-n-atoi', echec: 'pl-n-echec', saute: 'pl-n-saute', arrete: 'pl-n-arrete', rejoue: 'pl-n-fait' };
/* Le compteur d'une boucle empruntée (`↺ 2/3`) se pose sur le dernier passage du nœud d'où part sa flèche. */
function plRailHtml(run) {
  const tous = run.parcours || [];
  const vus = tous.slice(-8);
  const boucles = run.boucles || [];
  const compteur = (b) => `<em class="pl-tour" data-boucle="${esc(b.id)}" title="${esc(tr('plui.rail.boucle', { n: b.emprunts, max: b.max }))}">↺ ${b.emprunts}/${b.max}</em>`;
  const dernier = new Map();
  vus.forEach((p, i) => dernier.set(p.cle, i));
  const hors = boucles.filter((b) => !dernier.has(b.de));
  const pas = vus.map((p, i) => {
    const etat = p.etat || 'a_venir';
    const ici = dernier.get(p.cle) === i ? boucles.filter((b) => b.de === p.cle) : [];
    const trait = i ? `<i class="pl-t${vus[i - 1].etat === 'fait' || vus[i - 1].etat === 'rejoue' ? ' pl-t-fait' : ''}"></i>` : '';
    return `${trait}<span class="pl-n ${PL_CLASSE_NOEUD[etat] || ''}" data-cle="${esc(p.cle)}" data-etat="${esc(etat)}" title="${esc(tr(`plui.noeud.${etat}`))}">${esc(p.nom)}${ici.length ? ` ${ici.map(compteur).join(' ')}` : (p.tour > 1 ? ` <em class="pl-tour">↺ ${p.tour}</em>` : '')}</span>`;
  }).join('') + (hors.length ? ` <span class="pl-n pl-n-avant">${hors.map(compteur).join(' ')}</span>` : '');
  return `<div class="pl-rail">${tous.length > vus.length ? `<span class="pl-n pl-n-avant muted">${esc(tr('plui.rail.avant', { n: tous.length - vus.length }))}</span><i class="pl-t pl-t-fait"></i>` : ''}${pas}</div>`;
}
/* Où il en est : le dernier passage actif. */
function plCourant(run) {
  const actif = [...(run.parcours || [])].reverse().find((p) => ['en_cours', 'en_file', 'a_toi'].includes(p.etat));
  return actif ? `<span class="pl-tag pl-bleu pl-courant">${esc(actif.nom)}${actif.tour > 1 ? ` · ${esc(tr('plui.passage', { n: actif.tour }))}` : ''}</span>` : '<span></span>';
}
const plAttrsRun = (r) => `data-run="${r.id}" data-uid="${esc(r.pipeline_uid || '')}" data-etat="${esc(r.etat)}"`;

function plLigneEnCours(r) {
  const resume = [plResumeEntrees(r), depuis(r.started_at)].filter(Boolean).join(' · ');
  return `<div class="pl-rang pl-run" ${plAttrsRun(r)}>
    <div class="pl-qui"><button type="button" class="pl-lien-titre" data-action="pl-ouvrir-lancement" data-run="${r.id}">${esc(r.pipeline_name)}</button><span class="muted">#${r.id}${resume ? ` · ${esc(resume)}` : ''}</span></div>
    ${plRailHtml(r)}
    ${plCourant(r)}
    <div class="pl-actions">
      <button type="button" class="btn btn-sm" data-action="pl-ouvrir-lancement" data-run="${r.id}">${esc(tr('ui.open'))}</button>
      <button type="button" class="btn btn-sm btn-danger" data-action="pl-arreter" data-run="${r.id}">${esc(tr('plui.act.arreter'))}</button>
    </div>
  </div>`;
}
/* Un lancement fini ou arrêté : sous son pipeline (`sous` — son nom est déjà au-dessus, le numéro fait le titre) et
   dans l'historique. */
function plLigneFini(r, { sous = false } = {}) {
  const resume = [plResumeEntrees(r), r.adjusted ? tr('plui.run.ajuste') : ''].filter(Boolean).join(' · ');
  const qui = sous
    ? `<button type="button" class="pl-lien-titre" data-action="pl-ouvrir-lancement" data-run="${r.id}">#${r.id}</button>${resume ? `<span class="muted">${esc(resume)}</span>` : ''}`
    : `<button type="button" class="pl-lien-titre" data-action="pl-ouvrir-lancement" data-run="${r.id}">${esc(r.pipeline_name)}</button><span class="muted">#${r.id}${resume ? ` · ${esc(resume)}` : ''}</span>`;
  return `<div class="pl-rang pl-fini" ${plAttrsRun(r)}>
    <div class="pl-qui">${qui}</div>
    <div class="pl-dernier">${plPuceEtat(r)} <span class="muted" data-when="${esc(plFin(r))}">${esc(fmtDateHour(plFin(r)))}</span></div>
    <div class="pl-actions">
      <button type="button" class="btn btn-sm" data-action="pl-ouvrir-lancement" data-run="${r.id}">${esc(tr('ui.open'))}</button>
      ${r.etat === 'arrete' ? `<button type="button" class="btn btn-sm" data-action="pl-reprendre" data-run="${r.id}">${esc(tr('plui.act.reprendre'))}</button>` : ''}
      ${r.etat === 'a_toi' || r.etat === 'en_cours' ? '' : `<button type="button" class="btn btn-sm" data-action="pl-relancer" data-run="${r.id}" data-uid="${esc(r.pipeline_uid || '')}">${esc(tr('plui.act.relancer'))}</button>`}
    </div>
  </div>`;
}

/* ---------- « À toi » : la carte, et sa réponse sur place ---------- */

const PL_CODES = new Set(['couvert', 'approbation', 'question', 'plan', 'echec', 'issue', 'epuisee', 'plafond', 'confirmer', 'arrete', 'erreur', 'conflit', 'pas_pousse']);
/* Le formulaire d'une réponse : une zone par question de l'agent, ou une seule (plan, réponse libre). */
function plReponseHtml(a) {
  const q = a.question || {};
  if (q.genre === 'questions') {
    return `<div class="pl-reponse">${(q.cibles || []).map((c) => (c.questions || []).map((x) => `<label class="pl-atoi-question"><span>${c.project ? `<b>${esc(c.project)}</b> — ` : ''}${esc(x.question || x.texte || '')}</span>
      <textarea rows="2" data-cible="${esc(String(c.target_id))}" data-q="${esc(String(x.id))}" placeholder="${esc(tr('plui.atoi.reponse-ph'))}"></textarea></label>`).join('')).join('')}</div>`;
  }
  return `<div class="pl-reponse"><textarea rows="2" data-texte placeholder="${esc(tr(q.genre === 'plan' ? 'plui.atoi.plan-ph' : 'plui.atoi.reponse-ph'))}"></textarea></div>`;
}
/* « COUVERT SELON L'IA » : la raison de l'agent, puis la raison d'un rejet (obligatoire — « Rejeter » reste grisé
   tant qu'elle est vide). */
function plCouvertHtml(a) {
  const q = a.question || {};
  return `<div class="pl-reponse">${q.raison ? `<span class="pl-couvert-agent">${esc(tr('plui.couvert.agent', { raison: q.raison }))}</span>` : ''}
    <textarea rows="2" data-couvert-raison placeholder="${esc(tr('plui.couvert.rejet-ph'))}" aria-label="${esc(tr('plui.couvert.rejet-ph'))}"></textarea></div>`;
}
function plBoutonsAToi(run, a, { ouvrirLancement = true } = {}) {
  const cible = `data-run="${run.id}"${a.cle ? ` data-cle="${esc(a.cle)}"` : ''}${a.fleche ? ` data-fleche="${esc(a.fleche)}"` : ''}`;
  const couvert = a.code === 'couvert';
  const libelle = (action) => {
    if (action === 'repondre' && (a.question || {}).genre === 'plan') return 'plui.act.approuver';
    if (couvert && (action === 'continuer' || action === 'refuser')) return `plui.couvert.${action}`;
    return `plui.act.${action}`;
  };
  const b = (action, primaire) => `<button type="button" class="btn btn-sm${primaire ? ' btn-primary' : ''}" data-action="pl-${action}" ${cible}${couvert && action === 'refuser' ? ' disabled data-couvert-rejeter' : ''}>${esc(tr(libelle(action)))}</button>`;
  const out = [];
  // Un lancement arrêté ne prend ni réponse ni « passer » : on le reprend d'abord (le bouton est dans son en-tête).
  const actions = run.etat === 'arrete' ? (a.actions || []).filter((x) => x === 'rejouer') : (a.actions || []);
  for (const x of ['continuer', 'repondre', 'accorder', 'confirmer']) if (actions.includes(x)) out.push(b(x, true));
  for (const x of ['refuser', 'rejouer', 'passer']) if (actions.includes(x)) out.push(b(x, false));
  if (a.lien && a.lien.id != null) out.push(`<button type="button" class="btn btn-sm" data-action="pl-ouvrir-lien" data-genre="${esc(a.lien.genre)}" data-id="${esc(String(a.lien.id))}">${esc(tr(`plui.lien.${['session', 'session_locale', 'mr', 'verification', 'merge', 'page', 'todo', 'ticket', 'lancement'].includes(a.lien.genre) ? a.lien.genre : 'objet'}`))}</button>`);
  if (ouvrirLancement) out.push(`<button type="button" class="btn btn-sm" data-action="pl-ouvrir-lancement" data-run="${run.id}"${a.cle ? ` data-cle="${esc(a.cle)}"` : ''}>${esc(tr('plui.act.ouvrir-lancement'))}</button>`);
  return out.join('');
}
/* `bandeau` : dans l'écran du lancement, le nom du pipeline est déjà au-dessus — on ne garde que le nœud et sa raison. */
function plAToiHtml(run, a, { bandeau = false } = {}) {
  const code = PL_CODES.has(a.code) ? a.code : 'autre';
  const resume = plResumeEntrees(run);
  const titre = bandeau ? (a.nom || '') : `${run.pipeline_name}${resume ? ` · ${resume}` : ''}`;
  const raison = bandeau ? (a.raison || '') : [a.nom, a.raison].filter(Boolean).join(' : ');
  return `<div class="pl-atoi${bandeau ? ' pl-bandeau' : ''}" ${plAttrsRun(run)} data-code="${esc(a.code || '')}"${a.cle ? ` data-cle="${esc(a.cle)}"` : ''}>
    <span class="pl-tag pl-ambre">${esc(tr(`plui.atoi.code.${code}`))}</span>
    <div class="pl-quoi">${titre ? `<b>${esc(titre)}</b>` : ''}<span class="pl-raison">${esc(raison)}</span>${(a.actions || []).includes('repondre') ? plReponseHtml(a) : ''}${a.code === 'couvert' ? plCouvertHtml(a) : ''}</div>
    <div class="pl-actions">${plBoutonsAToi(run, a, { ouvrirLancement: !bandeau })}</div>
  </div>`;
}
/* CE QU'ON VIENT DE FAIRE, AVANT QUE LE SERVEUR LE DISE. Un « à toi » répondu ne se montre plus, un lancement arrêté
   non plus ; le lancement dont on a répondu à tous les « à toi » se lit « en cours ». */
const plCleAToi = (runId, a) => `${runId}:${(a && a.cle) || ''}:${(a && a.fleche) || ''}`;
const plAToiRestants = (r) => (r.a_toi || []).filter((a) => !PL.partis.has(plCleAToi(r.id, a)));
const plEtatVu = (r) => (r.etat === 'a_toi' && !plAToiRestants(r).length ? 'en_cours' : r.etat);
const plAToiDe = (runs) => runs.filter((r) => r.etat === 'a_toi' && !PL.arretes.has(r.id)).flatMap((r) => plAToiRestants(r).map((a) => ({ run: r, a })));
function plCompterAToi() { return plAToiDe(PL.ouverts).length; }

/* ---------- Les pipelines ---------- */

function plLignePipeline(p) {
  const d = p.dernier;
  const sous = [tr('plui.pl.noeuds', { n: p.noeuds, count: p.noeuds }), p.suspendu ? tr('plui.pl.suspendu') : p.suspension === 'verif-auto' ? tr('plui.pl.suspendu-verif-auto') : '', p.draft ? tr('plui.pl.brouillon') : '', p.builtin ? tr('plui.pl.livre') : '', p.shared ? tr('plui.pl.partage') : ''].filter(Boolean).join(' · ');
  const decl = plNomType(p.declencheur);
  const armer = p.automatique ? `<button type="button" class="pl-tag pl-bascule${p.enabled ? ' pl-vert' : ''}" data-action="pl-armer" data-uid="${esc(p.uid)}" data-on="${p.enabled ? 1 : 0}" aria-pressed="${p.enabled ? 'true' : 'false'}" title="${esc(tr(p.enabled ? 'plui.decl.desarmer-titre' : 'plui.decl.armer-titre'))}">${esc(tr(p.enabled ? 'plui.decl.arme' : 'plui.decl.desarme'))}</button>` : '';
  const deplie = PL.deplies.get(p.uid);
  const finis = p.finis ? `<button type="button" class="pl-tag pl-bascule pl-finis-bascule" data-action="pl-finis" data-uid="${esc(p.uid)}" aria-expanded="${deplie ? 'true' : 'false'}" title="${esc(tr('plui.finis.titre'))}">${esc(tr('plui.finis.n', { n: p.finis, count: p.finis }))}</button>` : '';
  const dernier = d
    ? `${plPuceEtat(d)} <button type="button" class="pl-lien" data-action="pl-ouvrir-lancement" data-run="${d.id}">#${d.id}</button> <span class="muted" data-when="${esc(plFin(d))}">· ${esc(fmtDateHour(d.etat === 'termine' || d.etat === 'arrete' ? plFin(d) : d.started_at))}</span>`
    : `<span class="muted">${esc(tr('plui.pl.jamais'))}</span>`;
  return `<div class="pl-rang pl-pl" data-uid="${esc(p.uid)}" data-etat="${p.draft ? 'brouillon' : 'pret'}" data-cherche="${esc(`${p.name} ${decl}`.toLowerCase())}">
    <div class="pl-qui"><b>${esc(p.name)}</b><span class="muted">${esc(sous)}</span></div>
    <div class="pl-decl"><span class="pl-tag${p.automatique ? ' pl-violet' : ''}">${esc(decl)}</span>${armer}</div>
    <div class="pl-dernier">${dernier}${finis}</div>
    <div class="pl-actions">
      <button type="button" class="btn btn-sm btn-primary" data-action="pl-lancer" data-uid="${esc(p.uid)}"${p.suspendu ? ` disabled title="${esc(tr('plui.pl.suspendu-titre'))}"` : p.draft ? ` disabled title="${esc(tr('plui.pl.brouillon-titre'))}"` : ` title="${esc(tr('plui.act.lancer-titre'))}"`}><svg class="ico ico-sm"><use href="#i-play"/></svg>${esc(tr('plui.act.lancer'))}</button>
      <button type="button" class="btn btn-sm" data-action="pl-modifier" data-uid="${esc(p.uid)}">${esc(tr(p.builtin ? 'plui.act.voir' : 'plui.act.modifier'))}</button>
      <button type="button" class="btn btn-sm" data-action="pl-dupliquer" data-uid="${esc(p.uid)}">${esc(tr('plui.act.dupliquer'))}</button>
      <button type="button" class="btn btn-sm btn-icon" data-action="pl-exporter" data-uid="${esc(p.uid)}" title="${esc(tr('plui.act.exporter'))}" aria-label="${esc(tr('plui.act.exporter'))}"><svg class="ico ico-sm"><use href="#i-download"/></svg></button>
      <button type="button" class="btn btn-sm" data-action="pl-code" data-uid="${esc(p.uid)}" title="${esc(tr('plui.code.action-titre'))}">${esc(tr('plui.code.action'))}</button>
      ${p.builtin ? '' : `<button type="button" class="btn btn-sm btn-icon btn-danger" data-action="pl-supprimer" data-uid="${esc(p.uid)}" title="${esc(tr('ui.delete'))}" aria-label="${esc(tr('ui.delete'))}"><svg class="ico ico-sm"><use href="#i-trash"/></svg></button>`}
    </div>
    ${deplie && p.finis ? plFinisDeHtml(p, deplie) : ''}
  </div>`;
}
/* Sous un pipeline déplié : ses dix derniers lancements finis ou arrêtés ; au-delà, l'historique (déjà filtré sur lui). */
const PL_FINIS_VUS = 10;
function plFinisDeHtml(p, d) {
  const reste = d.total - d.runs.length;
  return `<div class="pl-finis" data-finis-de="${esc(p.uid)}">
    ${d.runs.map((r) => plLigneFini(r, { sous: true })).join('')}
    ${reste > 0 ? `<div class="pl-finis-pied"><button type="button" class="btn btn-sm btn-ghost" data-action="pl-tout-voir" data-q="${esc(p.name)}">${esc(tr('plui.finis.suite', { n: reste, count: reste }))}</button></div>` : ''}
  </div>`;
}
async function plLireFinis(uid) {
  const d = await api(`/pipeline-runs?uid=${encodeURIComponent(uid)}&etat=fini&limite=${PL_FINIS_VUS}`);
  return { runs: d.runs || [], total: d.total || 0 };
}
/* Un lancement demandé, pas encore créé : sa ligne dans « En cours », le temps que le serveur réponde. */
function plLignePartant(x) {
  return `<div class="pl-rang pl-run pl-partant"><div class="pl-qui"><b>${esc(x.nom)}</b><span class="muted">${esc(tr('plui.run.demarrage'))}</span></div><span></span><span></span><span></span></div>`;
}
/* Les modèles livrés : ils ne se modifient pas, on les duplique. */
function plModelesHtml() {
  return (PL.modeles || []).map((m) => `<div class="pl-rang pl-modele" data-modele="${esc(m.cle)}">
    <div class="pl-qui"><b>${esc(m.nom)}</b><span class="muted">${esc(m.description || '')}</span></div>
    <div class="pl-actions">
      <button type="button" class="btn btn-sm" data-action="pl-modele-voir" data-modele="${esc(m.cle)}">${esc(tr('plui.act.voir'))}</button>
      <button type="button" class="btn btn-sm btn-primary" data-action="pl-modele-dupliquer" data-modele="${esc(m.cle)}">${esc(tr('plui.act.dupliquer'))}</button>
    </div>
  </div>`).join('');
}

/* ---------- Le rendu ---------- */

const plVide = (cle) => `<p class="muted pl-vide">${esc(tr(`plui.vide.${cle}`))}</p>`;
/* Le squelette, posé une fois : les sections gardent leur en-tête (et le champ de recherche sa saisie). */
function plSquelette() {
  const el = $('#plListe');
  if (!el || el.firstElementChild) return;
  const sec = (cle, outils = '') => `<section class="pl-sec" data-sec="${cle}">
    <div class="pl-tete-sec"><h3 class="pl-titre-sec">${esc(tr(`plui.sec.${cle}`))} <span class="pl-compteur" data-nb></span></h3>${outils}</div>
    <div class="pl-corps" data-corps></div></section>`;
  el.innerHTML = sec('a_toi') + sec('en_cours')
    + sec('pipelines', `<span class="spacer"></span>
      <input id="plRecherche" class="search pl-recherche" type="search" placeholder="${esc(tr('plui.pl.recherche'))}" aria-label="${esc(tr('plui.pl.recherche'))}" />
      <button type="button" class="btn" data-action="pl-tout-voir" title="${esc(tr('plui.histo.titre'))}">${esc(tr('plui.act.historique'))}</button>
      <button type="button" class="btn" data-action="pl-importer"><svg class="ico ico-sm"><use href="#i-upload"/></svg>${esc(tr('plui.act.importer'))}</button>
      <input id="plImportFichier" type="file" accept=".json,application/json" hidden />
      <button type="button" class="btn btn-primary" data-action="pl-nouveau"><svg class="ico ico-sm"><use href="#i-plus"/></svg>${esc(tr('plui.act.nouveau'))}</button>`)
    + sec('modeles');
  onEl($('#plRecherche'), 'input', () => filtrerLignes($('#plRecherche'), $('#plListe [data-sec="pipelines"] [data-corps]')));
}
/* Une section : son HTML, son compteur. `garder` : ne pas réécrire tant qu'une réponse y est en cours de frappe. */
function plPoser(cle, html, n, { garder = false, cache = false } = {}) {
  const sec = $(`#plListe [data-sec="${cle}"]`);
  if (!sec) return false;
  sec.hidden = cache;
  const nb = sec.querySelector('[data-nb]');
  nb.textContent = n == null ? '' : String(n);
  nb.hidden = n == null;
  if (PL.html[cle] === html) return false;
  const corps = sec.querySelector('[data-corps]');
  if (garder && $$('textarea', corps).some((t) => t.value.trim() || t === document.activeElement)) return false;
  PL.html[cle] = html;
  corps.innerHTML = html;
  return true;
}
function plRendreListe({ force = false } = {}) {
  const el = $('#plListe');
  if (!el || !PL.charge) return;
  plSquelette();
  if (force) PL.html = {};
  const aToi = plAToiDe(PL.ouverts);
  const enCours = PL.ouverts.filter((r) => !PL.arretes.has(r.id) && plEtatVu(r) === 'en_cours');
  const nEnCours = enCours.length + PL.partants.length;
  // Rien du tout : ni pipeline ni lancement — l'état vide et les modèles, sans sections qui disent « rien ».
  const desert = !PL.pipelines.length && !PL.ouverts.length && !PL.partants.length;
  el.classList.toggle('pl-desert', desert);
  plPoser('a_toi', aToi.length ? aToi.map((x) => plAToiHtml(x.run, x.a)).join('') : plVide('a_toi'), aToi.length, { garder: !force, cache: desert });
  plPoser('en_cours', nEnCours ? `<div class="pl-carte">${PL.partants.map(plLignePartant).join('')}${enCours.map(plLigneEnCours).join('')}</div>` : plVide('en_cours'), nEnCours, { cache: desert });
  const tete = `<div class="pl-rang pl-pl pl-tete"><span>${esc(tr('plui.col.nom'))}</span><span>${esc(tr('plui.col.declencheur'))}</span><span>${esc(tr('plui.col.dernier'))}</span><span></span></div>`;
  const change = plPoser('pipelines', PL.pipelines.length
    ? `<div class="pl-carte">${tete}${PL.pipelines.map(plLignePipeline).join('')}<p class="muted pl-vide" data-no-match hidden>${esc(tr('plui.pl.aucun-resultat'))}</p></div>`
    : emptyState({ icon: 'merge', title: esc(tr('plui.vide.titre')), text: esc(tr('plui.vide.texte')) }), PL.pipelines.length || null);
  if (change) filtrerLignes($('#plRecherche'), $('#plListe [data-sec="pipelines"] [data-corps]'));
  const modeles = plModelesHtml();
  plPoser('modeles', modeles ? `<p class="muted pl-vide">${esc(tr('plui.modeles.intro'))}</p><div class="pl-carte">${modeles}</div>` : '', null, { cache: !modeles });
}

/* Le badge du sous-onglet ; la pastille du menu, elle, vient du serveur (`jobs/attentes.js`), relue ici quand le compte bouge. */
function plMajBadges() {
  const n = plCompterAToi();
  const b = $('#plCompteAToi');
  if (b) { b.textContent = String(n); b.hidden = !n; b.title = tr('plui.badge.a-toi', { n, count: n }); }
  if (n !== PL.nAToi) { const premier = PL.nAToi < 0; PL.nAToi = n; if (!premier || n) refreshStatus(); }
}

/* ---------- Charger, relire ---------- */

async function plChargerOuverts() {
  try { PL.ouverts = (await api('/pipeline-runs?etat=ouvert&limite=200')).runs || []; } catch { return; }
  plMajBadges();
}
async function plCharger({ force = false } = {}) {
  const seq = ++PL.seq;
  try {
    const deplies = [...PL.deplies.keys()];
    const [p, o, ...finis] = await Promise.all([api('/pipelines'), api('/pipeline-runs?etat=ouvert&limite=200'), ...deplies.map((uid) => plLireFinis(uid).catch(() => null))]);
    if (!PL.modeles) { try { PL.modeles = (await api('/pipeline-models')).modeles || []; } catch { PL.modeles = []; } }
    if (seq !== PL.seq) return;
    PL.pipelines = p.pipelines || [];
    PL.ouverts = o.runs || [];
    // Un pipeline replié ou supprimé pendant la lecture ne revient pas ; une lecture ratée garde ce qu'on montrait.
    deplies.forEach((uid, i) => { if (finis[i] && PL.deplies.has(uid) && PL.pipelines.some((x) => x.uid === uid)) PL.deplies.set(uid, finis[i]); });
    for (const uid of deplies) if (!PL.pipelines.some((x) => x.uid === uid)) PL.deplies.delete(uid);
    PL.charge = true;
  } catch (e) {
    if (!PL.charge && $('#plListe')) { $('#plListe').innerHTML = errorBox(explainError(e.message)); PL.html = {}; }
    return;
  }
  plMajBadges();
  plRendreListe({ force });
}
/* D'où vient chaque session : le badge « pipeline · <nom> » des cartes. La liste des sessions n'est redessinée
   que si la réponse a changé, et seulement quand elle est à l'écran. */
async function plChargerOrigines() {
  let d;
  try { d = await api('/pipeline-origins'); } catch { return; }
  const avant = JSON.stringify(PL.origines);
  PL.origines = d.sessions || {};
  if (avant !== JSON.stringify(PL.origines) && $('#tab-task.active') && !plIci() && !$('#tab-task.vue-cockpit')) renderTasks();
}

/* Revenir à la liste (depuis le sous-onglet, ou depuis l'écran d'un lancement). */
function plAfficherListe() {
  $('#plLancement').hidden = true;
  $('#plListe').hidden = false;
  if (typeof plQuitterLancement === 'function') plQuitterLancement();
  return plCharger();
}

setInterval(() => {
  if (document.hidden || !PL.actif) return;
  PL.tic += 1;
  const lent = PL.tic % 5 === 0;
  if (plSurLancement()) { plRafraichirLancement(); if (lent) plChargerOuverts(); return; }
  if (plIci()) { if (PL.ouverts.length || lent) plCharger(); return; }
  // Ailleurs : le badge et le cockpit suivent — vite quand un lancement est ouvert, sinon de loin en loin.
  if (lent || (PL.ouverts.length && $('#tab-task.active.vue-cockpit'))) plChargerOuverts();
  if (PL.tic % 10 === 0) {
    plChargerOrigines();
    // …et la liste des pipelines : la palette et le détail d'un ticket Jira la lisent sans passer par cet écran.
    api('/pipelines').then((d) => { PL.pipelines = d.pipelines || []; }).catch(() => {});
  }
}, 3000);
plChargerOuverts();
plChargerOrigines();
