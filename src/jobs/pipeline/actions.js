'use strict';
/* CE QU'ON FAIT D'UN LANCEMENT : le créer, le lire, l'arrêter, le reprendre, rejouer ou passer un nœud,
   répondre, confirmer une flèche, accorder une passe, modifier la suite, le relancer. Chaque action écrit
   ce qu'elle change puis rappelle `avancer` — c'est le moteur qui fait bouger le lancement, jamais l'action. */
const db = require('../../db');
const { t } = require('../../core/i18n');
const catalogue = require('./catalogue');
const suspendus = require('./suspendus');
const modele = require('./modele');
const valeurs = require('./valeurs');
const stock = require('./stock');
const moteur = require('./moteur');
const donnees = require('./donnees');
const depots = require('./depots');

/* Un refus : son statut HTTP, son `code` (que l'écran reconnaît), et ce qu'il doit montrer (`extra`, rendu par `wrap`). */
const refus = (message, status = 400, extra = {}) => Object.assign(new Error(message), { status, ...(extra.code ? { code: extra.code } : {}), extra });

/* ---------- Les entrées d'un lancement ---------- */

/* Ce qui a été saisi au lancement, normalisé champ par champ selon le formulaire du pipeline :
   un ticket → { key, summary, context } ; des dépôts → un périmètre ; une MR → son périmètre. */
function normaliserEntrees(definition, saisie) {
  const out = {};
  const manquants = [];
  const s = saisie || {};
  for (const c of definition.formulaire || []) {
    const v = s[c.cle];
    const vide = v == null || v === '' || (Array.isArray(v) && !v.length);
    if (vide) { if (c.obligatoire) manquants.push(c.cle); continue; }
    if (c.type === 'ticket') {
      const k = typeof v === 'string' ? { key: v } : v;
      const key = String(k.key || '').trim().toUpperCase();
      if (!key) { if (c.obligatoire) manquants.push(c.cle); continue; }
      out[c.cle] = { key, summary: String(k.summary || ''), context: String(k.context || k.summary || key) };
    } else if (c.type === 'tickets') {
      out[c.cle] = (Array.isArray(v) ? v : [v]).map((k) => (typeof k === 'string' ? { key: k.toUpperCase(), summary: '', context: k } : { key: String(k.key || '').toUpperCase(), summary: String(k.summary || ''), context: String(k.context || k.summary || k.key || '') }));
    } else if (c.type === 'perimetre') {
      out[c.cle] = v;   // résolu plus bas : ses branches peuvent citer le ticket
    } else if (c.type === 'mr') {
      const ids = Array.isArray(v) ? v : [v];
      out[c.cle] = ids.flatMap((id) => depots.perimetreDeMr(typeof id === 'object' ? id.mr_id || id.id : id));
    } else out[c.cle] = String(v);
  }
  if (manquants.length) throw refus(t('pl.err.entrees-manquantes', { champs: manquants.join(', ') }), 400, { champs: manquants });
  // Les branches d'un périmètre saisi acceptent `{{depart.ticket.key}}` et `{date}`.
  const ctx = { depart: out };
  for (const c of definition.formulaire || []) {
    if (c.type !== 'perimetre' || out[c.cle] == null) continue;
    const brut = out[c.cle].map((x) => {
      const rempli = {};
      for (const k of ['base', 'head']) {
        if (!x[k]) continue;
        const r = valeurs.remplir(x[k], ctx, { mode: 'branche' });
        if (r.manquantes.length) throw refus(t('pl.atoi.variable-sans-valeur', { variables: r.manquantes.join(', ') }));
        rempli[k] = r.texte;
      }
      return { ...x, ...rempli };
    });
    out[c.cle] = depots.perimetreDepuis(brut);
  }
  return out;
}
/* Les sorties du déclencheur : ce qui a été saisi, plus `perimetre` — le premier périmètre du formulaire. */
function sortiesDepart(definition, entrees, extra = {}) {
  const out = { ...entrees, ...extra };
  if (out.perimetre === undefined) {
    const champ = (definition.formulaire || []).find((c) => (c.type === 'perimetre' || c.type === 'mr') && entrees[c.cle]);
    out.perimetre = champ ? entrees[champ.cle] : [];
  }
  return out;
}

