'use strict';
/* LA FRISE D'UNE SESSION DE CODAGE, pour le cockpit : toutes les étapes de son déroulé, dans l'ordre, chacune
   avec son état — ce qui est fait, ce qui tourne, ce qui attend, ce qui viendra. Une lecture, aucun appel :
   l'état des projets, du job, des boucles de convergence, de la chaîne de validation et de son scénario.

     codage → push → [review, puis correction + review par passe] → [vérificateur : base, branche, diagnostic]…
            → [scénario : écrire, pousser, lancer] → validée

   Une étape porte `cle` (l'écran la nomme), `etat` (fait · en_cours · en_file · a_toi · echec · a_venir ·
   saute) et ce qui la précise : `n` (la passe), `nom` (le vérificateur), `projet`, `note`, `essai`, `detail`,
   `verification_id`, `seuil` et `max` (la note visée et les passes permises, sur une étape de convergence),
   `depuis` (l'heure où l'étape active a commencé — ou s'est mise à attendre). `si` marque une étape qui n'aura lieu que si la précédente ne suffit pas (une passe de
   convergence de plus, tant que la note reste sous le seuil). `courante` : l'index de la première étape qui
   tourne, attend ou a échoué. */
const db = require('../db');
const { getConfig } = require('../data/config');
const groupes = require('../data/groupes');
const scenarioMod = require('./chaine-scenario');
const chaineVerif = require('./chaine-verif');
const { convergeDefaults } = require('../review/converge');

const lire = (j, defaut) => { try { return JSON.parse(j); } catch { return defaut; } };
const ACTIVES = new Set(['en_cours', 'en_file', 'a_toi', 'echec']);

/* L'état d'un côté de vérificateur (`chaine-verif.etat`) dit dans la langue de la frise. */
function etatCote(c, attention) {
  if (!c) return 'a_venir';
  if (c.etat === 'pass') return 'fait';
  if (c.etat === 'running') return 'en_cours';
  if (c.etat === 'queued') return 'en_file';
  if (c.etat === 'broken') return attention ? 'a_toi' : 'echec';
  return 'a_venir';
}

/* Les étapes de la boucle de convergence d'un projet, depuis sa dernière boucle lancée pour cette session.
   Sans boucle encore (le job vient de partir), ce qui va se passer : la review, puis des passes possibles. */
function etapesConvergence(run, projet, maxDefaut) {
  const out = [];
  // La note visée et les passes permises : celles de la boucle, ou les réglages tant qu'elle n'est pas partie.
  const seuil = run ? run.threshold : convergeDefaults().threshold;
  const max = run ? run.max_passes : maxDefaut;
  const poser = () => { for (const e of out) { e.seuil = seuil; e.max = max; } return out; };
  if (!run) {
    out.push({ cle: 'review', n: 0, etat: 'a_venir', projet });
    for (let k = 1; k <= maxDefaut; k += 1) {
      out.push({ cle: 'fix', n: k, etat: 'a_venir', projet, si: true }, { cle: 'review', n: k, etat: 'a_venir', projet, si: true });
    }
    return poser();
  }
  // L'étape qui tourne a commencé au dernier changement d'étape (avant la colonne, au départ de la boucle).
  const depuis = run.phase_at || run.started_at || null;
  const notesLues = lire(run.notes_json, null);
  const notes = notesLues || [run.start_note];
  const p = run.passes_done || 0;
  const tourne = run.status === 'running';
  // Coupée (erreur, arrêt, serveur arrêté) : l'étape où elle en était porte l'échec.
  const coupe = run.status === 'error' || run.status === 'stopped';
  // Pas encore de note de départ : la première review tourne (la MR n'en avait pas, ou une périmée).
  const initialeEnCours = tourne && run.phase === 'review' && p === 0 && !notesLues;
  out.push({ cle: 'review', n: 0, etat: initialeEnCours ? 'en_cours' : (coupe && p === 0 && run.phase === 'review' && !notesLues ? 'echec' : 'fait'), projet, note: notes[0] == null ? null : notes[0], depuis: initialeEnCours ? depuis : null });
  for (let k = 1; k <= run.max_passes; k += 1) {
    if (k <= p) {
      out.push({ cle: 'fix', n: k, etat: 'fait', projet });
      let etat = 'fait';
      if (k === p && tourne && run.phase === 'review') etat = 'en_cours';
      else if (k === p && coupe && run.phase === 'review') etat = 'echec';
      out.push({ cle: 'review', n: k, etat, projet, note: notes[k] == null ? null : notes[k], depuis: etat === 'en_cours' ? depuis : null });
      continue;
    }
    /* Une question pendant la correction : la passe reprendra à la réponse — sa review suivra, puis les
       passes restantes si la note reste sous le seuil. */
    if (k === p + 1 && run.status === 'needs_input') {
      out.push({ cle: 'fix', n: k, etat: 'a_toi', projet, depuis: run.finished_at || depuis }, { cle: 'review', n: k, etat: 'a_venir', projet });
      for (let j = k + 1; j <= run.max_passes; j += 1) {
        out.push({ cle: 'fix', n: j, etat: 'a_venir', projet, si: true }, { cle: 'review', n: j, etat: 'a_venir', projet, si: true });
      }
      break;
    }
    if (k === p + 1 && coupe && run.phase === 'fix') { out.push({ cle: 'fix', n: k, etat: 'echec', projet, detail: run.message || '' }); break; }
    if (!tourne) break;   // finie : les passes qui n'ont pas eu lieu n'auront pas lieu
    const enCours = k === p + 1 && run.phase === 'fix';
    out.push({ cle: 'fix', n: k, etat: enCours ? 'en_cours' : 'a_venir', projet, si: !enCours, depuis: enCours ? depuis : null },
      { cle: 'review', n: k, etat: 'a_venir', projet, si: !enCours });
  }
  if (!tourne && run.status !== 'needs_input' && !(coupe && run.phase)) {
    out.push({ cle: 'converge-fin', etat: coupe ? 'echec' : 'fait', projet, detail: run.status, note: run.best_note == null ? null : run.best_note });
  }
  return poser();
}

