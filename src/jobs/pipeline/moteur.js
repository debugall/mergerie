'use strict';
/* LE MOTEUR D'UN LANCEMENT DE PIPELINE. Une seule fonction fait bouger un lancement : `avancer(runId)`.
   Sérialisée par lancement, idempotente, rejouable à volonté :
     1. LIRE l'état de chaque passage actif sur l'objet qu'il a lancé ; fini → figer son issue et ses sorties ;
     2. SUIVRE les flèches de chaque passage tout juste figé (boucles comptées, pauses, issue sans flèche) ;
     3. ACTIVER les nœuds visés — une jonction attend toutes les branches actives en amont d'elle ;
     4. DÉMARRER : écrire le passage, PUIS appeler l'adaptateur, PUIS écrire la référence ;
     5. RECOMMENCER tant qu'une étape a produit quelque chose.
   Tant qu'un passage est actif, rien « en cours » n'est écrit : un redémarrage ne laisse aucun état fantôme.
   Appelée à la création du lancement, à la fin de chaque job (`jobFini`), par le `tick` d'une minute, au
   démarrage du serveur, et après chaque action de l'utilisateur. */
const db = require('../../db');
const notify = require('../../core/notify');
const { t } = require('../../core/i18n');
const catalogue = require('./catalogue');
const modele = require('./modele');
const valeurs = require('./valeurs');
const stock = require('./stock');
const politique = require('../../core/politique');
const suspendus = require('./suspendus');

const MAX_PASSAGES = 100;
// Le plafond global de passages par lancement, quel que soit le dessin (réglable pour les tests).
const reglages = { maxPassages: MAX_PASSAGES };
/* Ce que d'autres modules du dossier apportent au moteur, branché par `index.js` : les sous-lancements d'un
   « Pour chaque » ont besoin du moteur, qui ne peut donc pas les importer. */
const branches = { sousLancements: null };
function brancher(quoi) { Object.assign(branches, quoi); }
const MAX_TOURS_AVANCER = 300;

/* ---------- Le contexte des variables ---------- */

const projetDe = (id) => { const r = db.prepare('SELECT project FROM repo WHERE id = ?').get(Number(id)); return r ? r.project : `#${id}`; };

/* { <cle>: { ...sorties, tour, statut, lien, duree }, depart: idem, pipeline, lancement } et les types des sorties. */
function contexte(run) {
  const defn = run.definition;
  const ctx = { pipeline: { nom: run.pipeline_name }, lancement: { id: run.id, date: valeurs.dateLocale(new Date(run.started_at)) } };
  const types = {};
  const finis = stock.derniersFinis(run.id);
  let depart = null;
  for (const n of defn.noeuds || []) {
    const d = catalogue.declaration(n.type);
    if (d && d.famille === 'declencheur') depart = n.cle;
    const p = finis.get(n.cle);
    if (!p) continue;
    const duree = p.ended_at ? Math.max(0, Math.round((Date.parse(p.ended_at) - Date.parse(p.started_at)) / 1000)) : 0;
    ctx[n.cle] = { ...(p.sorties || {}), tour: p.tour, statut: p.statut || 'fait', duree };
    types[n.cle] = Object.fromEntries(catalogue.sortiesDe(n, defn).map((s) => [s.cle, s.type]));
  }
  if (depart && !ctx.depart && ctx[depart]) { ctx.depart = ctx[depart]; types.depart = types[depart]; }
  return { ctx, types, depart };
}

/* ---------- Sérialisation par lancement ---------- */

const files = new Map();      // runId → promesse du dernier `avancer`
const planifies = new Set();  // runId dont un `avancer` est déjà planifié (setImmediate)
function avancer(runId) {
  const id = Number(runId);
  /* MODE RESTREINT : le moteur ne fait rien. Il avance aussi à la fin de chaque job (`jobFini`, posé au
     chargement, hors des tâches de fond) : sans cette garde, un lancement en cours à la bascule
     démarrerait ses nœuds suivants, agents compris. Le retour à la normale le réévalue (`demarrage`). */
  if (politique.restreint() || politique.pipelinesCoupes()) return Promise.resolve();
  const avant = files.get(id) || Promise.resolve();
  const suite = avant.catch(() => {}).then(() => avancerUneFois(id)).catch((e) => {
    try { stock.journal(id, null, null, t('pl.log.erreur-moteur', { message: (e && e.message) || String(e) })); } catch { /* rien */ }
  });
  files.set(id, suite);
  suite.finally(() => { if (files.get(id) === suite) files.delete(id); });
  return suite;
}
function planifier(runId) {
  const id = Number(runId);
  if (planifies.has(id)) return;
  planifies.add(id);
  setImmediate(() => { planifies.delete(id); avancer(id); });
}
/* Attendre que plus rien ne soit en train d'avancer (tests, arrêt du serveur). */
async function repos() {
  for (let i = 0; i < 50; i += 1) {
    if (!files.size && !planifies.size) return;
    await Promise.all([...files.values()]);
    await new Promise((r) => setImmediate(r));
  }
}

