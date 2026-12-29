'use strict';
/* CE QUI FAIT PARTIR UN PIPELINE TOUT SEUL : un horaire, un événement du bus, un ticket qui change de statut.
   — L'activation (`pipeline.enabled`) est de poste. RIEN ne se déclenche en mode démo.
   — Garde-fous, dans les paramètres du déclencheur (aucun champ dans Réglages) : lancements par jour,
     lancements simultanés (un événement arrivé pendant un lancement est mis en attente — un seul, le
     dernier — ou ignoré) ; ce qui est refusé ou attendu est écrit dans le journal du déclencheur.
   — Anti-emballement : un pipeline ne se déclenche jamais sur un événement produit par lui-même.
   — Ce qui écrit ailleurs (forge, Jira) se coche : un pipeline déclenché tout seul qui écrit dehors sans
     `ecritures_autorisees` est refusé à l'activation.
   — Horaire : pas de rattrapage — un créneau manqué (serveur arrêté) est perdu ; le créneau est marqué
     AVANT de lancer. */
const db = require('../../db');
const { actif } = require('./actif');
const events = require('../../core/events');
const joignable = require('../../core/joignable');
const { t } = require('../../core/i18n');
const { getConfig } = require('../../data/config');
const forge = require('../../forge');
const horaire = require('../../agent/horaire');
const demoMode = require('../../demo/mode');
const catalogue = require('./catalogue');
const modele = require('./modele');
const stock = require('./stock');
const donnees = require('./donnees');
const actions = require('./actions');
const depots = require('./depots');
const suspendus = require('./suspendus');
const { EVENEMENTS, EVENEMENTS_SUR_DEMANDE } = require('./noeuds/declencheurs');

const TOLERANCE_CRENEAU_MS = 10 * 60000;
// Un créneau REPORTÉ parce que la forge était injoignable se rattrape à son retour — dans la demi-journée, pas au-delà.
const REPORT_MAX_MS = 12 * 3600000;
const lire = (j, d) => { try { return JSON.parse(j); } catch { return d; } };
const journal = (uid, texte) => stock.journal(null, null, null, texte, uid);
const lireJournal = (uid, limite = 100) => db.prepare('SELECT id, at, texte FROM pipeline_run_log WHERE pipeline_uid = ? AND run_id IS NULL ORDER BY id DESC LIMIT ?').all(uid, limite);

function declencheurDe(p) {
  const n = (p.definition.noeuds || []).find((x) => { const d = catalogue.declaration(x.type); return d && d.famille === 'declencheur'; });
  if (!n) return null;
  const d = catalogue.declaration(n.type);
  const params = { ...(n.params || {}) };
  for (const c of d.champs) if (params[c.cle] === undefined && c.defaut !== undefined) params[c.cle] = c.defaut;
  return { noeud: n, type: n.type, params };
}
/* Par ici passent TOUTES les entrées des déclencheurs — horaires, événements, tickets, file d'attente : un pipeline
   suspendu par la politique (P3.1) n'en reçoit aucune, sans quoi un événement remplacerait son lancement en attente. */
const armes = (type) => donnees.tous().filter((p) => p.enabled && !p.draft && !suspendus.raison(p.definition)).map((p) => ({ p, d: declencheurDe(p) })).filter((x) => x.d && (!type || x.d.type === type));

/* Refusé à l'activation : écrire dehors dans un pipeline déclenché tout seul, sans l'avoir coché. */
function controlerActivation(p) {
  const d = declencheurDe(p);
  if (!d || d.type === 'declencheur.manuel') throw donnees.refus(t('pl.err.declencheur-manuel'));
  const ecrivent = modele.ecrituresDehors(p.definition);
  if (ecrivent.length && !d.params.ecritures_autorisees) {
    const noms = ecrivent.map((cle) => ((p.definition.noeuds || []).find((n) => n.cle === cle) || {}).nom || cle);
    throw donnees.refus(t('pl.err.ecritures-non-cochees', { noeuds: noms.join(', ') }), 400, { code: 'ECRITURES', noeuds: ecrivent });
  }
}

/* ---------- Plafonds ---------- */