/* DEPUIS QUAND : une étape qui tourne depuis 40 min ne se lit pas comme une qui vient de partir. L'heure vient
   de ce qui la porte — le job du codage, la vérification lancée ; une question, du dernier changement de la
   session. Sans source sûre, rien : mieux vaut ne rien dire qu'une durée fausse. */
function poserDepuis(etapes, { job, attente }) {
  const debutJob = job && !job.enFile ? (db.prepare('SELECT started_at FROM job WHERE id = ?').get(job.jobId) || {}).started_at : null;
  for (const e of etapes) {
    if (ACTIVES.has(e.etat) && e.etat !== 'echec' && !e.depuis) {
      if (e.verification_id) {
        const v = db.prepare('SELECT started_at, created_at FROM verification WHERE id = ?').get(e.verification_id);
        if (v) e.depuis = e.etat === 'en_file' ? v.created_at : (v.started_at || v.created_at);
      } else if (['plan', 'code', 'commit', 'push', 'mr'].includes(e.cle)) {
        e.depuis = e.etat === 'a_toi' ? attente(e) : (e.etat === 'en_cours' ? debutJob : null);
      }
    }
    if (!e.depuis) delete e.depuis;
  }
}

/* LA PHASE COMMUNE d'une session commune : son plan (« Planifier d'abord ») et son codage, une passe pour toutes les
   unités. Le plan se lit sur la première unité, qui porte la session d'agent. Le codage : en cours tant qu'une unité
   tourne, à toi si l'agent attend une réponse, en échec si toutes ont échoué, fait dès qu'une unité a du travail ou
   est « inchangée ». */
function etapesCommunes(tache, unites, { job, unTourne, scope }) {
  const out = [];
  const fait = (u) => !!u.commit_sha || ['committed', 'pushed', 'done', 'unchanged'].includes(u.status);
  let code = 'a_venir';
  if (unTourne) code = 'en_cours';
  else if (unites.some((u) => u.status === 'needs_input')) code = 'a_toi';
  else if (unites.every((u) => u.status === 'error')) code = 'echec';
  else if (unites.some(fait)) code = 'fait';
  else if (job) code = job.enFile ? 'en_file' : 'en_cours';
  if (tache.plan_first) {
    const p = etatPlan(scope, tache.id, unites[0], { codeFait: unites.some(fait), job, approbationEnCours: !!(job && job.entry && (job.entry.action === 'approve-plan' || (job.entry.opts || {}).approuver)) });
    out.push({ cle: 'plan', etat: p.plan, projet: null, commune: true, detail: p.plan === 'echec' ? String(unites[0].last_error || '').split('\n')[0].slice(0, 200) : '' });
    if (p.code) code = p.code;
  }
  const premiere = unites.find((u) => u.status === 'error');
  out.push({ cle: 'code', etat: code, projet: null, commune: true, detail: code === 'echec' && premiere ? String(premiere.last_error || '').split('\n')[0].slice(0, 200) : '' });
  return out;
}

/* Le vérificateur unique « Vérifier après » (sans chaîne) : sa dernière vérification depuis la session. */
/* « PLANIFIER D'ABORD » : l'étape Plan, avant le codage de chaque projet ou dossier. Les passes de l'unité
   disent où l'on en est : un plan rendu puis une passe d'une autre sorte = approuvé. Un job qui tourne
   planifie (première passe, révision) ou code après approbation (`approuve`). Tant que le plan n'est pas
   approuvé, le codage reste à venir. Rend `{ plan, code }` — `code` à `null` : le calcul habituel vaut. */
function etatPlan(scope, taskId, unite, { codeFait, job, approbationEnCours }) {
  const kinds = db.prepare('SELECT kind FROM agent_pass WHERE scope = ? AND task_id = ? AND unit_id = ? ORDER BY n').all(scope, taskId, unite.id).map((p) => p.kind);
  const dernierPlan = kinds.lastIndexOf('plan');
  const planRendu = dernierPlan >= 0;
  const approuve = codeFait || (planRendu && kinds.slice(dernierPlan + 1).length > 0);
  if (unite.status === 'planned') return { plan: 'a_toi', code: 'a_venir' };
  if (approuve) return { plan: 'fait', code: null };
  if (job || unite.status === 'running') {
    if (approbationEnCours) return { plan: 'fait', code: null };
    return { plan: job && job.enFile ? 'en_file' : 'en_cours', code: 'a_venir' };
  }
  if (unite.status === 'error') return planRendu ? { plan: 'fait', code: null } : { plan: 'echec', code: 'a_venir' };
  return { plan: 'a_venir', code: 'a_venir' };
}