/* ---------- Figer, suivre ---------- */

function passagePour(p) {
  return { id: p.id, run_id: p.run_id, cle: p.cle, tour: p.tour, ref_kind: p.ref_kind, ref_id: p.ref_id, state: p.state, entrees: p.entrees, params: p.params, started_at: p.started_at };
}
/* PARTI TOUT SEUL ? Un sous-lancement « pour chaque » hérite de la réponse de son lancement RACINE : c'est lui que
   l'utilisateur a lancé à la main, ou un déclencheur. Un parent introuvable compte comme automatique (fermé par défaut). */
function lancementAutomatique(run) {
  let r = run;
  for (let i = 0; r && r.triggered_by === 'pour_chaque' && i < 50; i += 1) {
    r = r.parent_run_id ? db.prepare('SELECT triggered_by, parent_run_id FROM pipeline_run WHERE id = ?').get(r.parent_run_id) : null;
  }
  return !r || r.triggered_by !== 'manual';
}
function ctxAdaptateur(run, noeud, p) {
  const defn = run.definition;
  return {
    runId: run.id, passageId: p.id, cle: noeud.cle, tour: p.tour, run, noeud, definition: defn,
    automatique: lancementAutomatique(run),
    /* D'où vient la flèche qui a activé ce passage : le nœud de départ, son type et son issue. */
    via: (p.via || []).map((v) => { const x = v.passage ? stock.passage(v.passage) : null; const n = x ? (defn.noeuds || []).find((y) => y.cle === x.cle) : null; return x ? { cle: x.cle, type: n ? n.type : null, issue: x.issue } : null; }).filter(Boolean),
    maintenant: () => stock.horloge.maintenant(),
    journal: (texte) => stock.journal(run.id, noeud.cle, p.tour, texte),
    /* Le dernier passage terminé d'un autre nœud : ses sorties, son état interne, sa référence. */
    dernier: (cle) => { const x = stock.derniersFinis(run.id).get(cle); return x ? { sorties: x.sorties || {}, state: x.state, ref_kind: x.ref_kind, ref_id: x.ref_id, tour: x.tour, issue: x.issue } : null; },
    /* L'état interne de ce nœud au tour précédent : il retrouve ses dépôts, ses branches, ses MR. */
    etatPrecedent: () => {
      const avant = stock.passages(run.id).filter((x) => x.cle === noeud.cle && x.id !== p.id && x.state).pop();
      return avant ? avant.state : null;
    },
    graphe: () => modele.graphe(defn),
    // Ce que les adaptateurs demandent au moteur sans l'importer (le catalogue les charge, pas l'inverse).
    variables: () => contexte(run),
    sessionDe: () => modele.sessionDe(noeud, modele.graphe(defn)),
    verificationDe: (opts) => modele.verificationDe(noeud, modele.graphe(defn), opts),
    sousLancements: branches.sousLancements,
    marquerJob: (jobId) => stock.marquerJob(jobId, run.id),
    marquerObjet: (table, id) => stock.marquerObjet(table, id, run.id),
  };
}

function figer(run, noeud, p, issue, sorties, { statut = null, lien = null, raison = null } = {}) {
  const d = catalogue.declaration(noeud.type);
  if (!d.issues.some((i) => i.cle === issue)) {
    stock.ecrirePassage(p.id, { erreur: t('pl.atoi.issue-inconnue', { issue: String(issue) }) });
    return false;
  }
  const out = { ...(sorties || {}) };
  // Le périmètre traverse : un nœud qui n'en rend pas laisse passer celui qu'il a reçu.
  if (out.perimetre === undefined && p.entrees && p.entrees.perimetre !== undefined) out.perimetre = p.entrees.perimetre;
  if (lien) out.lien = lien;
  if (raison) out.raison = raison;
  stock.ecrirePassage(p.id, { issue, statut: statut || (issue === 'echec' ? 'echec' : 'fait'), sorties: out, ended_at: stock.iso(), erreur: null });
  stock.journal(run.id, noeud.cle, p.tour, t('pl.log.issue', { noeud: noeud.nom || noeud.cle, issue: t(`pl.issue.${issue}`), raison: raison ? ` — ${raison}` : '' }));
  return true;
}

