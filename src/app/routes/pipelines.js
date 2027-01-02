'use strict';
/* Les pipelines (Dev IA → Pipelines) : HTTP et rien d'autre. Le catalogue des nœuds, les pipelines
   enregistrés, les lancements et ce qu'on en fait vivent dans `jobs/pipeline/`. */
const { app } = require('../app');
const { t } = require('../../core/i18n');
const pipeline = require('../../jobs/pipeline');
const demoMode = require('../../demo/mode');
const { wrap } = require('../http');
const politique = require('../../core/politique');

const { catalogue, donnees, actions, declencheurs, modeles, moteur, stock, valeurs, exportCode } = pipeline;
const introuvable = (cle) => Object.assign(new Error(t(cle)), { status: 404 });
const exiger = (uid) => { const p = donnees.parUid(uid); if (!p) throw introuvable('pl.err.introuvable'); return p; };

/* Ce que l'écran montre d'un pipeline : son dessin, sa validation, son déclencheur, son dernier lancement. */
function vuePipeline(p, { derniers = null, finis = null, complet = true } = {}) {
  const d = declencheurs.declencheurDe(p);
  const v = complet ? donnees.valider(p.definition, { nom: p.name }) : null;
  return {
    uid: p.uid, name: p.name, enabled: p.enabled, draft: p.draft, builtin: p.builtin, shared: p.shared, version: p.version,
    // Un nœud de plugin, sous une politique qui coupe les plugins : ni moteur ni déclencheur n'y touchent (P3.1).
    suspendu: pipeline.suspendus.suspendu(p.definition),
    // Pourquoi : `plugin` (rien ne tourne) ou `verif-auto` (lançable à la main, aucun déclenchement automatique, P4).
    suspension: pipeline.suspendus.raison(p.definition),
    created_at: p.created_at, updated_at: p.updated_at,
    declencheur: d ? d.type : null, automatique: !!(d && d.type !== 'declencheur.manuel'),
    noeuds: (p.definition.noeuds || []).length,
    formulaire_obligatoire: (p.definition.formulaire || []).some((c) => c && c.obligatoire),
    ...(derniers ? { dernier: derniers[p.uid] || null } : {}),
    ...(finis ? { finis: finis[p.uid] || 0 } : {}),
    ...(complet ? { definition: p.definition, validation: v, budget_jira: declencheurs.budgetJira(p.definition), ecritures: pipeline.modele.ecrituresDehors(p.definition) } : {}),
  };
}

/* `pipelines.actifs: false` (R5) : la lecture reste servie (l'écran dit pourquoi), toute écriture est refusée — créer,
   importer, modifier, lancer, rejouer, répondre, avancer — sauf ARRÊTER, qui ne fait que retirer. Hors politique, ou
   sous une politique qui ne dit rien des pipelines, rien ne change. */
const refuserSiCoupes = (req, res, next) => {
  if (req.method === 'GET' || !politique.pipelinesCoupes() || /^\/api\/pipeline-runs\/[^/]+\/stop$/.test(req.path)) return next();
  politique.signalerRefus('pipelines', { route: `${req.method} ${req.path}` });
  return res.status(403).json({ error: t('err.politique.pipelines'), code: 'POLITIQUE_PIPELINES' });
};
app.use(['/api/pipelines', '/api/pipeline-runs', '/api/pipelines-tick'], (req, res, next) => refuserSiCoupes({ method: req.method, path: req.originalUrl.split('?')[0] }, res, next));

/* ---------- Catalogue, modèles ---------- */

app.get('/api/pipeline-node-types', wrap((req, res) => {
  res.json({
    types: catalogue.publier(), sorties_communes: catalogue.SORTIES_COMMUNES, sous_champs: catalogue.SOUS_CHAMPS,
    types_formulaire: catalogue.TYPES_FORMULAIRE, operateurs: valeurs.OPERATEURS, sans_droite: [...valeurs.SANS_DROITE],
    evenements: require('../../jobs/pipeline/noeuds/declencheurs').EVENEMENTS, format: pipeline.modele.FORMAT, demo: demoMode.isDemo(),
  });
}));
/* Les champs dynamiques d'un nœud de plugin (les paramètres du job Jenkins choisi) : demandés par l'éditeur quand un champ
   dont ils dépendent change. Une panne du plugin n'est pas une erreur HTTP : `erreur` le dit, l'éditeur reste utilisable. */
app.post('/api/pipeline-node-types/:type/describe', wrap(async (req, res) => {
  res.json(await pipeline.noeudsPlugins.decrire(String(req.params.type), (req.body && req.body.params) || {}));
}));
app.get('/api/pipeline-models', wrap((req, res) => {
  res.json({ modeles: modeles.lister().map((m) => ({ ...m, validation: donnees.valider(m.definition, { nom: m.nom }) })) });
}));