function plafond(p, d, now) {
  const minuit = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  const jour = db.prepare("SELECT COUNT(*) n FROM pipeline_run WHERE pipeline_uid = ? AND parent_run_id IS NULL AND triggered_by <> 'manual' AND started_at >= ?").get(p.uid, minuit).n;
  if (jour >= Number(d.params.max_par_jour || 20)) return { refus: 'jour', n: jour };
  const ouverts = db.prepare('SELECT COUNT(*) n FROM pipeline_run WHERE pipeline_uid = ? AND parent_run_id IS NULL AND finished_at IS NULL AND stopped_at IS NULL').get(p.uid).n;
  if (ouverts >= Number(d.params.simultanes || 1)) return { refus: 'simultanes', n: ouverts };
  return null;
}

/* Lancer, sous plafonds. `motif` : ce qui déclenche, pour le journal. Rend l'id du lancement, ou null. */
function partir(p, d, { par, sorties, entrees = {}, motif, now = stock.horloge.maintenant(), enAttente = true }) {
  const refus = plafond(p, d, now);
  if (refus && refus.refus === 'jour') { journal(p.uid, t('pl.decl.plafond-jour', { motif, n: refus.n })); return null; }
  if (refus) {
    if (d.params.si_occupe === 'ignorer' || !enAttente) { journal(p.uid, t('pl.decl.ignore-occupe', { motif })); return null; }
    // Un seul en attente : le dernier arrivé remplace le précédent.
    donnees.ecrireTrigger(p.uid, { ...donnees.parUid(p.uid).trigger, en_attente: { par, sorties, entrees, motif, at: now.toISOString() } });
    journal(p.uid, t('pl.decl.en-attente', { motif }));
    return null;
  }
  try {
    const runId = actions.lancer(p.uid, { entrees, triggeredBy: par, sortiesExtra: sorties });
    journal(p.uid, t('pl.decl.lance', { motif, id: runId }));
    return runId;
  } catch (e) {
    journal(p.uid, t('pl.decl.echec', { motif, message: e.message }));
    return null;
  }
}
/* Ce qui attendait qu'un lancement finisse. */
function viderAttente(now = stock.horloge.maintenant()) {
  const partis = [];
  for (const { p, d } of armes()) {
    const a = p.trigger && p.trigger.en_attente;
    if (!a) continue;
    if (plafond(p, d, now)) continue;
    donnees.ecrireTrigger(p.uid, { ...p.trigger, en_attente: null });
    const id = partir(donnees.parUid(p.uid), d, { par: a.par, sorties: a.sorties, entrees: a.entrees || {}, motif: a.motif, now, enAttente: false });
    if (id) partis.push(id);
  }
  return partis;
}

/* ---------- Événements ---------- */

/* Cet événement vient-il d'un lancement de CE pipeline ? Il ne se relance pas lui-même. */
function produitPar(uid, nom, payload) {
  const duPipeline = (runId) => { const r = runId ? db.prepare('SELECT pipeline_uid FROM pipeline_run WHERE id = ?').get(runId) : null; return !!r && r.pipeline_uid === uid; };
  if (nom.startsWith('session.') && payload.kind === 'task') return duPipeline((db.prepare('SELECT pipeline_run_id FROM task WHERE id = ?').get(payload.id) || {}).pipeline_run_id);
  /* Une session HORS DÉPÔT (« Codage hors dépôt ») : elle ne porte pas de `pipeline_run_id` — son passage la désigne. */
  const parSessionLocale = (taskId) => !!db.prepare(`SELECT 1 FROM pipeline_run_node n JOIN pipeline_run r ON r.id = n.run_id
    WHERE r.pipeline_uid = ? AND n.ref_kind = 'local_task' AND n.ref_id = ? LIMIT 1`).get(uid, taskId);
  if (nom.startsWith('session.') && payload.kind === 'local') return parSessionLocale(payload.id);
  if (nom === 'verify.finished') return duPipeline((db.prepare('SELECT pipeline_run_id FROM verification WHERE id = ?').get(payload.verification_id) || {}).pipeline_run_id);
  if (payload.mr_id) {
    // Une MR ouverte, reviewée ou convergée par un nœud de ce pipeline.
    const mr = db.prepare('SELECT * FROM mr WHERE id = ?').get(payload.mr_id);
    if (!mr) return false;
    /* PAR SA BRANCHE, seulement une MR DU MÊME PROJET (`is_fork === 0`) et tant que la session n'a pas encore sa MR :
       un fork peut nommer sa branche comme celle d'une session — sa merge request passerait pour celle du pipeline,
       et l'événement serait avalé. */
    const memeProjet = mr.is_fork === 0 ? 1 : 0;
    const session = db.prepare(`SELECT t.pipeline_run_id FROM task_target tt JOIN task t ON t.id = tt.task_id
      WHERE tt.repo_id = ? AND (tt.mr_iid = ? OR (tt.mr_iid IS NULL AND tt.branch = ? AND ? = 1)) AND t.pipeline_run_id IS NOT NULL ORDER BY t.id DESC LIMIT 1`).get(mr.repo_id, mr.iid, mr.source_branch, memeProjet);
    if (session && duPipeline(session.pipeline_run_id)) return true;
    // …ou par un dossier d'une session hors dépôt de ce pipeline : par sa MR, ou par sa branche (la MR peut naître après).
    const dossiers = db.prepare('SELECT DISTINCT task_id FROM local_task_dir WHERE repo_id = ? AND (mr_iid = ? OR (mr_iid IS NULL AND branch = ? AND ? = 1))').all(mr.repo_id, mr.iid, mr.source_branch, memeProjet);
    if (dossiers.some((d) => parSessionLocale(d.task_id))) return true;
    const passage = db.prepare(`SELECT n.run_id FROM pipeline_run_node n JOIN pipeline_run r ON r.id = n.run_id
      WHERE r.pipeline_uid = ? AND n.ref_kind = 'mr' AND n.ref_id = ? ORDER BY n.id DESC LIMIT 1`).get(uid, mr.id);
    return !!passage;
  }
  return false;
}