/* Emprunter une flèche : compter si c'est une boucle, puis poser l'arrivée sur le nœud visé. */
function emprunter(run, f, p) {
  const { compteurs, attente } = run;
  if (f.max != null) {
    const n = compteurs.emprunts[f.id] || 0;
    const plafond = f.max + (compteurs.accordes[f.id] || 0);
    if (n >= plafond) {
      stock.journal(run.id, p.cle, p.tour, t('pl.log.boucle-epuisee', { n: plafond }));
      if (f.epuisee) attente.arrivees.push({ vers: f.epuisee, fleche: f.id, passage: p.id, epuisee: true });
      else attente.atoi.push({ genre: 'epuisee', fleche: f.id, passage: p.id, noeud: p.cle, n: plafond });
      return;
    }
    compteurs.emprunts[f.id] = n + 1;
    stock.journal(run.id, p.cle, p.tour, t('pl.log.boucle', { n: n + 1, max: plafond }));
  }
  compteurs.parcours[f.id] = (compteurs.parcours[f.id] || 0) + 1;
  attente.arrivees.push({ vers: f.vers, fleche: f.id, passage: p.id });
  const nom = (cle) => { const n = (run.definition.noeuds || []).find((x) => x.cle === cle); return (n && n.nom) || cle; };
  stock.journal(run.id, p.cle, p.tour, t('pl.log.fleche', { de: nom(f.de), issue: t(`pl.issue.${f.issue}`), vers: nom(f.vers) }));
}

function suivre(run, g, p) {
  const noeud = g.parCle.get(p.cle);
  const d = noeud && catalogue.declaration(noeud.type);
  const { attente } = run;
  if (!noeud || !d || String(p.issue).startsWith('_')) { stock.ecrirePassage(p.id, { suivi: 1 }); return; }
  const fleches = g.valides.filter((f) => f.de === p.cle && f.issue === p.issue && !f.inactive);
  if (!fleches.length) {
    const issue = d.issues.find((i) => i.cle === p.issue);
    if (issue && issue.sansFleche === 'a_toi') {
      attente.atoi.push({ genre: 'issue', passage: p.id, noeud: p.cle, issue: p.issue });
    }
  }
  for (const f of fleches) {
    if (f.pause && f.pause.minutes) {
      const du = new Date(stock.horloge.maintenant().getTime() + Number(f.pause.minutes) * 60000).toISOString();
      attente.pauses.push({ fleche: f.id, passage: p.id, du });
      stock.journal(run.id, p.cle, p.tour, t('pl.log.pause', { n: f.pause.minutes }));
    } else if (f.pause && f.pause.confirmer) {
      attente.pauses.push({ fleche: f.id, passage: p.id, confirmer: true });
      stock.journal(run.id, p.cle, p.tour, t('pl.log.pause-confirmer'));
    } else emprunter(run, f, p);
  }
  stock.ecrirePassage(p.id, { suivi: 1 });
  stock.ecrireRun(run.id, { attente, compteurs: run.compteurs });
}

/* ---------- Activer ---------- */

/* Un nœud part quand au moins une flèche est arrivée et que plus rien d'actif n'existe en amont de lui
   (amont calculé sans les flèches de boucle) : ni passage actif, ni arrivée en attente, ni flèche en pause,
   ni branche arrêtée sur « à toi ». Une branche qu'une Condition n'a pas prise n'a rien d'actif. */
function peutPartir(run, g, cle, actifs) {
  const arrivees = run.attente.arrivees.filter((a) => a.vers === cle);
  if (!arrivees.length) return false;
  if (actifs.some((p) => p.cle === cle)) return false;
  if (arrivees.some((a) => a.force)) return true;
  const amont = g.amont(cle);
  const dans = (c) => c === cle || amont.has(c);
  if (actifs.some((p) => amont.has(p.cle))) return false;
  if (run.attente.arrivees.some((a) => amont.has(a.vers))) return false;
  const cibleDe = (fid) => { const f = g.fleches.find((x) => x.id === fid); return f ? f.vers : null; };
  if (run.attente.pauses.some((x) => dans(cibleDe(x.fleche)))) return false;
  if (run.attente.atoi.some((x) => x.noeud && amont.has(x.noeud))) return false;
  return true;
}