/* ---------- Lancer ---------- */

/* `definition` absente = celle du pipeline ; présente = ajustée pour ce lancement seulement (elle est écrite
   dans la copie figée, le pipeline enregistré ne bouge pas). `enregistrer` : 'non' | 'pipeline' | 'nouveau'. */
function lancer(uid, { entrees = {}, definition = null, enregistrer = 'non', triggeredBy = 'manual', sourceRunId = null, sortiesExtra = null, nomNouveau = null } = {}) {
  let p = donnees.parUid(uid);
  if (!p) throw refus(t('pl.err.introuvable'), 404);
  const defn = definition || p.definition;
  if (suspendus.suspendu(defn)) throw refus(t('err.politique.pipeline-plugin'), 403, { code: 'POLITIQUE_PLUGINS' });
  const v = donnees.valider(defn, { nom: p.name });
  if (v.erreurs.length) throw refus(t('pl.err.brouillon'), 400, { erreurs: v.erreurs, avertissements: v.avertissements });
  const saisie = triggeredBy === 'manual' || !sortiesExtra ? normaliserEntrees(defn, entrees) : entrees;
  // Deux lancements du même pipeline avec les mêmes entrées : refusé.
  const cle = JSON.stringify(saisie);
  for (const id of stock.nonTermines(uid)) {
    const r = stock.lireRun(id);
    if (r && !r.stopped_at && !r.parent_run_id && r.inputs_json === cle) throw refus(t('pl.err.deja-en-cours', { id }), 409, { code: 'DEJA_EN_COURS', run_id: id });
  }
  let ajuste = !!definition && JSON.stringify(definition) !== JSON.stringify(p.definition);
  if (definition && enregistrer === 'pipeline') { p = donnees.enregistrer(uid, { definition }); ajuste = false; }
  else if (definition && enregistrer === 'nouveau') {
    donnees.creer({ name: nomNouveau && String(nomNouveau).trim() ? nomNouveau : donnees.nomCopie(p.name), definition });
  }
  /* LANCÉ À LA MAIN, UN PIPELINE À HEURE FIXE GARDE SES DÉPÔTS : ceux de son déclencheur, comme au créneau. Sans cela
     « Lancer » partirait sur un périmètre vide — le pipeline tournerait à blanc, ou échouerait, alors qu'on veut
     justement voir maintenant ce que le créneau de demain verra. Un périmètre saisi au formulaire l'emporte. */
  let extra = sortiesExtra;
  if (!extra && triggeredBy === 'manual') {
    const depart = (defn.noeuds || []).find((x) => x.type === 'declencheur.horaire' && !x.inactif);
    const fixes = depart && (depart.params || {}).depots;
    const saisi = (defn.formulaire || []).some((c) => (c.type === 'perimetre' || c.type === 'mr') && saisie[c.cle]);
    if (Array.isArray(fixes) && fixes.length && !saisi) {
      try { extra = { perimetre: depots.perimetreDepuis(fixes) }; } catch (e) { throw refus(e.message, 400); }
    }
  }
  return creerRun({ pipeline: p, definition: defn, entrees: saisie, ajuste, triggeredBy, sourceRunId, sortiesExtra: extra });
}

