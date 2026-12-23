'use strict';
/* LA CHAÎNE DE VALIDATION D'UNE SESSION DE CODAGE. Des vérificateurs dans un ordre (`task.verify_chain`),
   chacun lancé sur la BASE de la session, puis — vert — sur sa BRANCHE de travail, l'un après l'autre.

   — DEUX ESSAIS PAR CÔTÉ. Un rouge (ou une erreur) relance le même vérificateur, du même côté, une fois.
     Rouge deux fois sur la base : la base est cassée, ce vérificateur s'arrête là et attend l'utilisateur
     (« À toi »), les suivants continuent — ils ne dépendent pas de lui. Rouge deux fois sur la branche :
     la branche casse ce vérificateur, même arrêt.
   — UNE RELANCE NE REJOUE QUE CE QUI N'EST PAS VERT. « Relancer » oublie les échecs des côtés cassés ;
     un côté vert reste vert. Sauf la BRANCHE quand un correctif a été poussé : un vert ne vaut que pour
     les commits qu'il a vus (`sig`, les SHA des projets de la session au lancement), un nouveau commit
     rejoue la branche de chaque vérificateur — un correctif peut casser autre chose.
   — LE VÉRIFICATEUR N'A PAS À COUVRIR LES DÉPÔTS DE LA SESSION. Il tourne sur ses dépôts à lui (le dépôt
     de tests, typiquement) ; les dépôts de la session qu'il ne couvre pas sont mis sur la base ou sur la
     branche, selon le côté, dans le clone LOCAL de l'utilisateur le temps du run (`positions`, comme les
     préparations de Git → Vérificateur), puis remis.
   — UN VÉRIFICATEUR NE TOURNE JAMAIS DEUX FOIS EN MÊME TEMPS : sa vérification réserve `verifier:<id>`
     dans la file (`jobKeys`) — lancé ailleurs, il attend son tour.

   L'état de chaque côté se DÉDUIT des verdicts de ses vérifications : un serveur coupé au milieu ne
   laisse rien « en cours » pour toujours. Seuls sont stockés, par côté, les lancements (`runs`) et le
   point à partir duquel on compte les échecs (`depuis`, avancé par « Relancer »). */
const db = require('../db');
const notify = require('../core/notify');
const notes = require('../notes/notes');
const identite = require('../core/identite');
const groupes = require('../data/groupes');
const { t } = require('../core/i18n');
const { appliquerModes, creerVerification } = require('./verifications');
const { cloneLocalDe } = require('./plan-verif');
const diagnostic = require('./chaine-diagnostic');
const majBase = require('./chaine-rattrapage');
const scenarioMod = require('./chaine-scenario');
const taskrunner = require('../session/taskrunner');
const controleEnPlace = require('../verify/controle-en-place');
const { inspecterWorkdir } = require('../verify/verifyrun');

const ESSAIS = 2;
const COTES = ['base', 'head'];
const ACTIVE = new Set(['queued', 'running']);
const maintenant = () => new Date().toISOString();
const lire = (j, defaut) => { try { return JSON.parse(j); } catch { return defaut; } };

/* Les vérificateurs choisis pour une session, dans l'ordre, sans doublon ni inconnu. */
function idsChaine(task) {
  const ids = lire(task && task.verify_chain, []);
  return Array.isArray(ids) ? [...new Set(ids.map(Number).filter(Boolean))] : [];
}
function normaliserChaine(valeur) {
  if (valeur == null || valeur === '') return null;
  const ids = (Array.isArray(valeur) ? valeur : lire(valeur, [])).map(Number).filter(Boolean);
  const connus = [...new Set(ids)].filter((id) => db.prepare('SELECT 1 FROM verifier WHERE id = ?').get(id));
  return connus.length ? JSON.stringify(connus) : null;
}

function chaineDe(taskId) {
  const c = db.prepare('SELECT * FROM verif_chaine WHERE task_id = ?').get(Number(taskId));
  return c ? { ...c, steps: lire(c.steps_json, []), scenario: lire(c.scenario_json, null) } : null;
}
const ecrireScenario = (id, scen) => db.prepare('UPDATE verif_chaine SET scenario_json = ?, updated_at = ? WHERE id = ?')
  .run(scen ? JSON.stringify(scen) : null, maintenant(), id);
// L'étape tests demandée pour la session (étape 3) : `{ actif, attendu, attendu_source }`, ou rien.
const configScenario = (task) => scenarioMod.lireScenario(task);
const ecrire = (id, steps, status) => db.prepare('UPDATE verif_chaine SET steps_json = ?, status = COALESCE(?, status), updated_at = ? WHERE id = ?')
  .run(JSON.stringify(steps), status || null, maintenant(), id);

/* Les projets de la session qui ont du code poussé : la branche, sa base, et le commit produit. */
function projets(taskId) {
  return db.prepare(`SELECT tt.repo_id, tt.branch, tt.base_branch, tt.commit_sha FROM task_target tt
    WHERE tt.task_id = ? AND tt.commit_sha IS NOT NULL AND tt.branch IS NOT NULL ORDER BY tt.id`).all(Number(taskId))
    .filter((p, i, tous) => tous.findIndex((x) => x.repo_id === p.repo_id) === i);
}
/* Ce que la branche « est » en ce moment : les commits de ses projets. Un vert de branche ne vaut que
   pour cette signature. */
const signature = (taskId) => projets(taskId).map((p) => `${p.repo_id}:${p.commit_sha}`).join(',');

/* ---------- L'état d'un côté, déduit ---------- */