/* Le payload, traduit en périmètre quand il porte une MR, une vérification ou une session. */
function perimetreDe(nom, payload) {
  try {
    /* UNE MR MERGÉE : sa branche source est souvent supprimée avec le merge — le périmètre est la BRANCHE CIBLE, au
       commit de merge. C'est ce qu'on vérifie, tague ou déploie après un merge. */
    if (nom === 'mr.merged' && payload.mr_id) {
      const [p] = depots.perimetreDeMr(payload.mr_id);
      const sha = /^[0-9a-f]{7,40}$/i.test(String(payload.merge_commit_sha || '')) ? payload.merge_commit_sha : null;
      return [{ ...p, head: p.base, head_sha: sha }];
    }
    if (payload.mr_id) return depots.perimetreDeMr(payload.mr_id);
    /* UN TAG : le dépôt, au commit tagué ; `head` est le nom du tag (une branche cible ne s'y applique pas). */
    if (nom === 'tag.created' && payload.repo_id) {
      const sha = /^[0-9a-f]{7,40}$/i.test(String(payload.sha || '')) ? payload.sha : null;
      return [{ repo_id: Number(payload.repo_id), base: null, head: String(payload.tag || ''), head_sha: sha, tag: String(payload.tag || '') }];
    }
    if (nom === 'verify.finished') {
      const v = db.prepare('SELECT targets_json FROM verification WHERE id = ?').get(payload.verification_id);
      return (lire(v && v.targets_json, []) || []).map((c) => ({ repo_id: c.repo_id, base: null, head: c.branch || null, head_sha: /^[0-9a-f]{7,40}$/.test(String(c.head_sha || '')) ? c.head_sha : null, ...(c.mr_id ? { mr_id: Number(c.mr_id) } : {}) }));
    }
    if (nom.startsWith('session.') && payload.kind === 'task') return require('./noeuds/codage').perimetreDe(payload.id);
  } catch { /* pas de périmètre */ }
  return [];
}
function sortiesDe(nom, payload, perimetre) {
  return {
    perimetre, evenement: nom, titre: String(payload.title || ''), url: String(payload.url || ''), chemin: String(payload.path || ''),
    resultat: String(payload.result || payload.status || ''), verdict: String(payload.verdict || ''),
    ...(payload.note10 != null ? { note: Number(payload.note10) } : {}),
  };
}
const enEchec = (payload) => payload.ok === false || payload.status === 'error' || (payload.verdict && payload.verdict !== 'verified_pass')
  || (payload.result && !/^(success|ok)$/i.test(String(payload.result)));