/* Résoudre ce qu'un nœud reçoit : ses entrées typées et ses champs à variables. */
function resoudre(run, g, noeud, arrivees) {
  const d = catalogue.declaration(noeud.type);
  const { ctx, types } = contexte(run);
  const finis = stock.derniersFinis(run.id);
  // Le périmètre par défaut : celui des nœuds d'où viennent les flèches, réunis par dépôt.
  const sources = [];
  for (const a of arrivees) {
    const p = a.passage ? stock.passage(a.passage) : null;
    const frais = p ? (finis.get(p.cle) || p) : null;
    if (frais && frais.sorties && Array.isArray(frais.sorties.perimetre)) sources.push(frais.sorties.perimetre);
  }
  const { perimetre: parDefaut, conflits } = valeurs.reunir(sources);
  if (conflits.length) {
    const e = new Error(t('pl.atoi.perimetres', { depots: conflits.map(projetDe).join(', ') }));
    e.code = 'PERIMETRES';
    throw e;
  }
  const params = { ...(noeud.params || {}) };
  for (const c of d.champs) if (params[c.cle] === undefined && c.defaut !== undefined) params[c.cle] = c.defaut;
  const manquantes = [];
  // Seul le formulaire d'un lancement MANUEL est de la main de l'utilisateur : ce qu'un déclencheur automatique
  // (ou la relance d'un tel lancement) pose au départ vient d'ailleurs, et se balise dans un prompt.
  const saisies = new Set(run.triggered_by === 'manual' ? Object.keys(run.entrees || {}) : []);
  const remplir = (v, mode) => {
    const r = valeurs.remplir(v, ctx, { mode, types, projetDe, saisies });
    manquantes.push(...r.manquantes);
    return r.texte;
  };
  for (const c of d.champs) {
    const v = params[c.cle];
    if (typeof v === 'string' && ['texte', 'texte_long', 'prompt', 'branche', 'choix_dynamique'].includes(c.type)) {
      params[c.cle] = remplir(v, c.type === 'prompt' ? 'prompt' : (c.type === 'branche' ? 'branche' : 'texte'));
    } else if (c.type === 'valeurs' && v && typeof v === 'object' && !Array.isArray(v)) {
      params[c.cle] = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'string' ? remplir(x, 'texte') : x]));
    } else if (c.type === 'depots' && Array.isArray(v)) {
      params[c.cle] = v.map((x) => ({ ...x, base: x.base ? remplir(x.base, 'branche') : x.base, head: x.head ? remplir(x.head, 'branche') : x.head }));
    }
  }
  const entrees = {};
  const liens = noeud.entrees || {};
  for (const e of d.entrees) {
    const lien = liens[e.cle];
    if (lien && lien.de != null) {
      const cle = lien.de === 'depart' && !g.parCle.has('depart') ? (contexte(run).depart || lien.de) : lien.de;
      const p = finis.get(cle);
      const v = p && p.sorties ? p.sorties[lien.sortie] : undefined;
      if (v === undefined || v === null) {
        if (e.obligatoire) manquantes.push(`${lien.de}.${lien.sortie}`);
      } else entrees[e.cle] = v;
    } else if (e.type === 'perimetre' && e.defaut === 'amont') entrees[e.cle] = parDefaut;
  }
  if (manquantes.length) {
    const e = new Error(t('pl.atoi.variable-sans-valeur', { variables: [...new Set(manquantes)].join(', ') }));
    e.code = 'VARIABLE';
    throw e;
  }
  if (d.entrees.some((e) => e.type === 'perimetre') && entrees.perimetre === undefined) entrees.perimetre = parDefaut;
  if (!d.entrees.some((e) => e.type === 'perimetre')) entrees.perimetre = parDefaut;   // il traverse quand même
  return { entrees, params };
}

/* Reprendre un passage vert d'un ancien lancement (relance) : mêmes entrées, même nœud → repris tel quel. */
function reprise(run, noeud, entreesJson) {
  if (!run.source_run_id) return null;
  const source = stock.lireRun(run.source_run_id);
  if (!source) return null;
  const ancien = (source.definition.noeuds || []).find((n) => n.cle === noeud.cle);
  if (!ancien || JSON.stringify({ t: ancien.type, p: ancien.params || {}, e: ancien.entrees || {} }) !== JSON.stringify({ t: noeud.type, p: noeud.params || {}, e: noeud.entrees || {} })) return null;
  const p = stock.derniersFinis(source.id).get(noeud.cle);
  // « Vert » : terminé sur la première issue de son type (le chemin principal) — une branche cassée, un « non »,
  // un refus ne se reprennent pas, ils se rejouent.
  if (!p || p.statut !== 'fait' || p.issue !== catalogue.premiereIssue(noeud.type)) return null;
  if (JSON.stringify({ entrees: p.entrees, params: p.params }) !== entreesJson) return null;
  return p;
}