function verifs(ids) {
  if (!ids.length) return new Map();
  return new Map(db.prepare(`SELECT id, status, verdict FROM verification WHERE id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids).map((v) => [v.id, v]));
}
/* `etat` : 'todo' (à lancer) | 'queued' | 'running' | 'pass' | 'broken' (rouge ESSAIS fois) ;
   `essai` : le rang du prochain lancement (ou de celui en cours), à partir de 1. */
function etatCote(cote, quoi, sig, parId) {
  const runs = (cote.runs || []).slice(cote.depuis || 0).filter((r) => quoi === 'base' || r.sig === sig);
  const dernier = runs[runs.length - 1];
  const v = dernier ? parId.get(dernier.verification_id) : null;
  if (v && ACTIVE.has(v.status)) return { etat: v.status, essai: runs.length, verification_id: v.id };
  if (v && v.verdict === 'verified_pass') return { etat: 'pass', essai: runs.length, verification_id: v.id };
  // Un rouge, une erreur, une base cassée : un échec. Une vérification disparue ne compte pas.
  const echecs = runs.filter((r) => { const x = parId.get(r.verification_id); return x && !ACTIVE.has(x.status); }).length;
  if (echecs >= ESSAIS) return { etat: 'broken', essai: echecs, verification_id: v ? v.id : null };
  return { etat: 'todo', essai: echecs + 1, verification_id: v ? v.id : null, verdict: v ? v.verdict : null };
}
/* LA SIGNATURE DE L'ÉTAPE 1. Les commits de l'étape tests changent la branche, mais ce sont les vérificateurs
   rejoués de cette étape qui la jugent : la chaîne elle-même garde le vert qu'elle a donné, tant que la
   branche n'a reçu que ces commits-là. Un autre commit (un suivi, un push) la rend à revérifier. */
function sigEtape1(chaine) {
  const sig = signature(chaine.task_id);
  const sc = chaine.scenario;
  return sc && sc.sig_chaine && (sc.sigs_etape || []).includes(sig) ? sc.sig_chaine : sig;
}
function etat(chaine) {
  const sig = sigEtape1(chaine);
  const parId = verifs(chaine.steps.flatMap((s) => COTES.flatMap((c) => ((s[c] || {}).runs || []).map((r) => r.verification_id))));
  return chaine.steps.map((s) => {
    const base = etatCote(s.base || {}, 'base', sig, parId);
    const head = base.etat === 'pass' ? etatCote(s.head || {}, 'head', sig, parId) : { etat: 'waiting', essai: 0 };
    return { verifier_id: s.verifier_id, verifier_name: s.verifier_name, base, head };
  });
}

/* ---------- Lancer un côté ---------- */

/* Les cibles d'un côté : les dépôts que le vérificateur couvre — ceux de la session sur la base ou la
   branche, les siens (dépôt de tests) sur leur branche par défaut — et les positions : les dépôts de la
   session qu'il ne couvre pas, mis sur la même ref dans le clone local. */
// Les dépôts qu'une commande « une fois » du vérificateur désigne.
const reposDesignes = (verifierId) => new Set(db.prepare("SELECT repo_id FROM verifier_command WHERE verifier_id = ? AND scope = 'global' AND repo_id IS NOT NULL")
  .all(verifierId).map((x) => x.repo_id));

/* LA RELANCE D'UNE VÉRIFICATION DE CHAÎNE depuis son rapport recopie ses dépôts : une vérification d'avant la règle
   (commandes de dépôt dans les seuls dépôts de la session) porte encore des voisins hors session sans `global_seul`.
   La même règle que `preparerCote` s'y applique : quand le vérificateur couvre un dépôt de la session, un voisin tel
   quel n'est gardé que si une commande « une fois » le désigne, et il ne reçoit qu'elle. Hors chaîne : inchangé. */
function ciblesDeRelance(v, cibles) {
  const ch = v && v.chaine_id ? db.prepare('SELECT task_id FROM verif_chaine WHERE id = ?').get(v.chaine_id) : null;
  if (!ch) return cibles;
  const siens = new Set(projets(ch.task_id).map((p) => p.repo_id));
  if (!cibles.some((c) => !c.tel_quel && siens.has(c.repo_id))) return cibles;
  const designes = reposDesignes(v.verifier_id);
  return cibles.filter((c) => !c.tel_quel || designes.has(c.repo_id)).map((c) => (c.tel_quel ? { ...c, global_seul: true } : c));
}

async function preparerCote(verifier, taskId, quoi, { tests = [] } = {}) {
  const couverts = groupes.couvertureVerifier(verifier.id);
  const siens = projets(taskId);
  if (!siens.length) throw new Error(t('err.chaine.nothing-pushed'));
  const refDe = (p) => (quoi === 'base' ? (p.base_branch || 'HEAD') : p.branch);
  const cibles = [];
  for (const p of siens.filter((x) => couverts.has(x.repo_id))) {
    // La branche : le commit même que la signature décrit — le vert dira ce qu'il a vu.
    const ref = quoi === 'base' ? `origin/${refDe(p)}` : p.commit_sha;
    cibles.push({ repo_id: p.repo_id, mr_id: null, head_sha: ref, base_sha: null, branch: refDe(p), tag: null, mode: 'worktree' });
  }
  /* LE VÉRIFICATEUR COUVRE DES DÉPÔTS DE LA SESSION : ses commandes « dans chaque dépôt » ne tournent que là (et dans
     le dépôt de tests où l'étape tests a écrit). Un autre dépôt qu'il couvre n'est préparé que si une commande
     « une fois » le désigne, et il ne reçoit qu'elle (`global_seul`). Il n'en couvre AUCUN (un dépôt de tests qui joue
     les projets de la session mis en position) : ses dépôts restent ce qu'il vérifie, comme avant. */
  const couvreSession = cibles.length > 0;
  const designes = reposDesignes(verifier.id);
  for (const repoId of couverts.keys()) {
    if (siens.some((p) => p.repo_id === repoId)) continue;
    if (!db.prepare('SELECT 1 FROM repo WHERE id = ?').get(repoId)) continue;
    // Un dépôt de tests où l'étape tests a écrit : la branche de la session, poussée, à son commit.
    const d = tests.find((x) => x.repo_id === repoId);
    if (d) { cibles.push({ repo_id: repoId, mr_id: null, head_sha: d.sha_final || d.sha_depart, base_sha: null, branch: d.branche, tag: null, mode: 'worktree' }); continue; }
    if (couvreSession && !designes.has(repoId)) continue;
    /* UN DÉPÔT HORS SESSION : pris TEL QUEL — ni fetch, ni checkout, ni restauration. La chaîne vérifie la session ;
       un voisin qu'elle ne touche pas est lu dans l'état où il est (`verifyrun`, `tel_quel`), base et branche. */
    cibles.push({ repo_id: repoId, mr_id: null, head_sha: null, base_sha: null, branch: null, tag: null, mode: 'worktree', tel_quel: true,
      ...(couvreSession ? { global_seul: true } : {}) });
  }
  if (!cibles.length) throw new Error(t('err.plan.verifier-covers-none', { name: verifier.name }));
  /* Où le lire : en place, le dossier déclaré au vérificateur ; sinon le clone local de l'utilisateur, sous une racine
     déclarée ; à défaut, le clone de Mergerie au commit où il se trouve (`workdir` nul). */
  const avecModes = appliquerModes(verifier, cibles);
  for (const c of avecModes.filter((x) => x.tel_quel && x.mode !== 'in_place')) {
    const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(c.repo_id);
    c.workdir = repo ? await cloneLocalDe(repo) : null;
  }
  const positions = [];
  for (const p of siens.filter((x) => !couverts.has(x.repo_id))) {
    const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(p.repo_id);
    if (!repo) continue;
    positions.push({ repo_id: repo.id, project: repo.project, branch: refDe(p), tag: null, workdir: await cloneLocalDe(repo) });
  }
  return { cibles: avecModes, positions };
}

/* LES DOSSIERS EN PLACE DE TOUTE LA CHAÎNE, contrôlés avant de lancer un côté : ceux de CHAQUE vérificateur
   (cibles en place et positions), pas seulement de celui qui part. Un dossier sale chez le troisième vérificateur
   se dit dès le premier, avec les autres — on corrige tout, on relance une fois. Un dossier qu'une vérification en
   cours occupe (une autre chaîne, un autre lot) est laissé de côté : ses commandes peuvent l'avoir modifié, et ce
   n'est pas du travail de l'utilisateur ; la vérification qui partira le contrôlera de nouveau, de toute façon. */
async function controlerDossiersChaine(chaine) {
  const occupes = controleEnPlace.dossiersOccupes();
  const entrees = [];
  for (const s of chaine.steps) {
    const verifier = db.prepare('SELECT * FROM verifier WHERE id = ?').get(s.verifier_id);
    if (!verifier) continue;
    let cote;
    try { cote = await preparerCote(verifier, chaine.task_id, 'head'); } catch { continue; }
    for (const p of cote.positions) {
      const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(p.repo_id);
      if (repo) entrees.push({ repo, workdir: p.workdir || null, checkout_allowed: 1 });
    }
    // Un dépôt pris tel quel ne bouge pas : sale ou non, il n'a rien à refuser.
    for (const x of cote.cibles.filter((y) => y.mode === 'in_place' && !y.tel_quel)) {
      const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(x.repo_id);
      const ligne = repo && db.prepare('SELECT * FROM verifier_repo WHERE verifier_id = ? AND repo_id = ?').get(verifier.id, x.repo_id);
      if (ligne) entrees.push({ repo, workdir: ligne.workdir, checkout_allowed: ligne.checkout_allowed });
    }
  }
  await controleEnPlace.exigerPropres(entrees.filter((e) => !e.workdir || !occupes.has(e.workdir)), inspecterWorkdir);
}

const enCours = new Set();   // chaînes en train de lancer leur côté suivant (les attentes ci-dessus)
const etapeEnCours = new Set();   // chaînes dont l'étape tests est en train d'avancer

/* La chaîne d'une session partie SEULE — un horaire d'agent ou une récurrence — est un run automatique (revue) : sous
   `verificateurs.automatiques: false`, il ne part pas. Celle d'une session lancée par quelqu'un (date programmée
   comprise : c'est une personne qui l'a fixée) reste `chaine`. */
function origineChaine(taskId) {
  const source = db.prepare('SELECT triggered_by, recurrence_uid FROM task WHERE id = ?').get(taskId) || {};
  return source.triggered_by === 'schedule' || source.recurrence_uid ? 'automatique' : 'chaine';
}

async function lancerCote(chaine, index, quoi) {
  const step = chaine.steps[index];
  const sig = signature(chaine.task_id);
  let run;
  try {
    const verifier = db.prepare('SELECT * FROM verifier WHERE id = ?').get(step.verifier_id);
    if (!verifier) throw new Error(t('err.verify.verifier-gone'));
    await controlerDossiersChaine(chaine);
    const { cibles, positions } = await preparerCote(verifier, chaine.task_id, quoi);
    // En file plutôt que refusé : le même dépôt ou le même vérificateur occupé ailleurs fait attendre.
    const { verification } = creerVerification({ verifier, cibles, enFile: true, automatique: true, origine: origineChaine(chaine.task_id), positions });
    db.prepare('UPDATE verification SET chaine_id = ? WHERE id = ?').run(chaine.id, verification.id);
    run = { verification_id: verification.id, sig, at: maintenant() };
  } catch (e) {
    run = null;
    const frais = chaineDe(chaine.task_id);
    frais.steps[index] = { ...frais.steps[index], erreur: e.message };
    ecrire(frais.id, frais.steps, 'attention');
    signalerAttention(frais);
    return null;
  }
  const frais = chaineDe(chaine.task_id);
  const cote = { runs: [], depuis: 0, ...(frais.steps[index][quoi] || {}) };
  cote.runs = [...cote.runs, run];
  frais.steps[index] = { ...frais.steps[index], [quoi]: cote, erreur: null };
  ecrire(frais.id, frais.steps, 'running');
  return run.verification_id;
}

/* ---------- Avancer ---------- */

/* Le côté suivant, s'il y en a un à lancer et que rien ne tourne déjà pour cette chaîne. Sinon, la
   chaîne est finie : toute verte (validée), ou arrêtée sur ce qui attend l'utilisateur. */
async function avancer(taskId) {
  let chaine = chaineDe(taskId);
  if (!chaine || enCours.has(chaine.id)) return null;
  // La chaîne retirée de la session entre-temps (édition) : plus rien ne part.
  if (!idsChaine(db.prepare('SELECT verify_chain FROM task WHERE id = ?').get(chaine.task_id)).length) return null;
  /* UN DIAGNOSTIC EN ROUTE : la session va pousser (ou non) un correctif, rien ne part avant. Fini sans
     être passé par `apresSession` (session en erreur, arrêtée) : on le conclut ici. */
  if (chaine.steps.some((s) => s.diag && s.diag.en_cours)) {
    if (diagnostic.enRoute(chaine.task_id)) return null;
    conclureDiagnostics(chaine);
    chaine = chaineDe(taskId);
  }
  // Une mise à jour avec la base confiée à l'agent (conflits) : on attend sa passe, puis on la conclut.
  if (majBase.enCours(chaine)) {
    if (majBase.enRoute(chaine)) return null;
    majBase.conclure(chaine, signature(chaine.task_id));
  }
  /* Même règle pour l'étape tests : la session écrit (ou corrige), on attend — sinon (arrêtée, en erreur),
     conclue sans rien constater. */
  if (chaine.scenario && chaine.scenario.en_cours) {
    if (scenarioMod.enRoute(chaine.task_id)) return null;
    conclureScenario(chaine, { fini: false });
    chaine = chaineDe(taskId);
  }
  const etats = etat(chaine);
  if (etats.some((s) => ACTIVE.has(s.base.etat) || ACTIVE.has(s.head.etat))) return null;
  const sig = sigEtape1(chaine);
  if (chaine.scenario && rejeuActif(chaine)) return null;
  for (let i = 0; i < etats.length; i += 1) {
    if (chaine.steps[i].erreur) continue;
    for (const quoi of COTES) {
      if (etats[i][quoi].etat !== 'todo') continue;
      enCours.add(chaine.id);
      try { return await lancerCote(chaine, i, quoi); } finally { enCours.delete(chaine.id); }
    }
    // La branche casse ce vérificateur : la session qui l'a écrite cherche pourquoi (étape 2).
    if (etats[i].head.etat === 'broken' && diagnostic.peutDiagnostiquer(chaine.steps[i], sig, chaine.steps)) {
      return lancerDiagnostic(chaine, i, etats[i].head.verification_id, sig);
    }
  }
  let finale = etats.every((s) => s.head.etat === 'pass') && !chaine.steps.some((s) => s.erreur) ? 'passed' : 'attention';
  /* TOUT EST VERT : les tests, s'ils sont demandés (étape 3). L'agent écrit, les vérificateurs rejouent,
     l'agent corrige ; l'étape ne rend la main qu'arrêtée — validée, ou « À toi ». */
  if (finale === 'passed') {
    const task = db.prepare('SELECT * FROM task WHERE id = ?').get(chaine.task_id);
    const cfg = configScenario(task);
    if (cfg) {
      /* Une seule fois à la fois par chaîne : deux vérifications qui finissent ensemble appellent `avancer`
         deux fois, et l'étape (asynchrone : préparer un clone prend du temps) partirait deux fois. */
      if (etapeEnCours.has(chaine.id)) return null;
      etapeEnCours.add(chaine.id);
      let r;
      try { r = await phaseScenario(chaineDe(taskId), task); } finally { etapeEnCours.delete(chaine.id); }
      if (r === 'lance') return null;
      finale = r;
      chaine = chaineDe(taskId);
    }
  }
  if (finale !== chaine.status) {
    ecrire(chaine.id, chaine.steps, finale);
    if (finale === 'passed' || finale === 'validated') {
      notes.fermerTodoAuto('chaine_verif', chaine.task_id);
      notify.push('session_done', { task_id: chaine.task_id, chaine: finale });
    } else signalerAttention(chaine);
  }
  return null;
}

/* ---------- Le diagnostic ---------- */

function lancerDiagnostic(chaine, index, verificationId, sig) {
  const task = db.prepare('SELECT * FROM task WHERE id = ?').get(chaine.task_id);
  const step = chaine.steps[index];
  let diag;
  try {
    diag = diagnostic.lancer(task, step, verificationId, sig, { couverts: groupes.couvertureVerifier(step.verifier_id), projets: projets(task.id) });
  } catch (e) {
    chaine.steps[index] = { ...step, erreur: e.message };
    ecrire(chaine.id, chaine.steps, 'attention');
    signalerAttention(chaine);
    return null;
  }
  chaine.steps[index] = { ...step, diag };
  ecrire(chaine.id, chaine.steps, 'running');
  return null;
}
/* Ce que la session a rendu, écrit sur l'étape : la cause et sa preuve, pour la carte. */
/* UNE CORRECTION DEMANDÉE QUI NE POUSSE RIEN — l'agent a relancé les tests et ils passent, ou la cause était hors du
   code et a disparu : la branche oublie ses échecs et se rejoue sur les mêmes commits. Verte, la chaîne avance ;
   rouge deux fois, elle revient sur « À toi ». Un diagnostic automatique, lui, ne relance rien sans commit. */
function conclureDiagnostics(chaine) {
  const sig = sigEtape1(chaine);
  const steps = chaine.steps.map((s) => {
    if (!(s.diag && s.diag.en_cours)) return s;
    const demandee = !!s.diag.en_cours.corriger;
    /* A-T-ELLE POUSSÉ ? La frise et la carte le disent : un commit (son SHA court) ou rien. */
    const pousse = s.diag.en_cours.sig !== sig;
    const sha = pousse ? ((projets(chaine.task_id).find((p) => p.commit_sha) || {}).commit_sha || '').slice(0, 8) : '';
    const n = { ...s, diag: { ...s.diag, en_cours: null, dernier: { ...diagnostic.conclure(chaine.task_id, s.diag), ...(demandee ? { corriger: true } : {}), pousse, ...(sha ? { sha } : {}) } } };
    if (demandee && s.diag.en_cours.sig === sig) n.head = { ...(s.head || {}), depuis: ((s.head || {}).runs || []).length };
    return n;
  });
  ecrire(chaine.id, steps, null);
}

/* ---------- L'étape tests ---------- */

/* Les dépôts de tests touchés, leurs SHA : avec ceux de la session, ce que les lancements du rejeu ont vu. */
const sigRejeu = (chaine) => `${signature(chaine.task_id)}|${((chaine.scenario || {}).depots || []).filter((d) => d.zone === 'tests')
  .map((d) => `${d.repo_id}:${d.sha_final || d.sha_depart}`).join(',')}`;
/* L'état du rejeu, vérificateur par vérificateur, dans l'ordre de la chaîne : deux essais chacun, comme un
   côté (`etatCote`). */
function etatsRejeu(chaine) {
  const sc = chaine.scenario || {};
  const par = sc.rejeu || {};
  const sig = sigRejeu(chaine);
  const parId = verifs(Object.values(par).flatMap((r) => (r.runs || []).map((x) => x.verification_id)));
  return chaine.steps.map((s) => ({ verifier_id: s.verifier_id, verifier_name: s.verifier_name,
    ...etatCote(par[s.verifier_id] || {}, 'head', sig, parId) }));
}
const rejeuActif = (chaine) => !!(chaine.scenario && chaine.scenario.a_rejouer && etatsRejeu(chaine).some((r) => ACTIVE.has(r.etat)));

/* Rend 'lance' (quelque chose part ou attend : l'agent, un vérificateur), 'validated' ou 'attention'. Toute
   sortie arrêtée passe par `sortirScenario`. */
async function phaseScenario(chaine, task) {
  let scen = chaine.scenario || {};
  // Conclue par le constat (couvert, ou une erreur) : on sort par la porte.
  if (scen.final) return scen.prepare ? sortirScenario(chaine, task, scen, 'validated') : 'validated';
  if (scen.erreur) return scen.prepare ? sortirScenario(chaine, task, scen, 'attention') : 'attention';
  // « Couvert selon l'IA » : rien ne se valide avant qu'un humain confirme ou rejette (`deciderCouvert`).
  if (scen.a_confirmer) return scen.prepare ? sortirScenario(chaine, task, scen, 'attention') : 'attention';
  if (scen.en_cours) return 'lance';   // la passe de l'agent tourne : sa fin relancera
  if (!scen.prepare) {
    const r = await scenarioMod.preparer(task, scen);
    if (r.erreur) return sortirScenario(chaine, task, { ...scen, erreur: r.erreur, cause: r.cause || 'preparer' }, 'attention');
    const sig = signature(task.id);
    scen = { ...scen, prepare: true, depots: [...(scen.depots || []).filter((d) => d.zone !== 'tests'), ...r.depots], positions: r.positions,
      sig_chaine: scen.sig_chaine || sig, sigs_etape: [...new Set([...(scen.sigs_etape || []), sig])] };
    ecrireScenario(chaine.id, scen);
  }
  if (!scen.ecrit) return lancerPasse(chaine, task, scen, { quoi: 'ecrire' });
  if (scen.reprise) {
    if ((scen.corrections || 0) >= scenarioMod.MAX_CORRECTIONS) {
      return sortirScenario(chaine, task, { ...scen, erreur: scen.reprise.raison, cause: scen.reprise.couvert ? 'couvert' : 'json' }, 'attention');
    }
    return lancerPasse(chaine, task, scen, { quoi: 'corriger', raison: scen.reprise.raison });
  }
  if (scen.final === 'couvert') return sortirScenario(chaine, task, { ...scen, final: 'couvert' }, 'validated');
  if (!scen.a_rejouer) return 'attention';
  /* LE REJEU : tous les vérificateurs de la chaîne, dans l'ordre, côté branche seulement, commandes
     inchangées. Un vérificateur rouge deux fois n'arrête pas les suivants : ils tournent tous, puis on conclut. */
  const etats = etatsRejeu(chaine);
  if (etats.some((r) => ACTIVE.has(r.etat))) return 'lance';
  const suivant = etats.findIndex((r) => r.etat === 'todo');
  if (suivant >= 0) { await lancerRejeu(chaine, task, suivant); return 'lance'; }
  const rouges = etats.filter((r) => r.etat !== 'pass');
  if (!rouges.length) return sortirScenario(chaine, task, { ...scen, final: 'vert' }, 'validated');
  if ((scen.corrections || 0) < scenarioMod.MAX_CORRECTIONS) {
    return lancerPasse(chaine, task, scen, { quoi: 'corriger', rouges: rouges.map((r) => ({ nom: r.verifier_name, verification_id: r.verification_id })) });
  }
  return sortirScenario(chaine, task, { ...scen, erreur: t('task.chaine.scen.still-red', { names: rouges.map((r) => r.verifier_name).join(', ') }), cause: 'rouge',
    rouge: rouges.map((r) => ({ verifier_id: r.verifier_id, nom: r.verifier_name, verification_id: r.verification_id })) }, 'attention');
}
function lancerPasse(chaine, task, scen, opts) {
  try {
    ecrireScenario(chaine.id, scenarioMod.lancerAgent(task, scen, opts));
    ecrire(chaine.id, chaine.steps, 'running');
    return 'lance';
  } catch (e) {
    return sortirScenario(chaine, task, { ...scen, erreur: e.message, cause: 'agent' }, 'attention');
  }
}
async function lancerRejeu(chaine, task, index) {
  const step = chaine.steps[index];
  const scen = chaine.scenario;
  try {
    const verifier = db.prepare('SELECT * FROM verifier WHERE id = ?').get(step.verifier_id);
    if (!verifier) throw new Error(t('err.verify.verifier-gone'));
    const { cibles, positions } = await preparerCote(verifier, task.id, 'head', { tests: (scen.depots || []).filter((d) => d.zone === 'tests') });
    const { verification } = creerVerification({ verifier, cibles, enFile: true, automatique: true, origine: origineChaine(chaine.task_id), positions });
    db.prepare('UPDATE verification SET chaine_id = ? WHERE id = ?').run(chaine.id, verification.id);
    const frais = chaineDe(task.id).scenario;
    const r = (frais.rejeu || {})[step.verifier_id] || { runs: [], depuis: 0 };
    const rejeu = { ...(frais.rejeu || {}), [step.verifier_id]: { ...r, runs: [...(r.runs || []), { verification_id: verification.id, sig: sigRejeu(chaineDe(task.id)), at: maintenant() }] } };
    ecrireScenario(chaine.id, { ...frais, rejeu });
    ecrire(chaine.id, chaine.steps, 'running');
  } catch (e) {
    sortirScenario(chaine, task, { ...chaineDe(task.id).scenario, erreur: `${step.verifier_name} : ${e.message}`, cause: 'rejeu' }, 'attention');
    ecrire(chaine.id, chaine.steps, 'attention');
    signalerAttention(chaine);
  }
}
/* LA SORTIE DE L'ÉTAPE, quelle qu'elle soit. Validée : les merge requests de tests passent de brouillon à
   prêtes — en arrière-plan, la forge ne retient pas la chaîne ; un refus reste dit sur la carte. */
function sortirScenario(chaine, task, scen, finale) {
  const s = { ...scen, prepare: false };
  ecrireScenario(chaine.id, s);
  if (finale === 'validated' && (s.depots || []).some((d) => d.zone === 'tests' && d.mr_iid && !d.mr_pret)) {
    scenarioMod.marquerPretes(s).then((depots) => {
      const frais = chaineDe(task.id);
      if (frais && frais.scenario) ecrireScenario(chaine.id, { ...frais.scenario, depots });
    }).catch(() => { /* la MR reste en brouillon : rien d'autre ne dépend d'elle */ });
  }
  return finale;
}
function conclureScenario(chaine, { fini }) {
  const task = db.prepare('SELECT * FROM task WHERE id = ?').get(chaine.task_id);
  const s = scenarioMod.conclure(task, chaine.scenario, { fini });
  // Les commits de cette passe dans la session : la chaîne ne les rejoue pas elle-même (voir `sigEtape1`).
  s.sigs_etape = [...new Set([...(s.sigs_etape || []), signature(task.id)])];
  ecrireScenario(chaine.id, s);
}

/* Après un redémarrage : une étape tests dont la passe tournait — son job est perdu. Les clones qu'elle avait
   déplacés reviennent où on les a trouvés (un échec est dit à la place de l'interruption) ; « À toi », avec la
   cause ; les branches restent, « Relancer » repart de là. */
function reprendreApresRedemarrage() {
  for (const c of db.prepare("SELECT task_id FROM verif_chaine WHERE scenario_json LIKE '%\"en_cours\":{%'").all()) {
    const chaine = chaineDe(c.task_id);
    if (!chaine || !chaine.scenario || !chaine.scenario.en_cours || scenarioMod.enRoute(c.task_id)) continue;
    const sorties = Object.values(chaine.scenario.en_cours.sorties || {});
    ecrireScenario(chaine.id, { ...chaine.scenario, en_cours: null, prepare: false, erreur: t('task.chaine.scen.interrupted'), cause: 'redemarrage' });
    ecrire(chaine.id, chaine.steps, 'attention');
    signalerAttention(chaine);
    (async () => {
      const erreurs = [];
      for (const sortie of sorties) erreurs.push(...await taskrunner.restaurerClonesLaisses(sortie));
      if (!erreurs.length) return;
      const frais = chaineDe(c.task_id);
      if (frais && frais.scenario) ecrireScenario(frais.id, { ...frais.scenario, erreur: erreurs.join('\n'), cause: 'restauration' });
    })().catch(() => { /* la carte dit déjà l'interruption */ });
  }
}

/* « À toi » : la notification d'une question, et une todo qui reste sous les yeux. */
function signalerAttention(chaine) {
  // La branche est peut-être en retard sur sa base : on le mesure tout de suite, pour proposer de la mettre à jour.
  majBase.mesurer(chaine.id, projets(chaine.task_id), signature(chaine.task_id)).catch(() => {});
  const tache = db.prepare('SELECT label, prompt FROM task WHERE id = ?').get(chaine.task_id) || {};
  const quoi = (tache.label || tache.prompt || '').split('\n')[0].slice(0, 80);
  notify.push('needs_input', { task_id: chaine.task_id, chaine: 1 });
  try {
    notes.todoAuto('chaine_verif', chaine.task_id,
      t('task.chaine.todo-title', { id: chaine.task_id, quoi }), t('task.chaine.todo-note'));
  } catch { /* une todo qu'on n'a pas pu poser ne doit pas arrêter la chaîne */ }
}

/* ---------- Les portes ---------- */

/* Les étapes d'une chaîne, refaites sur la liste de vérificateurs de la session : un vérificateur
   gardé garde ses lancements, un retiré disparaît, un ajouté arrive vierge. */
function etapesPour(task, anciennes = []) {
  return idsChaine(task).map((id) => {
    const avant = anciennes.find((s) => s.verifier_id === id);
    const nom = (db.prepare('SELECT name FROM verifier WHERE id = ?').get(id) || {}).name || `#${id}`;
    return avant ? { ...avant, verifier_name: nom } : { verifier_id: id, verifier_name: nom, base: { runs: [], depuis: 0 }, head: { runs: [], depuis: 0 } };
  });
}