function filtre(d, nom, payload, perimetre) {
  const voulus = (d.params.depots || []).map((x) => depots.depotParCle(x.repo_id != null ? x.repo_id : x.depot)).filter(Boolean).map((r) => r.id);
  if (voulus.length && !perimetre.some((p) => voulus.includes(p.repo_id))) return false;
  const cible = String(d.params.branche_cible || '').trim();
  if (cible && !perimetre.some((p) => p.base === cible)) return false;
  if (d.params.seulement_en_echec && !enEchec(payload)) return false;
  return true;
}

function recevoir(nom, payload = {}) {
  if (demoMode.isDemo() || !actif()) return [];
  const partis = [];
  for (const { p, d } of armes('declencheur.evenement')) {
    if (d.params.evenement !== nom) continue;
    if (produitPar(p.uid, nom, payload)) { journal(p.uid, t('pl.decl.ignore-soi', { motif: nom })); continue; }
    const perimetre = perimetreDe(nom, payload);
    if (!filtre(d, nom, payload, perimetre)) continue;
    const id = partir(p, d, { par: 'evenement', sorties: sortiesDe(nom, payload, perimetre), entrees: { evenement: nom, cle: JSON.stringify(payload).slice(0, 500) }, motif: nom });
    if (id) partis.push(id);
  }
  return partis;
}

/* Les abonnements au bus : les événements du cœur, et ceux — de plugin — que citent les pipelines armés. */
const abonnes = new Map();
function rafraichirAbonnements() {
  const voulus = new Set(EVENEMENTS.filter((e) => !EVENEMENTS_SUR_DEMANDE.includes(e)));
  if (actif()) for (const { d } of armes('declencheur.evenement')) if (d.params.evenement) voulus.add(String(d.params.evenement));
  // Un événement « sur demande » que plus aucun pipeline armé ne cite : on se désabonne, le cœur arrête de le guetter.
  for (const nom of EVENEMENTS_SUR_DEMANDE) if (!voulus.has(nom) && abonnes.has(nom)) { try { abonnes.get(nom)(); } catch { /* rien */ } abonnes.delete(nom); }
  for (const nom of voulus) {
    if (abonnes.has(nom)) continue;
    const handler = (payload) => { try { recevoir(nom, payload || {}); } catch (e) { console.error(`[pipelines] ${t('log.pipelines.evenement-ko', { nom, message: e.message })}`); } };
    abonnes.set(nom, events.on(nom, handler, { proprietaire: 'pipelines' }));
  }
}
function desabonner() { for (const off of abonnes.values()) { try { off(); } catch { /* rien */ } } abonnes.clear(); }

/* ---------- Horaire ---------- */

async function tetes(perimetre) {
  const cfg = getConfig();
  const out = {};
  for (const x of perimetre) {
    const repo = depots.depot(x.repo_id);
    if (!repo) return null;
    try {
      const client = forge.clientFor(repo);
      const branche = x.head || x.base || (await client.listBranches(cfg, repo.project)).default;
      /* LES DEUX BRANCHES, quand le dépôt en a deux : pour « la branche est-elle à jour par rapport à sa base ? »,
         c'est justement la BASE qui bouge. N'en regarder qu'une sauterait le créneau le jour où il sert. */
      const branches = x.head && x.base && x.base !== x.head ? [x.head, x.base] : [branche];
      const shas = [];
      for (const b of branches) {
        const ref = b ? await client.getRef(cfg, repo.project, 'branch', b) : null;
        const sha = ref && ref.commit && ref.commit.id;
        if (!sha) return null;
        shas.push(sha);
      }
      out[x.repo_id] = shas.join('+');
    } catch { return null; }
  }
  return out;
}
const memesTetes = (a, b) => !!a && !!b && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);