function etapeVerificateur(task) {
  const v = db.prepare('SELECT id, name FROM verifier WHERE id = ?').get(task.verifier_id);
  if (!v) return null;
  const run = db.prepare('SELECT id, status, verdict FROM verification WHERE verifier_id = ? AND created_at >= ? ORDER BY id DESC LIMIT 1')
    .get(v.id, task.created_at || '');
  let etat = 'a_venir';
  if (run && run.status === 'queued') etat = 'en_file';
  else if (run && run.status === 'running') etat = 'en_cours';
  else if (run) etat = run.verdict === 'verified_pass' ? 'fait' : 'echec';
  return { cle: 'verif', nom: v.name, verifier_id: v.id, etat, verification_id: run ? run.id : null };
}

/* La chaîne : chaque vérificateur sur la base puis la branche (et son diagnostic), puis le scénario. */
function etapesChaine(task, chaine) {
  const out = [];
  const attention = !!(chaine && chaine.status === 'attention');
  if (chaine && chaine.steps) {
    for (const s of chaine.steps) {
      const base = { cle: 'verif', cote: 'base', nom: s.verifier_name, verifier_id: s.verifier_id, etat: etatCote(s.base, attention), essai: s.base.essai || 0, verification_id: s.base.verification_id || null };
      const head = { cle: 'verif', cote: 'head', nom: s.verifier_name, verifier_id: s.verifier_id, etat: base.etat === 'fait' ? etatCote(s.head, attention) : 'a_venir', essai: (s.head && s.head.essai) || 0, verification_id: (s.head && s.head.verification_id) || null };
      if (s.erreur) (base.etat === 'fait' ? head : base).etat = attention ? 'a_toi' : 'echec';
      if (s.erreur) (base.etat === 'fait' ? head : base).detail = s.erreur;
      out.push(base, head);
      if (s.diag) {
        let etat = 'fait';
        if (s.diag.en_cours) etat = 'en_cours';
        /* Une cause hors de la branche ne t'attend que tant que la branche est rouge : redevenue verte (rejouée,
           corrigée, mise à jour), le diagnostic est de l'histoire — la frise ne reste pas orange sur une chaîne validée. */
        else if (s.diag.cause && s.diag.cause !== 'branche' && s.head && s.head.etat === 'broken') etat = 'a_toi';
        out.push({ cle: 'diag', nom: s.verifier_name, verifier_id: s.verifier_id, etat, n: s.diag.rounds, detail: s.diag.cause || '', ...(s.diag.corriger ? { corriger: true } : {}),
          ...(s.diag.pousse != null ? { pousse: s.diag.pousse, sha: s.diag.sha || null } : {}) });
      }
    }
  } else {
    for (const id of lire(task.verify_chain, [])) {
      const v = db.prepare('SELECT name FROM verifier WHERE id = ?').get(Number(id));
      if (!v) continue;
      out.push({ cle: 'verif', cote: 'base', nom: v.name, verifier_id: Number(id), etat: 'a_venir' }, { cle: 'verif', cote: 'head', nom: v.name, verifier_id: Number(id), etat: 'a_venir' });
    }
  }
  /* L'ÉTAPE TESTS : écrire (une étape par dépôt touché, avec sa zone), rejouer (une par vérificateur, avec son
     essai), corriger (le numéro de la correction). « Déjà couvert » : écrire fait, avec les tests cités, le
     rejeu sans objet. Un dépôt de tests porte sa merge request (brouillon jusqu'au vert, puis prête). */
  const cfgScen = scenarioMod.lireScenario(task);
  let mrTests = null;
  if (cfgScen) {
    const sc = (chaine && chaine.scenario) || null;
    const noms = (chaine && chaine.steps ? chaine.steps.map((x) => ({ id: x.verifier_id, nom: x.verifier_name }))
      : lire(task.verify_chain, []).map((id) => ({ id: Number(id), nom: (db.prepare('SELECT name FROM verifier WHERE id = ?').get(Number(id)) || {}).name })))
      .filter((x) => x.nom);
    const touches = sc ? sc.depots.filter((d) => d.ajoutes.length || d.modifies.length || d.supprimes.length) : [];
    const mrs = sc ? sc.depots.filter((d) => d.zone === 'tests' && d.mr_url) : [];
    if (mrs.length) mrTests = mrs.every((d) => d.mr_pret) ? 'prete' : 'brouillon';
    const erreurEcrire = sc && sc.erreur && sc.cause !== 'rouge' ? (attention ? 'a_toi' : 'echec') : null;
    if (sc && sc.couvert && !touches.length) {
      // Couvert selon l'IA, pas encore confirmé : c'est à toi, pas fait.
      out.push({ cle: 'scen-ecrire', etat: sc.a_confirmer ? 'a_toi' : 'fait', couvert: sc.couvert.par, a_confirmer: !!sc.a_confirmer, detail: sc.couvert.raison || '' });
      for (const v of noms) out.push({ cle: 'scen-rejouer', nom: v.nom, verifier_id: v.id, etat: 'saute' });
    } else {
      if (!touches.length) {
        let etat = 'a_venir';
        if (sc && sc.en_cours === 'ecrire') etat = 'en_cours';
        else if (erreurEcrire) etat = erreurEcrire;
        out.push({ cle: 'scen-ecrire', etat, detail: etat === 'a_toi' || etat === 'echec' ? sc.erreur : '' });
      } else {
        touches.forEach((d, i) => out.push({ cle: 'scen-ecrire', etat: erreurEcrire && i === touches.length - 1 ? erreurEcrire : 'fait', projet: d.project, zone: d.zone,
          compte: { ajoutes: d.ajoutes.length, modifies: d.modifies.length, supprimes: d.supprimes.length },
          ...(d.zone === 'tests' && d.mr_url ? { mr: { url: d.mr_url, iid: d.mr_iid, pret: !!d.mr_pret } } : {}),
          detail: erreurEcrire && i === touches.length - 1 ? sc.erreur : '' }));
      }
      const parId = new Map(((sc && sc.rejeu) || []).map((r) => [r.verifier_id, r]));
      for (const v of noms) {
        const r = parId.get(v.id);
        out.push({ cle: 'scen-rejouer', nom: v.nom, verifier_id: v.id, etat: r ? etatCote(r, attention) : 'a_venir',
          essai: r ? r.essai || 0 : 0, verification_id: r ? r.verification_id || null : null });
      }
      if (sc && (sc.en_cours === 'corriger' || sc.corrections)) {
        out.push({ cle: 'scen-corriger', etat: sc.en_cours === 'corriger' ? 'en_cours' : 'fait', n: sc.corrections || 0, max: sc.max });
      }
    }
  }
  const valide = chaine && ['validated', 'passed'].includes(chaine.status);
  // Les tests d'un dépôt séparé vivent dans leur merge request : la validation dit où elle en est.
  out.push({ cle: 'validee', etat: valide ? 'fait' : 'a_venir', ...(mrTests ? { mr_tests: mrTests } : {}) });
  return out;
}