/* Une session a fini une passe (code, suivi, convergence, push) : la chaîne démarre, ou reprend là où
   elle en est — un nouveau commit rend la branche à revérifier, rien d'autre. Sans chaîne choisie :
   rien. */
async function apresSession(taskId, onLog = () => {}) {
  const task = db.prepare('SELECT * FROM task WHERE id = ?').get(Number(taskId));
  if (!task || task.kind === 'explore' || !idsChaine(task).length) return null;
  if (!projets(task.id).length) { onLog(t('log.chaine.skipped', { raison: t('err.chaine.nothing-pushed') })); return null; }
  const avant = chaineDe(task.id);
  const steps = etapesPour(task, avant ? avant.steps : []).map((s) => ({ ...s, erreur: null }));
  // Le statut n'est pas touché : `avancer` le recalcule, et ne redit « À toi » que s'il change.
  if (avant) ecrire(avant.id, steps, null);
  else {
    db.prepare('INSERT INTO verif_chaine (task_id, steps_json, status, created_at, updated_at) VALUES (?,?,?,?,?)')
      .run(task.id, JSON.stringify(steps), 'running', maintenant(), maintenant());
  }
  onLog(t('log.chaine.started', { n: steps.length, count: steps.length }));
  // Une passe de la session vient de finir : si c'était un diagnostic, sa réponse est là.
  const apres = chaineDe(task.id);
  const diagnostiquees = apres.steps.filter((s) => s.diag && s.diag.en_cours).map((s) => s.verifier_id);
  if (diagnostiquees.length) {
    conclureDiagnostics(apres);
    for (const s of chaineDe(task.id).steps.filter((x) => diagnostiquees.includes(x.verifier_id))) {
      onLog(t('log.chaine.diagnosed', { name: s.verifier_name, cause: s.diag.dernier.cause }));
    }
  }
  const avecScenario = chaineDe(task.id);
  if (avecScenario.scenario && avecScenario.scenario.en_cours) conclureScenario(avecScenario, { fini: true });
  // La passe vient de finir : si c'était la mise à jour avec la base (conflits), elle a poussé, ou non.
  majBase.conclure(avecScenario, signature(task.id), { force: true });
  return avancer(task.id);
}