function creerRun({ pipeline, definition, entrees, ajuste = false, triggeredBy = 'manual', sourceRunId = null, sortiesExtra = null, parent = null }) {
  const g = modele.graphe(definition);
  const depart = g.declencheurs()[0];
  const now = stock.iso();
  const info = db.prepare(`INSERT INTO pipeline_run (pipeline_uid, pipeline_name, definition_json, adjusted, inputs_json, triggered_by,
      started_at, source_run_id, parent_run_id, parent_node_key, item_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(pipeline.uid, pipeline.name, JSON.stringify(definition), ajuste ? 1 : 0, JSON.stringify(entrees),
    triggeredBy, now, sourceRunId, parent ? parent.runId : null, parent ? parent.cle : null, parent ? JSON.stringify(parent.item) : null);
  const runId = Number(info.lastInsertRowid);
  stock.journal(runId, null, null, t('pl.log.lance', { nom: pipeline.name, par: t(`pl.par.${['manual', 'horaire', 'evenement', 'ticket', 'pour_chaque'].includes(triggeredBy) ? triggeredBy : 'manual'}`) }));
  if (parent) return runId;   // un sous-lancement : son appelant pose lui-même les passages de départ
  // Le déclencheur est un passage comme un autre, déjà terminé : ses sorties sont ce qu'on a saisi.
  const id = stock.creerPassage({ runId, cle: depart.cle, tour: 1, entrees: {}, params: depart.params || {}, via: [] });
  stock.ecrirePassage(id, { issue: 'fait', statut: 'fait', sorties: sortiesDepart(definition, entrees, sortiesExtra || {}), ended_at: now, ref_kind: 'depart', ref_id: runId });
  moteur.planifier(runId);
  return runId;
}

/* ---------- Lire ---------- */

/* LES SOUS-LANCEMENTS D'UN LANCEMENT, pour qu'on puisse y ALLER. Un « Pour chaque » joue son corps dans un
   sous-lancement par élément : sur le dessin du parent, les nœuds du corps restent « à venir », et le résultat — la
   CI rouge, le conflit, la question posée — n'est lisible que dans l'enfant. Pour chacun : l'élément, son état, et
   le DERNIER nœud du corps qu'il a joué avec son issue (« CI ? : vert »), ce qui suffit souvent à ne pas l'ouvrir. */
function sousLancements(run) {
  return db.prepare('SELECT id, parent_node_key, item_json FROM pipeline_run WHERE parent_run_id = ? ORDER BY id').all(run.id).map((l) => {
    const enfant = stock.lireRun(l.id);
    if (!enfant) return null;
    const g = modele.graphe(enfant.definition);
    let item = null;
    try { item = JSON.parse(l.item_json || 'null'); } catch { /* élément illisible : le numéro suffira */ }
    // Le corps : ni le déclencheur ni le « Pour chaque », que l'enfant rejoue en tête.
    const corps = stock.passages(l.id).filter((p) => {
      const n = g.parCle.get(p.cle);
      return n && p.cle !== l.parent_node_key && !String(n.type).startsWith('declencheur.') && p.issue != null && !String(p.issue).startsWith('_');
    });
    const dernier = corps[corps.length - 1] || null;
    return {
      id: l.id, cle: l.parent_node_key, nom: String((item && (item.nom || item.key || item.titre)) || `#${l.id}`),
      etat: moteur.etatLancement(enfant).etat,
      dernier: dernier ? { cle: dernier.cle, nom: (g.parCle.get(dernier.cle) || {}).nom || dernier.cle, issue: dernier.issue } : null,
    };
  }).filter(Boolean);
}