async function demarrerNoeud(run, g, noeud, arrivees) {
  const d = catalogue.declaration(noeud.type);
  const via = arrivees.map((a) => ({ fleche: a.fleche, passage: a.passage }));
  const tour = stock.dernierTour(run.id, noeud.cle) + 1;
  /* Le nœud repart : ses arrivées sont consommées, et ce qui attendait quelqu'un à cause de son passage
     précédent (un échec sans flèche, une boucle épuisée) n'a plus lieu d'être — il est rejoué. */
  const retirer = () => {
    run.attente.arrivees = run.attente.arrivees.filter((a) => a.vers !== noeud.cle);
    run.attente.atoi = run.attente.atoi.filter((x) => x.noeud !== noeud.cle || x.genre === 'plafond');
    stock.ecrireRun(run.id, { attente: run.attente });
  };
  if (stock.nombrePassages(run.id) >= reglages.maxPassages) {
    retirer();
    if (!run.attente.atoi.some((x) => x.genre === 'plafond')) run.attente.atoi.push({ genre: 'plafond', noeud: noeud.cle, n: reglages.maxPassages });
    stock.ecrireRun(run.id, { attente: run.attente });
    stock.journal(run.id, noeud.cle, tour, t('pl.log.plafond', { n: reglages.maxPassages }));
    return;
  }
  let resolu;
  try { resolu = resoudre(run, g, noeud, arrivees); } catch (e) {
    const id = stock.creerPassage({ runId: run.id, cle: noeud.cle, tour, entrees: {}, params: noeud.params || {}, via });
    stock.ecrirePassage(id, { erreur: e.message });
    stock.journal(run.id, noeud.cle, tour, t('pl.log.demarrage-refuse', { message: e.message }));
    retirer();
    return;
  }
  const { entrees, params } = resolu;
  // Un nœud désactivé est SAUTÉ : sa première issue est suivie, seul le périmètre traverse.
  if (noeud.inactif) {
    const id = stock.creerPassage({ runId: run.id, cle: noeud.cle, tour, entrees, params, via });
    stock.ecrirePassage(id, { issue: catalogue.premiereIssue(noeud.type), statut: 'saute', sorties: { perimetre: entrees.perimetre }, ended_at: stock.iso() });
    stock.journal(run.id, noeud.cle, tour, t('pl.log.saute', { noeud: noeud.nom || noeud.cle }));
    retirer();
    return;
  }
  const ancien = reprise(run, noeud, JSON.stringify({ entrees, params }));
  if (ancien) {
    const id = stock.creerPassage({ runId: run.id, cle: noeud.cle, tour, entrees, params, via, state: ancien.state, reprisDe: ancien.id });
    stock.ecrirePassage(id, { ref_kind: ancien.ref_kind, ref_id: ancien.ref_id, issue: ancien.issue, statut: ancien.statut, sorties: ancien.sorties, ended_at: stock.iso() });
    stock.journal(run.id, noeud.cle, tour, t('pl.log.repris', { noeud: noeud.nom || noeud.cle, id: run.source_run_id }));
    retirer();
    return;
  }
  // Écrire le passage, PUIS démarrer, PUIS écrire la référence.
  const id = stock.creerPassage({ runId: run.id, cle: noeud.cle, tour, entrees, params, via });
  retirer();
  const p = stock.passage(id);
  stock.journal(run.id, noeud.cle, tour, t('pl.log.demarre', { noeud: noeud.nom || noeud.cle, tour }));
  // Les entrées résolues : le périmètre reçu, dit en clair — c'est ce qui répond à « sur quoi a-t-il travaillé ».
  if (Array.isArray(entrees.perimetre) && entrees.perimetre.length) {
    stock.journal(run.id, noeud.cle, tour, t('pl.log.entrees', { perimetre: entrees.perimetre.map((x) => `${projetDe(x.repo_id)} : ${x.base || '?'} → ${x.head || '?'}`).join(' ; ') }));
  }
  let r;
  try { r = await d.demarrer(ctxAdaptateur(run, noeud, p), entrees, params); } catch (e) {
    stock.ecrirePassage(id, { erreur: (e && e.message) || String(e) });
    stock.journal(run.id, noeud.cle, tour, t('pl.log.demarrage-refuse', { message: (e && e.message) || String(e) }));
    return;
  }
  appliquer(run, noeud, stock.passage(id), r);
}

/* Ce qu'un adaptateur rend en démarrant ou en poursuivant : une référence (le nœud tourne), ou une issue
   (le nœud est instantané), avec son état interne et les jobs qu'il a ouverts. */