/* LA SESSION A-T-ELLE DÉJÀ CONVERGÉ ? Une boucle de convergence lancée depuis sa création sur la MR d'un de ses
   projets. « …puis converger » ne fait converger le lancement complet qu'avant : une relance ensuite reste une
   relance — on reconverge depuis la carte. */
function aConverge(task) {
  return !!db.prepare(`SELECT 1 FROM task_target tt JOIN mr ON mr.repo_id = tt.repo_id AND mr.iid = tt.mr_iid
    JOIN convergence_run cr ON cr.mr_id = mr.id AND cr.started_at >= ? WHERE tt.task_id = ? LIMIT 1`).get(task.created_at || '', task.id);
}

function etapeCriteres(task, job) {
  const criteres = require('../session/criteres');
  if (!criteres.actif(task)) return null;
  if (criteres.validee(task.id)) return { cle: 'criteres', etat: 'fait', projet: null, detail: '' };
  if (task.status === 'criteria') return { cle: 'criteres', etat: 'a_toi', projet: null, detail: '' };
  if (job) return { cle: 'criteres', etat: job.enFile ? 'en_file' : 'en_cours', projet: null, detail: '' };
  if (task.status === 'error') return { cle: 'criteres', etat: 'echec', projet: null, detail: String(task.last_error || '').split('\n')[0].slice(0, 200) };
  return { cle: 'criteres', etat: 'a_venir', projet: null, detail: '' };
}