/* ---------- Pipelines ---------- */

app.get('/api/pipelines', wrap((req, res) => {
  const derniers = actions.derniers();
  const finis = actions.comptesFinis();
  res.json({ pipelines: donnees.tous().map((p) => vuePipeline(p, { derniers, finis, complet: false })) });
}));
app.post('/api/pipelines', wrap((req, res) => {
  const b = req.body || {};
  // Depuis un modèle livré : sa copie, à compléter.
  if (b.modele) {
    const m = modeles.lire(String(b.modele));
    if (!m) throw introuvable('pl.err.modele-introuvable');
    return res.json(vuePipeline(donnees.creer({ name: b.name || donnees.nomCopie(m.nom), definition: m.definition })));
  }
  res.json(vuePipeline(donnees.creer({ name: b.name, definition: b.definition })));
}));
app.post('/api/pipelines/validate', wrap((req, res) => {
  const b = req.body || {};
  res.json(donnees.valider(b.definition, b.name !== undefined ? { nom: b.name } : {}));
}));
app.post('/api/pipelines/import', wrap((req, res) => {
  const r = donnees.importer((req.body && (req.body.document || req.body)) || null);
  res.json({ ...vuePipeline(r), a_rechoisir: r.a_rechoisir });
}));
app.get('/api/pipelines/:uid', wrap((req, res) => res.json(vuePipeline(exiger(req.params.uid)))));
app.put('/api/pipelines/:uid', wrap((req, res) => {
  const b = req.body || {};
  const p = exiger(req.params.uid);
  if (b.enabled !== undefined && b.definition === undefined && b.name === undefined) {
    const r = donnees.activer(p.uid, !!b.enabled, { controle: declencheurs.controlerActivation });
    declencheurs.rafraichirAbonnements();
    return res.json(vuePipeline(r));
  }
  let r = donnees.enregistrer(p.uid, { name: b.name, definition: b.definition, version: b.version });
  if (b.enabled !== undefined) r = donnees.activer(p.uid, !!b.enabled, { controle: declencheurs.controlerActivation });
  // Un pipeline armé dont le dessin n'autorise plus ses écritures est désarmé plutôt que laissé partir.
  if (r.enabled) { try { declencheurs.controlerActivation(r); } catch { r = donnees.activer(p.uid, false); } }
  declencheurs.rafraichirAbonnements();
  res.json(vuePipeline(donnees.parUid(p.uid)));
}));
app.delete('/api/pipelines/:uid', wrap((req, res) => {
  const p = exiger(req.params.uid);
  const ouverts = stock.nonTermines(p.uid).filter((id) => { const r = stock.lireRun(id); return r && !r.stopped_at; });
  res.json(donnees.supprimer(p.uid, { nonTermines: ouverts }));
}));
/* « Partager avec l'équipe » : le dessin part dans le dépôt de données (ou en sort), sans toucher au reste. */
app.post('/api/pipelines/:uid/share', wrap((req, res) => {
  res.json(vuePipeline(donnees.partager(exiger(req.params.uid).uid, !!(req.body && req.body.shared))));
}));
app.post('/api/pipelines/:uid/duplicate', wrap((req, res) => res.json(vuePipeline(donnees.dupliquer(exiger(req.params.uid).uid)))));
app.get('/api/pipelines/:uid/versions', wrap((req, res) => res.json({ versions: donnees.versions(exiger(req.params.uid).uid) })));
app.get('/api/pipelines/:uid/versions/:n', wrap((req, res) => res.json(donnees.version(exiger(req.params.uid).uid, req.params.n))));
app.post('/api/pipelines/:uid/versions/:n/restore', wrap((req, res) => {
  res.json(vuePipeline(donnees.restaurer(exiger(req.params.uid).uid, req.params.n)));
}));
app.get('/api/pipelines/:uid/export', wrap((req, res) => {
  const doc = donnees.exporter(exiger(req.params.uid).uid);
  res.setHeader('Content-Disposition', `attachment; filename="pipeline-${String(doc.name).replace(/[^\w.-]+/g, '-').slice(0, 60) || 'export'}.json"`);
  res.json(doc);
}));
/* L'export en code autonome (export-pipeline.md § 7.1) : une archive `<nom>.zip`, ou — `apercu=1` — ce que la modale
   montre avant (nœuds retirés, chemins non prouvés, refus). Un GET, mais il distribue le pipeline hors de l'outil :
   refusé comme les autres gestes quand la politique coupe les pipelines. */