function appliquer(run, noeud, p, r) {
  if (!r || typeof r !== 'object') { stock.ecrirePassage(p.id, { erreur: t('pl.atoi.adaptateur-muet') }); return; }
  for (const j of r.jobs || []) stock.marquerJob(j, run.id);
  const patch = {};
  if ('state' in r) patch.state = r.state;
  if (r.issue) {
    if (Object.keys(patch).length) stock.ecrirePassage(p.id, patch);
    if (r.ref_kind) stock.ecrirePassage(p.id, { ref_kind: r.ref_kind, ref_id: r.ref_id == null ? null : Number(r.ref_id) });
    figer(run, noeud, stock.passage(p.id), r.issue, r.sorties, { lien: r.lien, raison: r.raison });
    return;
  }
  if (r.ref_kind) { patch.ref_kind = r.ref_kind; patch.ref_id = r.ref_id == null ? null : Number(r.ref_id); }
  else if (!p.ref_kind) { patch.erreur = t('pl.atoi.adaptateur-muet'); }
  stock.ecrirePassage(p.id, patch);
  if (r.ref_kind && r.journal !== false) stock.journal(run.id, noeud.cle, p.tour, t('pl.log.objet', { quoi: r.ref_kind, id: r.ref_id == null ? '' : r.ref_id }));
}

/* ---------- avancer ---------- */

function lireEtat(run, noeud, p) {
  const d = catalogue.declaration(noeud.type);
  try { return d.etat(passagePour(p), p.params, ctxAdaptateur(run, noeud, p)) || { etat: 'en_cours' }; }
  catch (e) { return { etat: 'a_toi', raison: (e && e.message) || String(e), code: 'lecture' }; }
}

async function avancerUneFois(runId) {
  require('../../core/politique').aJour();   // revue n°2 (P0.5) : chaque pas d'un run, sous la politique en vigueur
  let run = stock.lireRun(runId);
  if (!run || run.stopped_at) return;
  /* Un lancement dont la définition FIGÉE utilise un nœud de plugin, sous une politique qui coupe les plugins : on
     n'y touche pas — sinon ses passages finiraient en `type-absent`, et le retrait de la politique ne le rendrait pas. */
  if (suspendus.suspendu(run.definition)) return;
  const g = modele.graphe(run.definition);
  let bouge = true;
  let garde = 0;
  while (bouge && garde < MAX_TOURS_AVANCER) {
    garde += 1;
    bouge = false;
    run = stock.lireRun(runId);
    if (!run || run.stopped_at) return;
    // 1. Lire.
    for (const p of stock.actifs(runId)) {
      if (p.erreur) continue;
      const noeud = g.parCle.get(p.cle);
      const d = noeud && catalogue.declaration(noeud.type);
      // Un type disparu du catalogue : le plugin qui le déclarait est désactivé (ou désinstallé).
      if (!noeud || !d) { stock.ecrirePassage(p.id, { erreur: noeud ? t('pl.atoi.type-absent', { type: String(noeud.type) }) : t('pl.atoi.noeud-disparu') }); continue; }
      if (!p.ref_kind) {
        // Écrit sans référence : le démarrage a été interrompu. On ne relance pas (une seconde session ?).
        stock.ecrirePassage(p.id, { erreur: t('pl.atoi.interrompu') });
        stock.journal(runId, p.cle, p.tour, t('pl.atoi.interrompu'));
        continue;
      }
      const e = lireEtat(run, noeud, p);
      // Le délai maximal du nœud : son job est arrêté (le sien, jamais le Stop global), il sort par `échec`.
      const delai = Number(noeud.delai_min) || 0;
      if (delai > 0 && e.etat !== 'fini' && stock.horloge.maintenant().getTime() - Date.parse(p.started_at) > delai * 60000) {
        try { if (d.arreter) await d.arreter(passagePour(p), p.params, ctxAdaptateur(run, noeud, p)); } catch { /* rien à arrêter : accepté */ }
        if (d.issues.some((i) => i.cle === 'echec')) figer(run, noeud, p, 'echec', {}, { raison: t('pl.atoi.delai') });
        else stock.ecrirePassage(p.id, { erreur: t('pl.atoi.delai') });
        bouge = true;
        continue;
      }
      if (e.etat === 'fini') {
        if ('state' in e) stock.ecrirePassage(p.id, { state: e.state });
        figer(run, noeud, stock.passage(p.id), e.issue, e.sorties, { lien: e.lien, raison: e.raison });
        bouge = true;
      } else if (e.etat === 'suite' && d.poursuivre) {
        try {
          const r = await d.poursuivre(ctxAdaptateur(run, noeud, p), passagePour(p), p.params);
          appliquer(run, noeud, stock.passage(p.id), r || { ref_kind: p.ref_kind, ref_id: p.ref_id, journal: false });
        } catch (err) {
          stock.ecrirePassage(p.id, { erreur: (err && err.message) || String(err) });
        }
        bouge = true;
      }
    }
    // 2. Suivre les flèches des passages tout juste figés.
    run = stock.lireRun(runId);
    for (const p of stock.passages(runId)) {
      if (p.issue == null || p.suivi) continue;
      suivre(run, g, p);
      bouge = true;
    }
    // Les pauses arrivées à échéance.
    run = stock.lireRun(runId);
    const maintenant = stock.horloge.maintenant().getTime();
    const dues = run.attente.pauses.filter((x) => x.du && Date.parse(x.du) <= maintenant);
    if (dues.length) {
      run.attente.pauses = run.attente.pauses.filter((x) => !dues.includes(x));
      for (const x of dues) {
        const f = g.fleches.find((y) => y.id === x.fleche);
        const p = stock.passage(x.passage);
        if (f && p) emprunter(run, f, p);
      }
      stock.ecrireRun(runId, { attente: run.attente, compteurs: run.compteurs });
      bouge = true;
    }
    // 3 et 4. Activer, démarrer.
    run = stock.lireRun(runId);
    const vises = [...new Set(run.attente.arrivees.map((a) => a.vers))];
    for (const cle of vises) {
      run = stock.lireRun(runId);
      const noeud = g.parCle.get(cle);
      if (!noeud || !catalogue.declaration(noeud.type)) {
        run.attente.arrivees = run.attente.arrivees.filter((a) => a.vers !== cle);
        stock.ecrireRun(runId, { attente: run.attente });
        continue;
      }
      if (run.attente.atoi.some((x) => x.genre === 'plafond')) break;
      if (!peutPartir(run, g, cle, stock.actifs(runId))) continue;
      await demarrerNoeud(run, g, noeud, run.attente.arrivees.filter((a) => a.vers === cle));
      bouge = true;
    }
  }
  conclure(runId);
}