function frise(task, { chaine = null, job = null } = {}) {
  const cibles = db.prepare(`SELECT tt.id, tt.repo_id, tt.status, tt.commit_sha, tt.mr_iid, tt.mr_url, tt.last_error, tt.followup_failed, r.project FROM task_target tt
    JOIN repo r ON r.id = tt.repo_id WHERE tt.task_id = ? ORDER BY tt.id`).all(task.id);
  const plusieurs = cibles.length > 1;
  const jobKind = job ? (db.prepare('SELECT kind FROM job WHERE id = ?').get(job.jobId) || {}).kind : null;
  const etapes = [];

  /* PAR PROJET : son codage, son push, sa boucle de convergence — chaque étape porte son projet quand la session
     en a plusieurs, et l'écran dessine une frise par projet. La chaîne, qui porte sur l'ensemble, vient après. */
  const pousser = task.auto_push || task.verify_chain || task.converge_after || jobKind === 'converge-session';
  const maxDefaut = Number(getConfig().converge_max_passes) || 3;
  const unTourne = cibles.some((c) => c.status === 'running');
  /* SESSION COMMUNE (« Un seul agent pour tous les dépôts ») : le plan et le codage sont UNE passe — une phase commune
     en tête (sans cible : l'écran la range dans les étapes communes). Chaque dépôt garde ensuite son Commit
     (« inchangé » : sauté), son push et sa convergence. */
  /* « CRITÈRES D'ABORD » : une étape commune en tête — relevés, puis validés par un humain avant tout plan ou code. */
  const crit = etapeCriteres(task, job);
  if (crit) etapes.push(crit);
  const enCommun = !!task.commune && plusieurs;
  if (enCommun) etapes.push(...etapesCommunes(task, cibles, { job, unTourne, scope: 'task' }));
  for (const c of cibles) {
    const projet = plusieurs ? c.project : null;
    const debut = etapes.length;
    // Chaque étape de ce projet porte sa cible : la carte la range sous la ligne du dépôt.
    const marquer = () => { for (let k = debut; k < etapes.length; k += 1) etapes[k].cible = c.id; };
    /* SESSION COMMUNE : un dépôt que l'agent n'a pas eu à toucher. Son code est « sauté » — ni push, ni convergence
       (pas de MR) : la frise ne doit pas l'attendre. */
    if (c.status === 'unchanged') {
      etapes.push({ cle: enCommun ? 'commit' : 'code', etat: 'saute', projet, detail: '' });
      marquer();
      continue;
    }
    const codeFait = !!c.commit_sha || ['committed', 'pushed', 'done'].includes(c.status);
    if (enCommun) {
      // Le commit de ce dépôt, posé à la fin de la passe commune : fait, en échec, ou à venir.
      const commit = c.status === 'error' ? 'echec' : codeFait ? 'fait' : 'a_venir';
      etapes.push({ cle: 'commit', etat: commit, projet, detail: commit === 'echec' ? String(c.last_error || '').split('\n')[0].slice(0, 200) : '' });
    }
    let codage = 'a_venir';
    /* EN ERREUR, MÊME AVEC UN COMMIT D'UNE PASSE PRÉCÉDENTE : c'est la DERNIÈRE passe qui a échoué. Lu « fait »,
       le codage laissait la phase entre « fait » et « à venir », que l'écran dessine commencée — un projet en
       échec qui avait l'air de tourner encore. */
    if (c.status === 'error') codage = 'echec';
    else if (codeFait) codage = 'fait';
    else if (c.status === 'needs_input' || task.status === 'planned') codage = 'a_toi';
    else if (c.status === 'running') codage = 'en_cours';
    else if (job) codage = job.enFile || unTourne ? 'en_file' : 'en_cours';
    else if (task.status === 'needs_input' && !plusieurs) codage = 'a_toi';
    else if (task.status === 'error' && !plusieurs) codage = 'echec';
    if (task.plan_first && !enCommun) {
      const p = etatPlan('task', task.id, c, { codeFait, job, approbationEnCours: !!(job && job.entry && job.entry.action === 'approve-plan') });
      if (crit && crit.etat !== 'fait') { p.plan = 'a_venir'; p.code = 'a_venir'; }   // rien ne se planifie avant les critères
      etapes.push({ cle: 'plan', etat: p.plan, projet, detail: p.plan === 'echec' ? String(c.last_error || task.last_error || '').split('\n')[0].slice(0, 200) : '' });
      if (p.code) codage = p.code;
    }
    if (crit && crit.etat !== 'fait') codage = 'a_venir';   // ni ne se code avant les critères validés
    const erreur = codage === 'echec' ? String(c.last_error || task.last_error || '').split('\n')[0].slice(0, 200) : '';
    if (!enCommun) etapes.push({ cle: 'code', etat: codage, projet, detail: erreur });

    // Le push : poussé (une MR ouverte l'a été) — en cours tant que le job tourne sur du code fait.
    const pousse = c.status === 'pushed' || !!c.mr_iid;
    if (pousser || pousse) {
      // La MR ouverte voyage avec le push : la phase Code la donne en lien.
      etapes.push({ cle: 'push', etat: pousse ? 'fait' : (codeFait && job ? 'en_cours' : 'a_venir'), projet, mr_iid: c.mr_iid || null, mr_url: c.mr_url || null });
    }

    // La convergence de ce projet, lancée pour cette session (après sa création).
    const mr = c.mr_iid ? db.prepare('SELECT id FROM mr WHERE repo_id = ? AND iid = ?').get(c.repo_id, c.mr_iid) : null;
    const run = mr ? db.prepare('SELECT * FROM convergence_run WHERE mr_id = ? AND started_at >= ? ORDER BY id DESC LIMIT 1').get(mr.id, task.created_at || '') : null;
    /* Pas encore de boucle : elle viendra si le job converge, ou si la session doit converger au prochain lancement
       (« …puis converger », cochée à la création ou plus tard, à l'édition). */
    if (run || jobKind === 'converge-session' || (task.converge_after && !aConverge(task))) {
      etapes.push(...etapesConvergence(run, projet, maxDefaut));
    }
    marquer();
  }

  const avantChaine = etapes.length;
  if (task.verify_chain) etapes.push(...etapesChaine(task, chaine));
  else if (task.verifier_id) { const v = etapeVerificateur(task); if (v) etapes.push(v); }
  /* PLUSIEURS PROJETS : la validation porte sur l'ensemble, mais chaque frise de dépôt doit rester entière.
     Une étape de vérificateur va donc dans la frise des dépôts qu'il couvre (`cibles`) ; un vérificateur qui
     n'en couvre aucun (il teste un dépôt de tests, les projets mis en position), le scénario et « validée »
     vont dans toutes. */
  if (plusieurs) {
    const toutes = cibles.map((c) => c.id);
    const couvertes = new Map();
    for (const e of etapes.slice(avantChaine)) {
      if (e.verifier_id && !couvertes.has(e.verifier_id)) {
        const cov = groupes.couvertureVerifier(e.verifier_id);
        couvertes.set(e.verifier_id, cibles.filter((c) => cov.has(c.repo_id)).map((c) => c.id));
      }
      const siennes = e.verifier_id ? couvertes.get(e.verifier_id) : [];
      e.cibles = siennes.length ? siennes : toutes;
    }
  }

  /* Rien d'actif alors que la session attend ou a échoué : une question posée par un suivi après le codage,
     un push refusé. L'attente se pose sur le codage, l'échec sur la dernière étape faite de la session. */
  // (Une session sans projet — importée, ou dont les dépôts ont disparu — n'a pas d'étape où le poser.)
  if (etapes.length && !etapes.some((e) => ACTIVES.has(e.etat)) && !job) {
    if (['needs_input', 'planned', 'criteria'].includes(task.status)) etapes[0].etat = 'a_toi';
    else if (task.status === 'error') {
      const i = etapes[1] && etapes[1].cle === 'push' && etapes[0].etat === 'fait' ? 1 : 0;
      etapes[i].etat = 'echec';
      etapes[i].detail = String(task.last_error || '').split('\n')[0].slice(0, 200);
    }
  }
  poserDepuis(etapes, { job, attente: () => task.updated_at || null });
  const courante = etapes.findIndex((e) => ACTIVES.has(e.etat));
  return { etapes, courante: courante < 0 ? null : courante, continuer: job ? null : continuer(task, etapes, courante, cibles, chaine) };
}