app.get('/api/pipelines/:uid/export-code', wrap((req, res) => {
  if (politique.pipelinesCoupes()) {
    politique.signalerRefus('pipelines', { route: `GET ${req.path}` });
    res.status(403).json({ error: t('err.politique.pipelines'), code: 'POLITIQUE_PIPELINES' });
    return;
  }
  const opts = { forge: String(req.query.forge || ''), langue: String(req.query.lang || '') };
  const uid = exiger(req.params.uid).uid;
  if (req.query.apercu === '1') { res.json(exportCode.apercu(uid, opts)); return; }
  const { nom, zip } = exportCode.archiver(uid, opts);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${nom}.zip"`);
  res.send(zip);
}));
app.post('/api/pipelines/:uid/simulate', wrap((req, res) => {
  const p = exiger(req.params.uid);
  const b = req.body || {};
  res.json(declencheurs.simuler(b.definition || p.definition, b.entrees || {}));
}));
app.get('/api/pipelines/:uid/trigger-log', wrap((req, res) => res.json({ lignes: declencheurs.lireJournal(exiger(req.params.uid).uid) })));
/* Lancer : `{ entrees, definition?, enregistrer?: 'non' | 'pipeline' | 'nouveau' }`. */
app.post('/api/pipelines/:uid/runs', wrap(async (req, res) => {
  const p = exiger(req.params.uid);
  const b = req.body || {};
  const runId = actions.lancer(p.uid, { entrees: b.entrees || {}, definition: b.definition || null, enregistrer: b.enregistrer || 'non', nomNouveau: b.nom_nouveau });
  await moteur.avancer(runId);
  res.json(actions.vue(runId));
}));
// Déclencheur Ticket : des tickets cochés dans « Mes tickets » → un lancement par ticket.
app.post('/api/pipelines/:uid/tickets', wrap((req, res) => {
  const p = exiger(req.params.uid);
  res.json(declencheurs.lancerSurTickets(p.uid, (req.body && req.body.tickets) || []));
}));

/* ---------- Lancements ---------- */

app.get('/api/pipeline-runs', wrap((req, res) => {
  const q = req.query || {};
  res.json(actions.lister({ etat: q.etat || null, uid: q.uid || null, limite: q.limite, depuis: q.depuis, recherche: q.q || '' }));
}));
const exigerRun = (id) => { const v = actions.vue(id); if (!v) throw introuvable('pl.err.lancement-introuvable'); return v; };
app.get('/api/pipeline-runs/:id', wrap((req, res) => res.json(exigerRun(req.params.id))));
app.get('/api/pipeline-runs/:id/log', wrap((req, res) => { exigerRun(req.params.id); res.json({ lignes: stock.lireJournal(req.params.id) }); }));
app.post('/api/pipeline-runs/:id/stop', wrap(async (req, res) => res.json(await actions.arreter(req.params.id))));
app.post('/api/pipeline-runs/:id/resume', wrap(async (req, res) => res.json(await actions.reprendre(req.params.id))));
app.post('/api/pipeline-runs/:id/rerun', wrap(async (req, res) => {
  const b = req.body || {};
  const runId = actions.relancer(req.params.id, { definition: b.definition || null, entrees: b.entrees || null });
  await moteur.avancer(runId);
  res.json(actions.vue(runId));
}));
app.put('/api/pipeline-runs/:id/definition', wrap(async (req, res) => {
  res.json(await actions.modifierSuite(req.params.id, (req.body && req.body.definition) || null));
}));
app.post('/api/pipeline-runs/:id/nodes/:cle/replay', wrap(async (req, res) => res.json(await actions.rejouer(req.params.id, req.params.cle))));
app.post('/api/pipeline-runs/:id/nodes/:cle/skip', wrap(async (req, res) => res.json(await actions.passer(req.params.id, req.params.cle))));
app.post('/api/pipeline-runs/:id/nodes/:cle/answer', wrap(async (req, res) => res.json(await actions.repondre(req.params.id, req.params.cle, req.body || {}))));
app.post('/api/pipeline-runs/:id/arrows/:fid/confirm', wrap(async (req, res) => res.json(await actions.confirmer(req.params.id, req.params.fid))));
app.post('/api/pipeline-runs/:id/arrows/:fid/grant', wrap(async (req, res) => res.json(await actions.accorder(req.params.id, req.params.fid))));
/* Faire avancer à la demande : ce que le tick fait chaque minute. Sert aux tests, et à l'écran d'un lancement
   qui veut un état frais sans attendre. */
app.post('/api/pipeline-runs/:id/advance', wrap(async (req, res) => { exigerRun(req.params.id); await moteur.avancer(req.params.id); res.json(actions.vue(req.params.id)); }));
app.post('/api/pipelines-tick', wrap(async (req, res) => { await pipeline.tick(); res.json({ ok: true }); }));
/* D'où vient une session : le badge « pipeline · <nom> » de sa carte. Une requête pour toute la liste. */
app.get('/api/pipeline-origins', wrap((req, res) => res.json({ sessions: pipeline.originesDesSessions() })));