/* LA SESSION A ÉTÉ MODIFIÉE : sa chaîne a pu perdre des vérificateurs, ou disparaître. Ce qu'un vérificateur retiré
   avait lancé (en file ou en cours) s'arrête — sinon il tournerait pour rien, et une ligne restée « en file »
   s'afficherait en cours pour toujours. Les étapes se refont sur la nouvelle liste ; sans chaîne, il n'en reste
   aucune. */
function apresEdition(taskId) {
  const chaine = chaineDe(taskId);
  if (!chaine) return { arretees: 0 };
  const task = db.prepare('SELECT * FROM task WHERE id = ?').get(Number(taskId));
  const gardes = new Set(idsChaine(task));
  const { stopJob } = require('./ordonnanceur');
  let arretees = 0;
  const vivantes = db.prepare(`SELECT v.id, v.verifier_id, j.id job_id FROM verification v
    LEFT JOIN job j ON j.target_kind = 'verification' AND j.target_id = v.id AND j.status IN ('queued', 'running')
    WHERE v.chaine_id = ? AND v.status IN ('queued', 'running')`).all(chaine.id);
  for (const v of vivantes) {
    if (gardes.has(v.verifier_id)) continue;
    if (v.job_id) { try { stopJob(v.job_id); } catch { /* déjà fini entre-temps */ } }
    // Sans job (ou annulé en file) : la ligne est conclue ici ; un job en cours la conclut en s'arrêtant.
    db.prepare(`UPDATE verification SET status = 'error', verdict = 'verify_error', finished_at = ?
      WHERE id = ? AND status = 'queued'`).run(maintenant(), v.id);
    arretees += 1;
  }
  ecrire(chaine.id, etapesPour(task, chaine.steps), null);
  return { arretees };
}