/* « CONTINUER » : ce qui fait repartir le déroulé arrêté sur une étape — rien quand un job tourne. L'écran
   appelle la route existante de l'action : `code` relance le codage des projets sans commit, `push` pousse
   ce qui est commité, `converge` reprend la convergence (le code déjà fait n'est pas refait, la MR ouverte
   est reprise, puis la chaîne part d'elle-même), `chaine` relance la chaîne — ou la démarre si elle n'est
   jamais partie —, `repondre` ouvre la session : une question attend une réponse, rien ne peut la sauter. */
function continuer(task, etapes, courante, cibles, chaine) {
  const e = courante >= 0 ? etapes[courante] : null;
  // Une question pendant une correction de convergence : une fois répondue, la convergence se reprend.
  const repondue = task.status !== 'needs_input' && !cibles.some((c) => c.status === 'needs_input');
  if (e && e.etat === 'a_toi' && e.cle === 'fix' && repondue) return { action: 'converge' };
  if (e && e.cle === 'criteres' && e.etat === 'a_toi') return { action: 'criteres' };
  if (e && e.cle === 'criteres' && e.etat === 'echec') return { action: 'code', targets: cibles.map((c) => c.id) };
  if (e && e.etat === 'a_toi' && e.cle === 'plan') return { action: 'repondre', plan: true };
  if (e && e.etat === 'a_toi' && (e.cle === 'code' || e.cle === 'fix')) return { action: 'repondre' };
  if (e && e.etat === 'echec') {
    if (e.cle === 'code' || e.cle === 'plan' || e.cle === 'commit') {
      // Un SUIVI a échoué : on le rejoue, lui — recoder rejouerait la demande initiale de la session.
      const suivis = cibles.filter((c) => c.status === 'error' && c.followup_failed).map((c) => c.id);
      if (suivis.length) return { action: 'suivi', targets: suivis };
      /* « …PUIS CONVERGER » PAS ENCORE FAIT : recoder seulement (`/run` avec des cibles) s'arrêtait au commit — ni push,
         ni MR, ni boucle. La convergence reprend tout : elle recode ce qui n'a pas de commit, garde le reste, pousse,
         ouvre la MR et boucle. */
      // Un PLAN en échec se refait (`code` → /run replanifie) : converger sauterait l'étape que la case demande.
      if (task.converge_after && !aConverge(task) && e.cle !== 'plan') return { action: 'converge' };
      // Ceux en échec ; sinon ceux qui n'ont rien commité. Jamais tous d'office : ceux qui ont réussi n'ont rien à refaire.
      const enEchec = cibles.filter((c) => c.status === 'error').map((c) => c.id);
      const ids = enEchec.length ? enEchec
        : cibles.filter((c) => !c.commit_sha && !['committed', 'pushed', 'done', 'unchanged'].includes(c.status)).map((c) => c.id);
      return { action: 'code', targets: ids.length ? ids : cibles.map((c) => c.id) };
    }
    if (e.cle === 'push') return { action: 'push' };
    if (['review', 'fix', 'converge-fin'].includes(e.cle)) return { action: 'converge' };
  }
  if (e && (e.etat === 'echec' || e.etat === 'a_toi') && (e.cle === 'diag' || e.cle === 'verif' || e.cle.startsWith('scen-'))) {
    if (!task.verify_chain) return null;
    /* La branche casse un vérificateur et rien n'a bougé depuis : rejouer redonnerait le même rouge. On propose de
       CORRIGER (la session reprend l'échec), et rejouer reste possible, annoncé « sans changement ». */
    const i = chaine && chaine.rejeu_sans_changement ? (chaine.steps || []).findIndex((s) => s.corrigeable) : -1;
    // La branche en retard sur sa base : la frise propose aussi de la mettre à jour, devant.
    const maj = chaine && chaine.retard ? { maj: { base: chaine.retard.base, commits: chaine.retard.commits } } : {};
    return i >= 0 ? { action: 'chaine-corriger', etape: i, ...maj } : { action: 'chaine', ...maj };
  }
  // Rien d'arrêté, mais la chaîne n'est jamais partie alors que le code est poussé : elle se démarre.
  const pousse = etapes.some((x) => x.cle === 'push' && x.etat === 'fait');
  const convergenceFinie = !etapes.some((x) => (x.cle === 'review' || x.cle === 'fix') && x.etat !== 'fait' && !x.si);
  if (courante < 0 && task.verify_chain && !chaine && pousse && convergenceFinie) return { action: 'chaine' };
  return null;
}

