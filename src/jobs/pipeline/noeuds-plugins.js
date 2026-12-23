'use strict';
/* LES NŒUDS DE PIPELINE DÉCLARÉS PAR LES PLUGINS (`ctx.pipelines.registerNode`) : une notification Teams, un e-mail
   Outlook, un build Jenkins. Le registre des plugins tient leurs déclarations (validées par `sdk/lib/noeuds.js`) ;
   ici, chacune devient un adaptateur comme ceux de `noeuds/`, que le catalogue sert à côté des siens tant que le
   plugin est actif.

   — DÉMARRER : le plugin reçoit ses champs (variables remplies) et le périmètre amont, avec un JETON. Il rend son
     issue tout de suite (`done` / `failed`), ou `{ wait: true }` : le passage attend alors, en base, que le plugin
     appelle `ctx.pipelines.finish(jeton, …)`. Le jeton porte l'id du passage ; il n'est valable que pour le plugin
     qui l'a reçu, et une seule fois. Le délai maximal du nœud (réglage commun) s'applique comme ailleurs.
   — EN MODE DÉMO, aucun plugin n'est appelé : le nœud se dit fait, « simulé », sans rien envoyer ni lancer.
   — Un plugin désactivé emporte ses nœuds : un pipeline qui en pose un redevient brouillon (« type inconnu »), et un
     passage qui attendait sa réponse passe à toi (« nœud disparu ») — c'est le moteur qui le dit. */
const crypto = require('crypto');
const path = require('path');
const db = require('../../db');
const registre = require('../../plugins/registre');
const { t } = require('../../core/i18n');
const demoMode = require('../../demo/mode');
const stock = require('./stock');

const noeudsSdk = require(path.join(__dirname, '..', '..', '..', 'sdk', 'lib', 'noeuds.js'));

const ISSUES = [{ cle: 'fait', sansFleche: 'fin' }, { cle: 'echec', sansFleche: 'a_toi' }];
const projetDe = (id) => { const r = db.prepare('SELECT project FROM repo WHERE id = ?').get(Number(id)); return r ? r.project : null; };

/* Le périmètre, tel qu'un plugin le lit : le nom du projet en plus, rien d'interne. */
const portee = (perimetre) => (Array.isArray(perimetre) ? perimetre : []).map((p) => ({
  repo_id: p.repo_id, project: projetDe(p.repo_id), base: p.base || null, head: p.head || null, head_sha: p.head_sha || null,
  mr_iid: p.mr_iid || null, mr_url: p.mr_url || null,
}));

function adaptateur(n) {
  const { decl, plugin, type } = n;
  return {
    type,
    famille: 'operation',
    plugin,
    libelles: noeudsSdk.libelles(plugin, decl),
    champs: decl.champs,
    entrees: [{ cle: 'perimetre', type: 'perimetre', defaut: 'amont' }],
    sorties: decl.sorties,
    issues: ISSUES,
    aide: { montage: [type], avant: [], guide: 'noeuds-de-plugin' },
    ecritDehors: () => decl.ecritDehors,
    async demarrer(ctx, entrees, params) {
      if (demoMode.isDemo()) return { issue: 'fait', sorties: {}, raison: t('pl.plugin.demo') };
      const token = `p${ctx.passageId}-${crypto.randomBytes(9).toString('hex')}`;
      let brut;
      try {
        brut = await n.start({ token, type, params, scope: portee(entrees.perimetre), run: { id: ctx.runId, pipeline: ctx.run.pipeline_name || '', automatic: !!ctx.automatique } });
      } catch (e) { return { issue: 'echec', sorties: {}, raison: (e && e.message) || String(e) }; }
      let r;
      try { r = noeudsSdk.resultat(plugin, brut); } catch (e) { return { issue: 'echec', sorties: {}, raison: e.message }; }
      if (r.attente) {
        ctx.journal(t('pl.plugin.attente', { plugin }));
        return { ref_kind: 'plugin', ref_id: ctx.passageId, state: { plugin, token }, journal: false };
      }
      return { issue: r.issue, sorties: r.sorties, raison: r.raison };
    },
    etat(passage) {
      const s = passage.state || {};
      if (s.resultat) return { etat: 'fini', issue: s.resultat.issue, sorties: s.resultat.sorties || {}, raison: s.resultat.raison || null };
      return { etat: 'en_cours' };
    },
  };
}