/* « Relancer » : les côtés cassés oublient leurs échecs (la base corrigée à la main, l'environnement
   réparé), les erreurs de lancement s'effacent, et la chaîne repart de ce qui n'est pas vert. */
async function relancer(taskId) {
  const chaine = chaineDe(taskId);
  /* Jamais partie (la session ou sa convergence s'est arrêtée avant) : « Continuer » la démarre. */
  if (!chaine) {
    await apresSession(taskId);
    const r = resume(taskId);
    if (!r) throw new Error(t('err.chaine.not-found'));
    return r;
  }
  const etats = etat(chaine);
  const scenActif = chaine.scenario && (chaine.scenario.en_cours || rejeuActif(chaine));
  if (etats.some((s) => ACTIVE.has(s.base.etat) || ACTIVE.has(s.head.etat))
    || chaine.steps.some((s) => s.diag && s.diag.en_cours) || scenActif || majBase.enCours(chaine)) throw new Error(t('err.chaine.running'));
  const steps = chaine.steps.map((s, i) => {
    const n = { ...s, erreur: null };
    for (const quoi of COTES) {
      if (etats[i][quoi].etat === 'broken') n[quoi] = { ...n[quoi], depuis: (n[quoi].runs || []).length };
    }
    // Relancer après une correction à la main : le diagnostic a de nouveau ses tours — ceux de la chaîne aussi.
    if (etats[i].head.etat === 'broken' && n.diag && !n.diag.en_cours) n.diag = null;
    else if (n.diag && !n.diag.en_cours) n.diag = { ...n.diag, auto: 0 };
    return n;
  });
  ecrire(chaine.id, steps, 'running');
  /* L'étape tests : l'erreur s'efface et la préparation est refaite (les branches existantes sont reprises).
     Rouge après ses corrections : le rejeu oublie ses échecs et les corrections repartent de zéro. Rien
     d'écrit (la session n'avait rien rendu, ou un push a échoué) : les passes repartent. */
  if (chaine.scenario) {
    const sc = chaine.scenario;
    const rejeu = Object.fromEntries(Object.entries(sc.rejeu || {}).map(([k, r]) => [k, { ...r, depuis: (r.runs || []).length }]));
    ecrireScenario(chaine.id, { ...sc, erreur: null, cause: null, prepare: false, rouge: null,
      ecrit: ['rien', 'interrompu', 'redemarrage', 'push', 'clone', 'restauration'].includes(sc.cause) ? !!sc.a_rejouer : sc.ecrit,
      reprise: null, ...(sc.cause === 'rouge' ? { rejeu, corrections: 0 } : {}) });
  }
  notes.fermerTodoAuto('chaine_verif', chaine.task_id);
  await avancer(taskId);
  return resume(taskId);
}