function vue(runId, { leger = false } = {}) {
  const run = stock.lireRun(runId);
  if (!run) return null;
  const g = modele.graphe(run.definition);
  const { etat, outcome, a_toi: aToi } = moteur.etatLancement(run);
  const tous = stock.passages(run.id);
  const lus = tous.map((p) => {
    const noeud = g.parCle.get(p.cle);
    let e = null;
    if (p.issue == null) {
      if (p.erreur) e = { etat: 'a_toi', raison: p.erreur };
      else if (!p.ref_kind || !noeud || !catalogue.declaration(noeud.type)) e = { etat: 'en_cours' };
      else e = moteur.lireEtat(run, noeud, p);
    }
    // Un passage actif que le moteur n'a pas encore figé (« fini », ou un second temps à lancer) se montre en cours.
    const etatPassage = p.issue == null ? (['suite', 'fini'].includes(e.etat) ? 'en_cours' : e.etat)
      : (String(p.issue).startsWith('_') ? (p.issue === '_rejoue' ? 'rejoue' : 'arrete') : (p.statut || 'fait'));
    return {
      id: p.id, cle: p.cle, tour: p.tour, etat: etatPassage, issue: p.issue, raison: e ? (e.raison || null) : ((p.sorties && p.sorties.raison) || null),
      ref_kind: p.ref_kind, ref_id: p.ref_id, lien: (e && e.lien) || (p.sorties && p.sorties.lien) || null, progression: e ? (e.progression || null) : null,
      started_at: p.started_at, ended_at: p.ended_at, repris_de: p.repris_de,
      ...(leger ? {} : { entrees: p.entrees, params: p.params, sorties: p.sorties }),
    };
  });
  // L'état de chaque nœud : celui de son dernier passage ; sans passage, « à venir ».
  const noeuds = {};
  for (const n of run.definition.noeuds || []) noeuds[n.cle] = { etat: 'a_venir', tour: 0, passage: null };
  for (const p of lus) noeuds[p.cle] = { etat: p.etat, tour: p.tour, passage: p.id, issue: p.issue };
  for (const a of run.attente.arrivees) if (noeuds[a.vers] && noeuds[a.vers].etat !== 'en_cours') noeuds[a.vers] = { ...noeuds[a.vers], attend: true };
  const fleches = {};
  for (const f of run.definition.fleches || []) {
    fleches[f.id] = {
      parcours: run.compteurs.parcours[f.id] || 0,
      ...(f.max != null ? { emprunts: run.compteurs.emprunts[f.id] || 0, max: f.max + (run.compteurs.accordes[f.id] || 0) } : {}),
      ...(run.attente.pauses.some((x) => x.fleche === f.id) ? { en_pause: true } : {}),
    };
  }
  // La ligne compacte : les nœuds parcourus, dans l'ordre où ils l'ont été.
  const parcours = tous.map((p) => ({ cle: p.cle, nom: (g.parCle.get(p.cle) || {}).nom || p.cle, tour: p.tour, etat: (lus.find((x) => x.id === p.id) || {}).etat }));
  const base = {
    id: run.id, pipeline_uid: run.pipeline_uid, pipeline_name: run.pipeline_name, etat, outcome: outcome || run.outcome || null,
    adjusted: !!run.adjusted, triggered_by: run.triggered_by, started_at: run.started_at, finished_at: run.finished_at, stopped_at: run.stopped_at,
    source_run_id: run.source_run_id, parent_run_id: run.parent_run_id, a_toi: aToi, parcours, entrees: run.entrees,
    // Les boucles empruntées, pour la ligne compacte : `↺ 2/3`.
    boucles: (run.definition.fleches || []).filter((f) => f.max != null && (run.compteurs.emprunts[f.id] || 0) > 0)
      .map((f) => ({ id: f.id, de: f.de, vers: f.vers, emprunts: run.compteurs.emprunts[f.id], max: f.max + (run.compteurs.accordes[f.id] || 0) })),
  };
  if (leger) return base;
  return { ...base, definition: run.definition, passages: lus, noeuds, fleches, compteurs: run.compteurs, sous_lancements: sousLancements(run) };
}