/* LA FRISE D'UNE SESSION HORS DÉPÔT : par dossier, le codage, puis — avec une branche — le commit, le push, la
   merge request et la boucle de convergence. Plusieurs dossiers : chaque étape dit le sien. */
function friseLocale(lt, { job = null } = {}) {
  const dirs = db.prepare('SELECT * FROM local_task_dir WHERE task_id = ? ORDER BY id').all(lt.id);
  const plusieurs = dirs.length > 1;
  const converger = !!lt.converge_after || !!(job && job.entry && job.entry.opts && job.entry.opts.converger);
  const maxDefaut = Number(getConfig().converge_max_passes) || 3;
  const etapes = [];
  const enCommun = !!lt.commune && plusieurs;
  if (enCommun) etapes.push(...etapesCommunes(lt, dirs, { job, unTourne: dirs.some((d) => d.status === 'running'), scope: 'local' }));
  for (const d of dirs) {
    const projet = plusieurs ? (d.dir_label || '?') : null;
    const debut = etapes.length;
    etapesDossier(d, projet);
    // Chaque étape de ce dossier porte sa cible : la carte la range sous la ligne du dossier.
    for (let k = debut; k < etapes.length; k += 1) etapes[k].cible = d.id;
  }
  function etapesDossier(d, projet) {
    let code = 'a_venir';
    // Session commune : un dossier que l'agent n'a pas eu à toucher — sauté, rien ne l'attend.
    if (d.status === 'unchanged') { etapes.push({ cle: enCommun ? 'commit' : 'code', etat: 'saute', projet, dir_id: d.id, detail: '' }); return; }
    if (d.status === 'done') code = 'fait';
    else if (d.status === 'running') code = 'en_cours';
    else if (d.status === 'needs_input') code = 'a_toi';
    else if (d.status === 'error') code = 'echec';
    else if (job) code = 'en_file';
    if (enCommun) {
      // Session commune : le codage est la phase commune ; ici, le seul échec propre au dossier se lit sur son commit.
      if (!lt.branch && d.status === 'error') etapes.push({ cle: 'commit', etat: 'echec', projet, dir_id: d.id, detail: String(d.last_error || '').split('\n')[0].slice(0, 200) });
    } else if (lt.plan_first) {
      const opts = (job && job.entry && job.entry.opts) || {};
      const p = etatPlan('local', lt.id, d, { codeFait: code === 'fait', job: opts.converger ? null : job, approbationEnCours: !!opts.approuver });
      etapes.push({ cle: 'plan', etat: p.plan, projet, dir_id: d.id, detail: p.plan === 'echec' ? String(d.last_error || '').split('\n')[0].slice(0, 200) : '' });
      if (p.code) code = p.code;
    }
    if (!enCommun) etapes.push({ cle: 'code', etat: code, projet, dir_id: d.id, detail: code === 'echec' ? String(d.last_error || '').split('\n')[0].slice(0, 200) : '' });
    if (!lt.branch) return;
    const gs = d.git_status || '';
    const note = String(d.git_note || '');
    const enRoute = code === 'fait' && !!job;
    etapes.push({ cle: 'commit', etat: ['committed', 'pushed'].includes(gs) ? 'fait' : gs === 'unchanged' ? 'saute' : enRoute ? 'en_cours' : 'a_venir', projet, dir_id: d.id });
    /* Rien de modifié : ni push, ni MR, ni convergence — sauf si une passe d'avant a déjà poussé et ouvert la
       MR (relance après une édition, suivi sans effet) : la branche est sur la forge, son histoire reste. */
    const dejaPoussee = gs === 'unchanged' && !!d.mr_iid;
    if (gs === 'unchanged' && !dejaPoussee) return;
    // Une MR déjà ouverte (« Converger » depuis la carte, sans les cases) garde ses étapes.
    if (lt.auto_push || lt.create_mr || converger || gs === 'pushed' || dejaPoussee) {
      etapes.push({ cle: 'push', etat: gs === 'pushed' || dejaPoussee ? 'fait' : (gs === 'committed' && enRoute ? 'en_cours' : 'a_venir'), projet, dir_id: d.id });
    }
    if (!(lt.create_mr || converger || d.mr_iid)) return;
    let mr = 'a_venir';
    if (d.mr_iid) mr = 'fait';
    else if (note === 'no-origin' || note === 'no-repo') mr = 'saute';
    else if (note.startsWith('mr-error')) mr = 'echec';
    else if (gs === 'pushed' && job) mr = 'en_cours';
    etapes.push({ cle: 'mr', etat: mr, projet, dir_id: d.id, mr_iid: d.mr_iid || null, mr_url: d.mr_url || null, detail: mr === 'saute' ? note : mr === 'echec' ? note.replace(/^mr-error:\s*/, '') : '' });
    if (mr === 'saute') return;
    const mrRow = d.mr_iid && d.repo_id ? db.prepare('SELECT id FROM mr WHERE repo_id = ? AND iid = ?').get(d.repo_id, d.mr_iid) : null;
    const run = mrRow ? db.prepare('SELECT * FROM convergence_run WHERE mr_id = ? AND started_at >= ? ORDER BY id DESC LIMIT 1').get(mrRow.id, lt.created_at || '') : null;
    if (run || converger) etapes.push(...etapesConvergence(run, projet, maxDefaut));
  }
  /* LA CHAÎNE DE VALIDATION : elle tourne sur la session de validation (`chaine-locale.js`), mais ses étapes sont
     celles de CETTE session — la frise les montre après les dossiers, « à venir » tant que rien n'est poussé.
     Plusieurs dossiers : une étape de vérificateur va dans la frise des dossiers dont il couvre le dépôt (connu
     une fois la MR ouverte), sinon dans toutes. La chaîne se relance depuis sa session de validation. */
  const avantChaine = etapes.length;
  if (lt.verify_chain && lt.branch) {
    const val = db.prepare('SELECT * FROM task WHERE local_task_id = ? ORDER BY id DESC LIMIT 1').get(lt.id);
    etapes.push(...etapesChaine(val || lt, val ? chaineVerif.resume(val.id) : null));
  }
  if (plusieurs) {
    const toutes = dirs.map((d) => d.id);
    for (const e of etapes.slice(avantChaine)) {
      const cov = e.verifier_id ? groupes.couvertureVerifier(e.verifier_id) : null;
      const siens = cov ? dirs.filter((d) => d.repo_id && cov.has(d.repo_id)).map((d) => d.id) : [];
      e.cibles = siens.length ? siens : toutes;
    }
  }
  if (!etapes.some((e) => ACTIVES.has(e.etat)) && !job && lt.status === 'error' && etapes.length) {
    etapes[0].etat = 'echec';
    etapes[0].detail = String(lt.last_error || '').split('\n')[0].slice(0, 200);
  }
  const parDossier = new Map(dirs.map((d) => [d.id, d]));
  poserDepuis(etapes, { job, attente: (e) => ((parDossier.get(e.dir_id) || {}).updated_at || lt.updated_at || null) });
  const courante = etapes.findIndex((e) => ACTIVES.has(e.etat));
  return { etapes, courante: courante < 0 ? null : courante, continuer: job ? null : continuerLocal(lt, etapes, courante) };
}