/* « CORRIGER AVEC L'AGENT » : la branche casse ce vérificateur (rouge deux fois, base verte) et la chaîne s'est
   arrêtée — diagnostic épuisé, ou conclu ailleurs que sur la branche. Rejouer sur les mêmes commits redonnerait le
   même rouge : la session qui a écrit le code est reprise avec l'échec, pour CORRIGER (même hors du plafond de
   diagnostics — c'est demandé). Elle pousse : les commits changent, la chaîne rejoue la branche d'elle-même. Elle
   ne pousse rien (cause hors de la branche, preuve à l'appui) : la chaîne revient sur « À toi », avec sa conclusion. */
// Quelque chose tourne ou attend sa passe : un côté, un diagnostic, la mise à jour avec la base, la session.
const occupee = (chaine, etats) => etats.some((s) => ACTIVE.has(s.base.etat) || ACTIVE.has(s.head.etat))
  || chaine.steps.some((s) => s.diag && s.diag.en_cours) || majBase.enCours(chaine) || diagnostic.enRoute(chaine.task_id);

/* « METTRE À JOUR AVEC LA BASE ET RELANCER » : la branche récupère sa base (sans IA si c'est propre, par l'agent en
   conflit), le commit poussé change la signature, et la chaîne rejoue la branche. */