function lister({ etat = null, uid = null, limite = 50, depuis = 0, recherche = '' } = {}) {
  const where = ['parent_run_id IS NULL'];
  const args = [];
  if (uid) { where.push('pipeline_uid = ?'); args.push(uid); }
  if (etat === 'termine') where.push('finished_at IS NOT NULL');
  else if (etat === 'arrete') where.push('finished_at IS NULL AND stopped_at IS NOT NULL');
  else if (etat === 'fini') where.push('(finished_at IS NOT NULL OR stopped_at IS NOT NULL)');   // terminé ou arrêté : l'historique d'un pipeline
  else if (etat === 'en_cours' || etat === 'a_toi' || etat === 'ouvert') where.push('finished_at IS NULL AND stopped_at IS NULL');
  const q = String(recherche || '').trim().toLowerCase();
  if (q) { where.push('(LOWER(pipeline_name) LIKE ? OR LOWER(inputs_json) LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
  const taille = Math.min(200, Number(limite) || 50);
  const debut = Number(depuis) || 0;
  /* « En cours » et « à toi » se LISENT (ils ne sont pas stockés) : on filtre TOUS les lancements ouverts — peu
     nombreux, bornés par les plafonds des déclencheurs — puis on découpe la page. Découper d'abord rendait une
     page sans aucun « à toi » alors qu'il en restait plus loin, et un total égal à la taille de la page. */
  if (etat === 'en_cours' || etat === 'a_toi') {
    const ouverts = db.prepare(`SELECT id FROM pipeline_run WHERE ${where.join(' AND ')} ORDER BY id DESC`).all(...args)
      .map((r) => vue(r.id, { leger: true })).filter((r) => r.etat === etat);
    return { total: ouverts.length, runs: ouverts.slice(debut, debut + taille) };
  }
  const total = db.prepare(`SELECT COUNT(*) n FROM pipeline_run WHERE ${where.join(' AND ')}`).get(...args).n;
  const lignes = db.prepare(`SELECT id FROM pipeline_run WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...args, taille, debut);
  return { total, runs: lignes.map((r) => vue(r.id, { leger: true })) };
}
/* Le dernier lancement de chaque pipeline, pour la liste. */
function derniers() {
  const par = {};
  for (const r of db.prepare('SELECT pipeline_uid, MAX(id) id FROM pipeline_run WHERE parent_run_id IS NULL GROUP BY pipeline_uid').all()) par[r.pipeline_uid] = vue(r.id, { leger: true });
  return par;
}

/* Combien de lancements finis ou arrêtés porte chaque pipeline : la liste les replie sous lui, et dit combien. */
function comptesFinis() {
  const par = {};
  for (const r of db.prepare('SELECT pipeline_uid, COUNT(*) n FROM pipeline_run WHERE parent_run_id IS NULL AND (finished_at IS NOT NULL OR stopped_at IS NOT NULL) GROUP BY pipeline_uid').all()) par[r.pipeline_uid] = r.n;
  return par;
}

/* ---------- Agir ---------- */

function exigerOuvert(runId) {
  const run = stock.lireRun(runId);
  if (!run) throw refus(t('pl.err.lancement-introuvable'), 404);
  if (run.finished_at) throw refus(t('pl.err.deja-termine'), 409, { code: 'TERMINE' });
  return run;
}
/* AGIR SUR UN NŒUD D'UN LANCEMENT ARRÊTÉ : refusé, sauf « Rejouer » (qui le reprend, c'est son sens). Une réponse, un
   « passer », une confirmation acceptés sur un lancement arrêté s'écrivaient sans que rien n'avance : l'écran disait
   « fait », le lancement restait arrêté, et la dernière réponse donnée l'emportait à la reprise. */
function exigerEnMarche(runId) {
  const run = exigerOuvert(runId);
  if (run.stopped_at) throw refus(t('pl.err.arrete-reprendre'), 409, { code: 'ARRETE' });
  return run;
}
function noeudDe(run, cle) {
  const noeud = (run.definition.noeuds || []).find((n) => n.cle === cle);
  if (!noeud) throw refus(t('pl.err.noeud-introuvable'), 404);
  return noeud;
}
async function arreterPassage(run, p) {
  const noeud = (run.definition.noeuds || []).find((n) => n.cle === p.cle);
  const d = noeud && catalogue.declaration(noeud.type);
  if (!d || !d.arreter || !p.ref_kind) return;
  // Un job déjà fini répond « rien à arrêter » : accepté.
  try { await d.arreter(moteur.passagePour(p), p.params, moteur.ctxAdaptateur(run, noeud, p)); } catch { /* accepté */ }
}

/* Arrêter : `arreter` sur chaque passage actif (son job, jamais le Stop global), plus aucune flèche suivie. */
async function arreter(runId) {
  const run = exigerOuvert(runId);
  if (run.stopped_at) throw refus(t('pl.err.deja-arrete'), 409, { code: 'ARRETE' });
  stock.ecrireRun(run.id, { stopped_at: stock.iso() });
  for (const p of stock.actifs(run.id)) await arreterPassage(run, p);
  stock.journal(run.id, null, null, t('pl.log.arrete'));
  return vue(run.id);
}
async function reprendre(runId) {
  const run = exigerOuvert(runId);
  if (!run.stopped_at) throw refus(t('pl.err.pas-arrete'), 409, { code: 'PAS_ARRETE' });
  stock.ecrireRun(run.id, { stopped_at: null });
  stock.journal(run.id, null, null, t('pl.log.repris-a-la-main'));
  await moteur.avancer(run.id);
  return vue(run.id);
}

/* Rejouer un nœud : un nouveau passage (tour + 1) avec les entrées d'aujourd'hui ; ce qui le suit est rejoué
   par le jeu normal des flèches. Les anciens passages restent lisibles. */
async function rejouer(runId, cle) {
  const run = exigerOuvert(runId);
  noeudDe(run, cle);
  const dernier = stock.passages(run.id).filter((p) => p.cle === cle).pop();
  if (!dernier) throw refus(t('pl.err.noeud-pas-parti'), 409);
  if (dernier.issue == null) {
    await arreterPassage(run, dernier);
    stock.ecrirePassage(dernier.id, { issue: '_rejoue', statut: 'arrete', suivi: 1, ended_at: stock.iso() });
  }
  const frais = stock.lireRun(run.id);
  frais.attente.atoi = frais.attente.atoi.filter((x) => !(x.noeud === cle || x.passage === dernier.id));
  frais.attente.arrivees = frais.attente.arrivees.filter((a) => a.vers !== cle);
  // Les mêmes flèches d'arrivée, branchées sur le DERNIER passage terminé de leur nœud de départ.
  const finis = stock.derniersFinis(run.id);
  const via = (dernier.via || []).map((v) => {
    const source = v.passage ? stock.passage(v.passage) : null;
    const actuel = source ? finis.get(source.cle) : null;
    return { vers: cle, fleche: v.fleche, passage: actuel ? actuel.id : v.passage, force: true };
  });
  frais.attente.arrivees.push(...(via.length ? via : [{ vers: cle, fleche: null, passage: null, force: true }]));
  stock.ecrireRun(run.id, { attente: frais.attente, stopped_at: null });
  stock.journal(run.id, cle, dernier.tour, t('pl.log.rejoue'));
  await moteur.avancer(run.id);
  return vue(run.id);
}

/* Passer un nœud : sa première issue est suivie, ses sorties sont absentes (seul le périmètre traverse). */
async function passer(runId, cle) {
  const run = exigerEnMarche(runId);
  const noeud = noeudDe(run, cle);
  const dernier = stock.passages(run.id).filter((p) => p.cle === cle).pop();
  if (!dernier) throw refus(t('pl.err.noeud-pas-parti'), 409);
  const bloque = dernier.issue == null || run.attente.atoi.some((x) => x.passage === dernier.id);
  if (!bloque) throw refus(t('pl.err.rien-a-passer'), 409);
  if (dernier.issue == null) await arreterPassage(run, dernier);
  stock.ecrirePassage(dernier.id, {
    issue: catalogue.premiereIssue(noeud.type), statut: 'saute', sorties: { perimetre: (dernier.entrees || {}).perimetre }, suivi: 0, erreur: null, ended_at: stock.iso(),
  });
  const frais = stock.lireRun(run.id);
  frais.attente.atoi = frais.attente.atoi.filter((x) => x.passage !== dernier.id);
  stock.ecrireRun(run.id, { attente: frais.attente });
  stock.journal(run.id, cle, dernier.tour, t('pl.log.passe'));
  await moteur.avancer(run.id);
  return vue(run.id);
}

/* Répondre à un « à toi » depuis l'écran Pipelines (approbation, question d'agent). */
async function repondre(runId, cle, reponse) {
  const run = exigerEnMarche(runId);
  const noeud = noeudDe(run, cle);
  const d = catalogue.declaration(noeud.type);
  const p = stock.actifs(run.id).filter((x) => x.cle === cle).pop();
  if (!p || !d || !d.repondre) throw refus(t('pl.err.rien-a-repondre'), 409);
  const r = await d.repondre(moteur.passagePour(p), reponse || {}, moteur.ctxAdaptateur(run, noeud, p));
  if (r && 'state' in r) stock.ecrirePassage(p.id, { state: r.state });
  for (const j of (r && r.jobs) || []) stock.marquerJob(j, run.id);
  stock.journal(run.id, cle, p.tour, t('pl.log.reponse'));
  await moteur.avancer(run.id);
  return vue(run.id);
}

/* Confirmer une flèche en pause « demander confirmation ». */
async function confirmer(runId, fid) {
  const run = exigerEnMarche(runId);
  const x = run.attente.pauses.find((y) => y.fleche === fid && y.confirmer);
  if (!x) throw refus(t('pl.err.rien-a-confirmer'), 409);
  const f = (run.definition.fleches || []).find((y) => y.id === fid);
  run.attente.pauses = run.attente.pauses.filter((y) => y !== x);
  const p = stock.passage(x.passage);
  if (f && p) moteur.emprunter(run, f, p);
  stock.ecrireRun(run.id, { attente: run.attente, compteurs: run.compteurs });
  await moteur.avancer(run.id);
  return vue(run.id);
}
/* Accorder une passe de plus à une boucle épuisée — pour ce lancement seulement. */
async function accorder(runId, fid) {
  const run = exigerEnMarche(runId);
  const x = run.attente.atoi.find((y) => y.genre === 'epuisee' && y.fleche === fid);
  if (!x) throw refus(t('pl.err.rien-a-accorder'), 409);
  const f = (run.definition.fleches || []).find((y) => y.id === fid);
  run.attente.atoi = run.attente.atoi.filter((y) => y !== x);
  run.compteurs.accordes[fid] = (run.compteurs.accordes[fid] || 0) + 1;
  stock.journal(run.id, x.noeud, null, t('pl.log.passe-accordee'));
  const p = stock.passage(x.passage);
  if (f && p) moteur.emprunter(run, f, p);
  stock.ecrireRun(run.id, { attente: run.attente, compteurs: run.compteurs });
  await moteur.avancer(run.id);
  return vue(run.id);
}

/* « Modifier la suite » : réécrire la copie figée — jamais un nœud déjà parti (409). */
async function modifierSuite(runId, definition) {
  const run = exigerOuvert(runId);
  const partis = new Set(stock.passages(run.id).filter((p) => !(p.issue == null && p.erreur) && p.statut !== 'echec').map((p) => p.cle));
  const avant = new Map((run.definition.noeuds || []).map((n) => [n.cle, n]));
  const apres = new Map(((definition && definition.noeuds) || []).map((n) => [n.cle, n]));
  const coeur = (n) => JSON.stringify({ type: n.type, params: n.params || {}, entrees: n.entrees || {}, inactif: !!n.inactif });
  const touches = [...partis].filter((cle) => !apres.has(cle) || coeur(apres.get(cle)) !== coeur(avant.get(cle)));
  if (touches.length) throw refus(t('pl.err.noeud-deja-parti', { noeuds: touches.join(', ') }), 409, { code: 'DEJA_PARTI', noeuds: touches });
  const v = donnees.valider(definition, { nom: run.pipeline_name });
  if (v.erreurs.length) throw refus(t('pl.err.brouillon'), 400, { erreurs: v.erreurs });
  // Ce qui visait un nœud retiré n'attend plus rien.
  run.attente.arrivees = run.attente.arrivees.filter((a) => apres.has(a.vers));
  stock.ecrireRun(run.id, { definition, adjusted: 1, attente: run.attente });
  stock.journal(run.id, null, null, t('pl.log.suite-modifiee'));
  // Une flèche ajoutée vers un nœud prêt part tout de suite, sans attendre le prochain tick.
  await moteur.avancer(run.id);
  return vue(run.id);
}

/* Relancer : un NOUVEAU lancement, qui reprend les passages verts de l'ancien dont les entrées n'ont pas
   bougé, et rejoue le reste. Avec une définition : « Relancer avec modifications ». */
function relancer(runId, { definition = null, entrees = null } = {}) {
  const run = stock.lireRun(runId);
  if (!run) throw refus(t('pl.err.lancement-introuvable'), 404);
  if (!run.finished_at && !run.stopped_at) throw refus(t('pl.err.encore-en-cours'), 409, { code: 'EN_COURS' });
  const pipeline = donnees.parUid(run.pipeline_uid) || { uid: run.pipeline_uid, name: run.pipeline_name };
  const defn = definition || run.definition;
  const v = donnees.valider(defn, { nom: pipeline.name });
  if (v.erreurs.length) throw refus(t('pl.err.brouillon'), 400, { erreurs: v.erreurs });
  const saisie = entrees ? normaliserEntrees(defn, entrees) : run.entrees;
  const depart = stock.passages(run.id).find((p) => p.ref_kind === 'depart');
  const extra = !entrees && depart && depart.sorties ? depart.sorties : null;
  return creerRun({ pipeline, definition: defn, entrees: saisie, ajuste: !!definition || !!run.adjusted, triggeredBy: 'manual', sourceRunId: run.id, sortiesExtra: extra });
}

module.exports = {
  refus, normaliserEntrees, sortiesDepart, lancer, creerRun, vue, lister, derniers, comptesFinis,
  arreter, reprendre, rejouer, passer, repondre, confirmer, accorder, modifierSuite, relancer,
};