/* « Continuer » hors dépôt : un dossier en échec se recode (lui seul) ; un commit, un push, une MR ou une
   convergence arrêtés reprennent par « Converger » quand la session devait converger — c'est lui qui pousse
   ce qui ne l'est pas, ouvre la MR et boucle ; une question ouvre la session. */
function continuerLocal(lt, etapes, courante) {
  const e = courante >= 0 ? etapes[courante] : null;
  if (!e) return null;
  if (e.etat === 'a_toi' && e.cle === 'plan') return { action: 'repondre', plan: true };
  if (e.etat === 'a_toi' && e.cle === 'code') return { action: 'repondre' };
  // Session commune : la passe est une — un codage ou un commit en échec relance la passe commune.
  if (e.etat === 'echec' && lt.commune && (e.cle === 'code' || e.cle === 'plan' || (e.cle === 'commit' && !lt.branch))) {
    const suivis = db.prepare("SELECT id FROM local_task_dir WHERE task_id = ? AND status = 'error' AND followup_failed IS NOT NULL ORDER BY id").all(lt.id).map((x) => x.id);
    return suivis.length ? { action: 'suivi', targets: suivis } : { action: 'code', targets: [] };
  }
  if (e.etat === 'echec' && (e.cle === 'code' || e.cle === 'plan')) {
    const ids = [...new Set(etapes.filter((x) => (x.cle === 'code' || x.cle === 'plan') && x.etat === 'echec').map((x) => x.dir_id))].filter(Boolean);
    // Un suivi a échoué dans un dossier : on le rejoue, lui, pas la demande initiale.
    const suivis = db.prepare("SELECT id FROM local_task_dir WHERE task_id = ? AND status = 'error' AND followup_failed IS NOT NULL ORDER BY id").all(lt.id).map((x) => x.id);
    if (suivis.length) return { action: 'suivi', targets: suivis };
    return { action: 'code', targets: ids };
  }
  if ((e.etat === 'echec' || e.etat === 'a_toi') && ['commit', 'push', 'mr', 'review', 'fix', 'converge-fin'].includes(e.cle) && lt.branch && lt.converge_after) {
    return { action: 'converge' };
  }
  return null;
}

module.exports = { frise, friseLocale, etapesConvergence, aConverge };