async function tickHoraires(now = stock.horloge.maintenant()) {
  const partis = [];
  if (demoMode.isDemo()) return partis;
  for (const { p, d } of armes('declencheur.horaire')) {
    const spec = horaire.parse(d.params.horaire);
    const creneau = spec ? horaire.prochainCreneau(spec, now) : null;
    if (!creneau) continue;
    const depuis = p.trigger.dernier_creneau || p.trigger.depuis || p.updated_at;
    if (depuis && new Date(depuis) >= creneau) continue;
    /* FORGE INJOIGNABLE (VPN pas encore connecté) : le créneau n'est PAS consommé — partir maintenant, c'est échouer
       au premier nœud et attendre demain. Il est noté « reporté » (une fois, au journal) et rejoué au retour de la
       forge, une seule fois, même passé la tolérance d'un créneau manqué. */
    const cle = creneau.toISOString();
    if (joignable.unInjoignable()) {
      if (p.trigger.reporte !== cle) { donnees.ecrireTrigger(p.uid, { ...p.trigger, reporte: cle }); journal(p.uid, t('pl.decl.reporte', { creneau: cle })); }
      continue;
    }
    const rattrape = p.trigger.reporte === cle && now.getTime() - creneau.getTime() <= REPORT_MAX_MS;
    // Le créneau est marqué AVANT de lancer : un échec ne le fait pas revenir à chaque minute.
    const { reporte: _reporte, ...sansReport } = p.trigger;
    p.trigger = sansReport;
    donnees.ecrireTrigger(p.uid, { ...p.trigger, dernier_creneau: now.toISOString() });
    if (!rattrape && now.getTime() - creneau.getTime() > TOLERANCE_CRENEAU_MS) { journal(p.uid, t('pl.decl.creneau-manque', { creneau: creneau.toISOString() })); continue; }
    let perimetre;
    try { perimetre = depots.perimetreDepuis(d.params.depots || []); } catch (e) { journal(p.uid, t('pl.decl.echec', { motif: d.params.horaire, message: e.message })); continue; }
    let vues = null;
    if (d.params.sauter_si_inchange) {
      vues = await tetes(perimetre);
      // « On ne sait pas » ne vaut pas « rien n'a bougé » : forge injoignable, on lance.
      if (vues && memesTetes(vues, p.trigger.tetes)) { journal(p.uid, t('pl.decl.inchange', { motif: d.params.horaire })); continue; }
    }
    const id = partir(donnees.parUid(p.uid), d, { par: 'horaire', sorties: { perimetre }, entrees: { creneau: creneau.toISOString() }, motif: d.params.horaire, now });
    if (id && vues) donnees.ecrireTrigger(p.uid, { ...donnees.parUid(p.uid).trigger, tetes: vues });
    if (id) partis.push(id);
  }
  return partis;
}

/* ---------- Ticket ---------- */

/* Un ticket passe dans le statut visé (surveillance Jira), ou des tickets sont cochés dans « Mes tickets » :
   un lancement par ticket. `ticket` : { key, summary, context, status? }. */
function ticketChange(ticket, { statut = null, coche = false } = {}) {
  if (demoMode.isDemo() || !actif()) return [];
  const partis = [];
  const normal = (s) => String(s || '').trim().toLowerCase();
  for (const { p, d } of armes('declencheur.ticket')) {
    const vise = normal(d.params.statut);
    if (!coche && (!vise || normal(statut) !== vise)) continue;
    let perimetre = [];
    try { perimetre = depots.perimetreDepuis(d.params.depots || []); } catch { perimetre = []; }
    const tk = { key: String(ticket.key || '').toUpperCase(), summary: String(ticket.summary || ''), context: String(ticket.context || ticket.summary || ticket.key || '') };
    const id = partir(p, d, { par: 'ticket', sorties: { ticket: tk, perimetre }, entrees: { ticket: tk.key }, motif: tk.key });
    if (id) partis.push(id);
  }
  return partis;
}
/* Lancer un pipeline à déclencheur Ticket sur des tickets cochés : un lancement par ticket. */
function lancerSurTickets(uid, tickets) {
  const p = donnees.parUid(uid);
  if (!p) throw donnees.refus(t('pl.err.introuvable'), 404);
  const d = declencheurDe(p);
  if (!d || d.type !== 'declencheur.ticket') throw donnees.refus(t('pl.err.pas-declencheur-ticket'));
  let perimetre = [];
  try { perimetre = depots.perimetreDepuis(d.params.depots || []); } catch { perimetre = []; }
  /* Un ticket refusé (déjà en cours sur ce pipeline) n'arrête pas les suivants, et ceux déjà partis sont rendus
     avec lui. Aucun n'est parti : le premier refus remonte tel quel, avec son code. Le plafond du jour ne
     s'applique pas — c'est un geste de l'utilisateur, ticket par ticket, pas un déclenchement tout seul. */
  const runs = [];
  const refuses = [];
  let premier = null;
  for (const brut of tickets || []) {
    const tk = typeof brut === 'string' ? { key: brut } : brut;
    const ticket = { key: String(tk.key || '').toUpperCase(), summary: String(tk.summary || ''), context: String(tk.context || tk.summary || tk.key || '') };
    if (!ticket.key) continue;
    try { runs.push(actions.lancer(uid, { entrees: { ticket: ticket.key }, triggeredBy: 'ticket', sortiesExtra: { ticket, perimetre } })); } catch (e) {
      premier = premier || e;
      refuses.push({ key: ticket.key, erreur: e.message, code: e.code || null });
    }
  }
  if (!runs.length && premier) throw premier;
  return { runs, refuses };
}