/* ---------- État d'un lancement, notifications ---------- */

/* Ce qui attend quelqu'un : passages « à toi » (lus), branches arrêtées, flèches à confirmer. */
function aToi(run) {
  const g = modele.graphe(run.definition);
  const out = [];
  let tourne = false;
  const nom = (cle) => { const n = g.parCle.get(cle); return (n && n.nom) || cle; };
  for (const p of stock.actifs(run.id)) {
    const noeud = g.parCle.get(p.cle);
    if (p.erreur) { out.push({ genre: 'noeud', cle: p.cle, nom: nom(p.cle), passage: p.id, raison: p.erreur, code: 'erreur', actions: ['rejouer', 'passer'] }); continue; }
    if (!noeud || !catalogue.declaration(noeud.type) || !p.ref_kind) { tourne = true; continue; }
    const e = lireEtat(run, noeud, p);
    if (e.etat === 'a_toi') {
      const d = catalogue.declaration(noeud.type);
      out.push({ genre: 'noeud', cle: p.cle, nom: nom(p.cle), passage: p.id, raison: e.raison || '', code: e.code || 'a_toi',
        actions: e.actions || [...(d.repondre ? ['repondre'] : []), 'rejouer', 'passer'], lien: e.lien || null, dejaNotifie: !!e.dejaNotifie, question: e.question || null });
    } else tourne = true;
  }
  for (const x of run.attente.atoi) {
    if (x.genre === 'epuisee') out.push({ genre: 'epuisee', fleche: x.fleche, cle: x.noeud, nom: nom(x.noeud), passage: x.passage, raison: t('pl.atoi.epuisee', { n: x.n }), code: 'epuisee', actions: ['accorder'] });
    else if (x.genre === 'plafond') out.push({ genre: 'plafond', cle: x.noeud, nom: nom(x.noeud), raison: t('pl.atoi.plafond', { n: x.n }), code: 'plafond', actions: [] });
    else {
      const p = stock.passage(x.passage);
      const detail = p && p.sorties && p.sorties.raison ? ` — ${p.sorties.raison}` : '';
      out.push({ genre: 'issue', cle: x.noeud, nom: nom(x.noeud), passage: x.passage, issue: x.issue,
        raison: t(x.issue === 'echec' ? 'pl.atoi.echec' : 'pl.atoi.issue', { noeud: nom(x.noeud), issue: t(`pl.issue.${x.issue}`) }) + detail,
        code: x.issue === 'echec' ? 'echec' : 'issue', actions: ['rejouer', 'passer'] });
    }
  }
  for (const x of run.attente.pauses) {
    if (x.confirmer) out.push({ genre: 'fleche', fleche: x.fleche, passage: x.passage, raison: t('pl.atoi.confirmer'), code: 'confirmer', actions: ['confirmer'] });
    else tourne = true;
  }
  if (run.attente.arrivees.length && !out.length) tourne = true;
  return { liste: out, tourne };
}