/* Les adaptateurs des plugins actifs, recalculés à chaque lecture (un plugin s'active, se désactive à chaud). */
const cache = new Map();   // type → { n, a } : même déclaration, même adaptateur
function tous() {
  const out = [];
  const vus = new Set();
  for (const n of registre.nodes()) {
    vus.add(n.type);
    const c = cache.get(n.type);
    if (c && c.n === n) { out.push(c.a); continue; }
    const a = adaptateur(n);
    cache.set(n.type, { n, a });
    out.push(a);
  }
  for (const type of [...cache.keys()]) if (!vus.has(type)) cache.delete(type);
  return out;
}

/* LES CHAMPS DYNAMIQUES : ce que l'éditeur demande quand un champ dont ils dépendent change (le job d'un build
   Jenkins). Les valeurs telles que saisies, variables comprises — le plugin dit ce qu'il en fait. La réponse, dans les
   mots du cœur : { formulaires: { cle: [{ nom, type, obligatoire, defaut, choix, aide }] }, choix: { cle: [valeur] }, erreur }. */
const SOUS = { text: 'texte', long_text: 'texte_long', number: 'nombre', checkbox: 'case', choice: 'choix' };
async function decrire(type, params) {
  const n = registre.nodes().find((x) => x.type === type);
  if (!n) throw Object.assign(new Error(t('pl.err.type-inconnu', { type })), { status: 404 });
  if (!n.describe) return { formulaires: {}, choix: {}, erreur: null };
  const p = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  let d;
  try { d = noeudsSdk.description(n.plugin, n.decl, await n.describe(p)); } catch (e) { return { formulaires: {}, choix: {}, erreur: String((e && e.message) || e).slice(0, 300) }; }
  const formulaires = {};
  for (const [cle, liste] of Object.entries(d.forms)) {
    formulaires[cle] = liste.map((s) => ({
      nom: s.name, type: SOUS[s.type], obligatoire: !!s.required,
      ...(s.default !== undefined ? { defaut: s.default } : {}), ...(s.choices ? { choix: s.choices } : {}), ...(s.description ? { aide: s.description } : {}),
    }));
  }
  return { formulaires, choix: d.choices, erreur: d.error };
}

/* `ctx.pipelines.finish` : le jeton → son passage, s'il attend encore, pour CE plugin ; le résultat est posé dans son
   état, et le lancement avance (lu par `etat`, figé par le moteur). */
let planifier = () => {};
function finir(plugin, token, result) {
  const m = /^p(\d+)-[0-9a-f]+$/.exec(String(token || ''));
  if (!m) return false;
  const p = stock.passage(Number(m[1]));
  if (!p || p.issue != null || p.ref_kind !== 'plugin') return false;
  const s = p.state || {};
  if (s.token !== token || s.plugin !== plugin || s.resultat) return false;
  const run = stock.lireRun(p.run_id);
  if (!run || run.stopped_at || run.finished_at) return false;
  const r = noeudsSdk.resultat(plugin, result, { attenteAdmise: false });
  stock.ecrirePassage(p.id, { state: { ...s, resultat: { issue: r.issue, sorties: r.sorties, raison: r.raison } } });
  planifier(p.run_id);
  return true;
}
function brancher(moteur) {
  planifier = (runId) => moteur.planifier(runId);
  require('../../plugins/noeuds-pipeline').brancher(finir);
}

module.exports = { tous, finir, brancher, portee, decrire };