/* ---------- Simuler, budget ---------- */

/* Ce que chaque nœud FERAIT, dans l'ordre du dessin, sans rien lancer : aucune ligne n'est créée. */
function simuler(definition, entrees = {}) {
  const g = modele.graphe(definition);
  const depart = g.declencheurs()[0];
  const ordre = [];
  const vus = new Set();
  const file = depart ? [depart.cle] : [];
  while (file.length) {
    const cle = file.shift();
    if (vus.has(cle)) continue;
    vus.add(cle);
    ordre.push(cle);
    for (const f of g.valides.filter((x) => x.de === cle && !x.inactive)) file.push(f.vers);
  }
  let saisie = {};
  let erreur = null;
  try { saisie = actions.normaliserEntrees(definition, entrees); } catch (e) { erreur = e.message; }
  const etapes = ordre.map((cle) => {
    const n = g.parCle.get(cle);
    const d = catalogue.declaration(n.type);
    const params = { ...(n.params || {}) };
    for (const c of d.champs) if (params[c.cle] === undefined && c.defaut !== undefined) params[c.cle] = c.defaut;
    const ecrit = !n.inactif && d.ecritDehors(params);
    const quoi = [];
    if (n.type === 'codage') quoi.push(t(params.mode === 'suite' ? 'pl.sim.codage-suite' : 'pl.sim.codage', { mr: t(`pl.choix.mr.${params.mr || 'non'}`) }));
    else if (n.type === 'verification') quoi.push(t('pl.sim.verification', { noms: (params.verificateurs || []).join(', ') || '—', cotes: t(`pl.choix.cotes.${params.cotes || 'base_puis_branche'}`) }));
    else if (params.variante) quoi.push(t('pl.sim.variante', { type: t(`pl.noeud.${n.type}.nom`), variante: t(`pl.choix.variante.${params.variante}`) }));
    else quoi.push(t(`pl.noeud.${n.type}.nom`));
    return { cle, nom: n.nom || cle, type: n.type, saute: !!n.inactif, ecrit_dehors: ecrit, fait: quoi.join(' · '), issues: d.issues.map((i) => i.cle) };
  });
  const perimetre = actions.sortiesDepart(definition, saisie).perimetre || [];
  return {
    etapes, erreur,
    depots: perimetre.map((p) => ({ projet: (depots.depot(p.repo_id) || {}).project || p.repo_id, base: p.base, head: p.head })),
    ecritures: etapes.filter((e) => e.ecrit_dehors).map((e) => e.cle),
    budget_jira: budgetJira(definition),
  };
}
/* Le budget Jira d'un pipeline : un appel par nœud Jira (deux pour un changement de statut). */
function budgetJira(definition) {
  let n = 0;
  for (const x of definition.noeuds || []) {
    const d = catalogue.declaration(x.type);
    if (d && typeof d.appels === 'function' && !x.inactif) n += d.appels(x.params || {});
  }
  return n;
}

async function tick(now = stock.horloge.maintenant()) {
  rafraichirAbonnements();
  if (!actif()) return [];   // coupés : pas d'horaire, rien qui attende son tour ne part
  const a = viderAttente(now);
  const b = await tickHoraires(now);
  return [...a, ...b];
}

module.exports = {
  declencheurDe, controlerActivation, recevoir, rafraichirAbonnements, desabonner, tickHoraires, viderAttente, ticketChange, lancerSurTickets,
  simuler, budgetJira, tick, journal, lireJournal, produitPar, perimetreDe,
};