function etatLancement(run) {
  if (run.finished_at) return { etat: 'termine', outcome: run.outcome || 'vert', a_toi: [] };
  const { liste, tourne } = aToi(run);
  if (run.stopped_at) return { etat: 'arrete', a_toi: liste };
  if (tourne) return { etat: 'en_cours', a_toi: liste };
  if (liste.length) return { etat: 'a_toi', a_toi: liste };
  return { etat: 'termine', outcome: 'vert', a_toi: [] };
}

function conclure(runId) {
  const run = stock.lireRun(runId);
  if (!run || run.finished_at || run.stopped_at) return;
  const { liste, tourne } = aToi(run);
  // Notifier ce qui vient de s'arrêter sur « à toi » — une fois, et pas quand l'objet l'a déjà fait.
  const cleDe = (x) => `${x.genre}:${x.passage || ''}:${x.fleche || ''}:${x.code}`;
  const vus = run.notifie.atoi || [];
  const nouveaux = liste.filter((x) => !vus.includes(cleDe(x)));
  if (nouveaux.length) {
    for (const x of nouveaux) {
      if (!x.dejaNotifie) notify.push('pipeline_a_toi', { run_id: run.id, pipeline: run.pipeline_name, raison: String(x.raison || '').slice(0, 200), noeud: x.nom || '' });
    }
    stock.ecrireRun(run.id, { notifie: { ...run.notifie, atoi: [...vus, ...nouveaux.map(cleDe)].slice(-200) } });
  }
  if (tourne || liste.length) return;
  const echecs = stock.passages(run.id).some((p) => p.statut === 'echec');
  const outcome = echecs ? 'avec_echecs' : 'vert';
  stock.ecrireRun(run.id, { finished_at: stock.iso(), outcome });
  stock.journal(run.id, null, null, t(echecs ? 'pl.log.termine-echecs' : 'pl.log.termine'));
  if (!run.parent_run_id) notify.push('pipeline_done', { run_id: run.id, pipeline: run.pipeline_name, outcome });
  // Un sous-lancement de « Pour chaque » : son parent avance.
  if (run.parent_run_id) planifier(run.parent_run_id);
}

/* ---------- Quand `avancer` est appelée ---------- */

/* La file prévient à la fin de chaque job. Une lecture indexée, rien quand aucun lancement n'est actif ;
   une erreur ici ne remonte jamais à la file. */
function jobFini(jobId) {
  try {
    const job = db.prepare('SELECT id, pipeline_run_id, target_kind, target_id FROM job WHERE id = ?').get(Number(jobId));
    if (!job) return [];
    const ids = new Set();
    if (job.pipeline_run_id) ids.add(job.pipeline_run_id);
    if (job.target_kind && job.target_id) {
      for (const r of db.prepare(`SELECT DISTINCT n.run_id FROM pipeline_run_node n JOIN pipeline_run r ON r.id = n.run_id
        WHERE n.issue IS NULL AND n.ref_kind = ? AND n.ref_id = ? AND r.finished_at IS NULL`).all(job.target_kind, job.target_id)) ids.add(r.run_id);
    }
    const ouverts = [...ids].filter((id) => { const r = db.prepare('SELECT finished_at FROM pipeline_run WHERE id = ?').get(id); return r && !r.finished_at; });
    for (const id of ouverts) planifier(id);
    return ouverts;
  } catch (e) {
    try { console.error(`[pipelines] jobFini(${jobId}) : ${e.message}`); } catch { /* rien */ }
    return [];
  }
}
/* Le filet : les pauses dues, ce qui change sans job (une réponse donnée dans un autre écran), un appel manqué. */
async function tick() {
  for (const id of stock.ouverts()) await avancer(id);
}
/* Au démarrage du serveur, une fois : chaque lancement non terminé est réévalué. */
async function demarrage() {
  for (const id of stock.ouverts()) await avancer(id);
}

module.exports = {
  MAX_PASSAGES, reglages, brancher,
  avancer, planifier, repos, jobFini, tick, demarrage, contexte, etatLancement, aToi, lireEtat, passagePour, ctxAdaptateur, lancementAutomatique, figer, emprunter, projetDe,
};