async function rattraper(taskId) {
  const chaine = chaineDe(taskId);
  if (!chaine) throw new Error(t('err.chaine.not-found'));
  if (occupee(chaine, etat(chaine))) throw new Error(t('err.chaine.running'));
  const task = db.prepare('SELECT * FROM task WHERE id = ?').get(chaine.task_id);
  const r = await majBase.lancer(chaine, task, projets(task.id), () => signature(task.id));
  if (r.demo) return { ...resume(taskId), maj_resultat: { recuperes: r.recuperes, conflits: 0, base: r.base } };
  const steps = chaineDe(taskId).steps.map((s) => ({ ...s, erreur: null }));
  ecrire(chaine.id, steps, 'running');
  notes.fermerTodoAuto('chaine_verif', chaine.task_id);
  if (!r.job) await avancer(taskId);
  return { ...resume(taskId), maj_resultat: { recuperes: r.recuperes, conflits: r.conflits, base: r.base } };
}

function etapeACorriger(taskId, index) {
  const chaine = chaineDe(taskId);
  if (!chaine) throw new Error(t('err.chaine.not-found'));
  const etats = etat(chaine);
  if (occupee(chaine, etats)) throw new Error(t('err.chaine.running'));
  const i = Number(index);
  if (!etats[i] || etats[i].head.etat !== 'broken') throw new Error(t('err.chaine.not-fixable'));
  const task = db.prepare('SELECT * FROM task WHERE id = ?').get(chaine.task_id);
  const step = chaine.steps[i];
  return { chaine, i, task, step, verificationId: etats[i].head.verification_id,
    contexte: { couverts: groupes.couvertureVerifier(step.verifier_id), projets: projets(task.id) } };
}
// La consigne qui partirait, à relire et ajuster dans la fenêtre « Corriger avec l'agent ».
function apercuCorrection(taskId, index) {
  const { task, step, verificationId, contexte } = etapeACorriger(taskId, index);
  return { verifier_name: step.verifier_name, consigne: diagnostic.consigneCorrection(task, step, verificationId, contexte) };
}
/* `consigne` : ajustée dans la fenêtre — sinon celle de l'aperçu. */
async function corriger(taskId, index, { consigne = null } = {}) {
  const { chaine, i, task, step, verificationId, contexte } = etapeACorriger(taskId, index);
  const diag = diagnostic.lancer(task, step, verificationId, sigEtape1(chaine),
    { ...contexte, corriger: true, instruction: consigne && String(consigne).trim() ? String(consigne) : null });
  chaine.steps[i] = { ...step, erreur: null, diag };
  ecrire(chaine.id, chaine.steps, 'running');
  notes.fermerTodoAuto('chaine_verif', chaine.task_id);
  return resume(taskId);
}

/* Une passe de la session arrêtée ou en erreur : si c'était l'étape tests, la chaîne la conclut. Rien d'autre
   ne repart sur un arrêt. */
async function apresArret(taskId) {
  const c = chaineDe(taskId);
  return c && c.scenario && c.scenario.en_cours ? avancer(taskId) : null;
}

/* Appelé par l'exécutant d'une vérification qui finit : la chaîne passe au côté suivant (ou relance le
   même, pour son deuxième essai). */
async function apresVerification(verificationId) {
  const v = db.prepare('SELECT chaine_id FROM verification WHERE id = ?').get(verificationId);
  if (!v || !v.chaine_id) return null;
  const c = db.prepare('SELECT task_id FROM verif_chaine WHERE id = ?').get(v.chaine_id);
  return c ? avancer(c.task_id) : null;
}

/* L'étape tests, pour la carte et la frise. */
/* « COUVERT SELON L'IA » : Confirmer (validée, avec qui et quand) ou Rejeter avec une raison (l'étape tests reprend
   avec elle). La todo « À toi » se ferme : la chaîne repart d'elle-même. */
async function deciderCouvert(taskId, { decision, raison } = {}) {
  const chaine = chaineDe(taskId);
  if (!chaine || !chaine.scenario) throw Object.assign(new Error(t('err.chaine.couvert-rien')), { status: 409 });
  const scen = scenarioMod.decider(chaine.scenario, { decision, raison, par: identite.nom() || null });
  ecrireScenario(chaine.id, scen);
  ecrire(chaine.id, chaine.steps, 'running');
  notes.fermerTodoAuto('chaine_verif', chaine.task_id);
  await avancer(taskId);
  return resume(taskId);
}

function resumeScenario(chaine) {
  const sc = chaine.scenario;
  const task = db.prepare('SELECT verify_chain_scenario FROM task WHERE id = ?').get(chaine.task_id) || {};
  const cfg = scenarioMod.lireScenario(task) || {};
  const relu = (d) => {
    if (d.zone !== 'session' || !d.mr_iid || !d.sha_final || d.sha_final === d.sha_depart) return null;
    const mr = db.prepare('SELECT reviewed_sha FROM mr WHERE repo_id = ? AND iid = ?').get(d.repo_id, d.mr_iid);
    return !!(mr && mr.reviewed_sha === d.sha_final);
  };
  const depots = (sc.depots || []).filter((d) => d.zone === 'tests' || (d.sha_final && d.sha_final !== d.sha_depart)).map((d) => ({
    zone: d.zone, repo_id: d.repo_id, project: d.project, branche: d.branche, sha_depart: d.sha_depart, sha_final: d.sha_final || null,
    ajoutes: d.ajoutes || [], modifies: d.modifies || [], supprimes: d.supprimes || [], tests: d.tests || [],
    mr_iid: d.mr_iid || null, mr_url: d.mr_url || null, relu: relu(d),
    // Zone Tests : la merge request du dépôt de tests, en brouillon jusqu'au vert (`mr_pret`), ou le refus de la forge.
    ...(d.zone === 'tests' ? { mr_pret: !!d.mr_pret, mr_erreur: d.mr_erreur || null } : {}),
  }));
  return {
    en_cours: sc.en_cours ? sc.en_cours.quoi : null, final: sc.final || null,
    erreur: sc.erreur || null, cause: sc.cause || null, corrections: sc.corrections || 0, max: scenarioMod.MAX_CORRECTIONS,
    // `a_confirmer` : couvert selon l'IA, en attente d'un humain. La chaîne n'arrive à l'étape tests que base verte.
    couvert: sc.couvert ? { ...sc.couvert, base_verte: true } : null, a_confirmer: !!sc.a_confirmer, depots, code_modifie: sc.code_modifie || [],
    attendu: cfg.attendu || null, attendu_source: cfg.attendu_source || null, demarre: !!(sc.prepare || sc.ecrit || sc.en_cours),
    rejeu: sc.a_rejouer ? etatsRejeu(chaine) : [],
  };
}

/* LE COMMIT DE TESTS NON RELU, PAR MERGE REQUEST : l'étape tests a poussé un commit dans la MR d'une session, et
   aucune review ne couvre encore son SHA. `repo_id:iid` → le SHA. L'étape ne relance ni review ni convergence :
   la carte de la MR le dit, la re-review incrémentale existante suffit. */
function commitsDeTestsParMr() {
  const out = new Map();
  for (const c of db.prepare('SELECT scenario_json FROM verif_chaine WHERE scenario_json IS NOT NULL').all()) {
    for (const d of (lire(c.scenario_json, {}) || {}).depots || []) {
      if (d.zone === 'session' && d.mr_iid && d.sha_final && d.sha_final !== d.sha_depart) out.set(`${d.repo_id}:${d.mr_iid}`, d.sha_final);
    }
  }
  return out;
}

/* La vue de diff d'un dépôt touché à l'étape tests : du SHA de départ au dernier commit de l'étape, dans le
   clone local de l'utilisateur (zone Tests, lu par ses commits) ou le clone de Mergerie (zone Session). */
function contexteDiffTests(taskId, repoId) {
  const chaine = chaineDe(taskId);
  let d = chaine && chaine.scenario && (chaine.scenario.depots || []).find((x) => x.repo_id === Number(repoId) && x.sha_final);
  /* Un test COUVERT cité dans un dépôt de la session que l'étape n'a pas touché : on le lit à la tête de la branche
     (« voir le fichier » de « couvert selon l'IA »). */
  if (!d && chaine && chaine.scenario && chaine.scenario.couvert) {
    const p = projets(taskId).find((x) => x.repo_id === Number(repoId));
    const r = p && db.prepare('SELECT project FROM repo WHERE id = ?').get(p.repo_id);
    if (p && r) d = { zone: 'session', repo_id: p.repo_id, project: r.project, branche: p.branch, sha_depart: p.commit_sha, sha_final: p.commit_sha };
  }
  if (!d) return null;
  const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(d.repo_id);
  const cwd = d.zone === 'tests' ? d.chemin : (repo ? require('../git/git').cloneDirFor(require('../data/config').getConfig(), repo) : null);
  return cwd ? { cwd, ref: d.sha_final, target: d.sha_depart, shaRange: true, project: d.project, branch: d.branche, sortie: d.sortie || null } : null;
}

/* Ce que la carte de session affiche. */
function resume(taskId) {
  const chaine = chaineDe(taskId);
  if (!chaine) return null;
  const sc = chaine.scenario;
  const etats = etat(chaine);
  const prise = occupee(chaine, etats);
  /* Corrigeable : la branche casse ce vérificateur et rien ne tourne. Rejouer « sans changement » : une étape
     corrigeable dont le diagnostic n'a pas conclu à l'environnement ou à un scénario instable — les mêmes commits
     redonneront le même rouge, « Corriger avec l'agent » passe devant. */
  const corrigeable = (s) => !prise && s.head.etat === 'broken';
  const horsCode = (i) => { const d = chaine.steps[i].diag; return !!(d && d.dernier && ['environnement', 'instable'].includes(d.dernier.cause)); };
  return {
    status: chaine.status,
    // La branche en retard sur sa base (mesuré sur ces commits), et la dernière mise à jour avec elle.
    retard: prise ? null : majBase.retard(chaine, projets(taskId), signature(taskId), { attention: chaine.status === 'attention' }),
    maj: majBase.dernier(chaine),
    rejeu_sans_changement: chaine.status === 'attention' && etats.some((s, i) => corrigeable(s) && !horsCode(i)),
    // L'étape tests : ce qui a été écrit, où, prouvé par quels vérificateurs, et la merge request des tests.
    scenario: sc ? resumeScenario(chaine) : null,
    steps: etats.map((s, i) => {
      const d = chaine.steps[i].diag || null;
      return {
        ...s,
        corrigeable: corrigeable(s),
        erreur: chaine.steps[i].erreur || null,
        // Le diagnostic de la branche : en cours, ou sa dernière conclusion (cause, preuve), et les tours faits.
        // `corriger` : le dernier tour était une correction demandée à la main (« Corriger avec l'agent »).
        diag: d ? { en_cours: !!d.en_cours, corriger: !!((d.en_cours && d.en_cours.corriger) || (!d.en_cours && d.dernier && d.dernier.corriger)), rounds: d.rounds || 0,
          // Le dernier tour fini a-t-il poussé un commit ? `null` tant qu'un tour tourne, ou d'avant cette trace.
          pousse: !d.en_cours && d.dernier && d.dernier.pousse != null ? !!d.dernier.pousse : null, sha: (!d.en_cours && d.dernier && d.dernier.sha) || null, at: (!d.en_cours && d.dernier && d.dernier.at) || null, max: diagnostic.MAX_DIAG, cause: d.dernier ? d.dernier.cause : null, preuve: d.dernier ? d.dernier.preuve : '' } : null,
      };
    }),
  };
}

module.exports = { ciblesDeRelance, origineChaine, ESSAIS, idsChaine, normaliserChaine, apresSession, apresEdition, avancer, relancer, corriger, apercuCorrection, rattraper, apresVerification, apresArret, resume, deciderCouvert, reprendreApresRedemarrage, contexteDiffTests, commitsDeTestsParMr };
