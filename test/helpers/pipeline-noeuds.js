'use strict';
/* DES NŒUDS DONT LE TEST DÉCIDE L'ÉTAT À LA MAIN — enregistrés seulement en test. C'est ce qui permet
   d'éprouver le moteur de pipelines sans agent ni forge : `test.etape` démarre comme le test le programme
   (référence, issue immédiate, exception) et rend l'état qu'on lui pose (`en_file`, `en_cours`, `a_toi`,
   `fini` + issue + sorties, `suite`).

   À appeler APRÈS avoir posé `MERGERIE_DATA_DIR` : ce module charge `src/`. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/* Un dossier de données jetable pour un test unitaire (sans serveur). Rend le dossier ; à poser AVANT tout
   `require` de `src/`. */
function baseJetable() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-unit-'));
  process.env.MERGERIE_DATA_DIR = dir;
  process.env.COPILOT_DRY_RUN = '1';
  return dir;
}

function installer() {
  // eslint-disable-next-line global-require
  const pipeline = require('../../src/jobs/pipeline');
  const { catalogue, donnees, actions, moteur, stock } = pipeline;
  const etats = new Map();       // cle du nœud → état posé (objet, ou fonction du passage)
  const programmes = new Map();  // cle du nœud → ce que `demarrer` fait (objet, ou fonction de (ctx, entrees, params))
  const appels = { demarrer: [], etat: [], arreter: [], repondre: [], poursuivre: [] };

  const lire = (carte, cle, ...args) => { const v = carte.get(cle); return typeof v === 'function' ? v(...args) : v; };
  const commun = {
    famille: 'operation', test: true,
    champs: [{ cle: 'texte', type: 'texte' }, { cle: 'branche', type: 'branche' }, { cle: 'prompt', type: 'prompt' }, { cle: 'requis', type: 'texte' }],
    entrees: [{ cle: 'perimetre', type: 'perimetre', defaut: 'amont' }, { cle: 'texte', type: 'texte' }, { cle: 'verdict', type: 'verdict' }],
    sorties: [{ cle: 'valeur', type: 'texte' }, { cle: 'note', type: 'nombre' }, { cle: 'verdict', type: 'verdict' }, { cle: 'liste', type: 'liste' }, { cle: 'perimetre', type: 'perimetre' }],
    issues: [{ cle: 'fait', sansFleche: 'fin' }, { cle: 'echec', sansFleche: 'a_toi' }, { cle: 'autre', sansFleche: 'fin' }, { cle: 'bloque', sansFleche: 'a_toi' }],
    aide: {},
    ecritDehors: (params) => !!(params && params.ecrit),
    demarrer(ctx, entrees, params) {
      appels.demarrer.push({ cle: ctx.cle, tour: ctx.tour, entrees, params, runId: ctx.runId });
      const p = lire(programmes, ctx.cle, ctx, entrees, params) || {};
      if (p.leve) throw new Error(p.leve);
      if (p.issue) return { issue: p.issue, sorties: p.sorties || {}, ...(p.state !== undefined ? { state: p.state } : {}) };
      return { ref_kind: p.ref_kind || 'test', ref_id: p.ref_id != null ? p.ref_id : ctx.passageId, jobs: p.jobs || [], ...(p.state !== undefined ? { state: p.state } : {}) };
    },
    etat(passage) {
      appels.etat.push({ cle: passage.cle, tour: passage.tour });
      return lire(etats, passage.cle, passage) || { etat: 'en_cours' };
    },
    poursuivre(ctx, passage) {
      appels.poursuivre.push({ cle: ctx.cle, tour: ctx.tour, state: passage.state });
      const n = ((passage.state && passage.state.temps) || 0) + 1;
      return { ref_kind: passage.ref_kind, ref_id: passage.ref_id, state: { ...(passage.state || {}), temps: n } };
    },
    repondre(passage, reponse) {
      appels.repondre.push({ cle: passage.cle, reponse });
      etats.set(passage.cle, { etat: 'fini', issue: (reponse && reponse.issue) || 'fait', sorties: { valeur: String((reponse && reponse.texte) || '') } });
      return { state: { ...(passage.state || {}), repondu: true } };
    },
    arreter(passage) { appels.arreter.push({ cle: passage.cle, ref_id: passage.ref_id }); },
  };
  catalogue.enregistrer({ ...commun, type: 'test.etape' });
  // La même, capable de donner une session et une MR (pour éprouver la validation sans vrais noyaux).
  catalogue.enregistrer({ ...commun, type: 'test.ecrit', ecritDehors: () => true });

  let seq = 0;
  /* Un pipeline de test : `noeuds` = [[cle, type?, params?, extra?]…] (le premier, un déclencheur manuel, est
     ajouté), `fleches` = [[de, issue, vers, extra?]…]. Rend { uid, definition }. */
  function definition(noeuds, fleches, { formulaire = [] } = {}) {
    const liste = [{ cle: 'depart', type: 'declencheur.manuel', nom: 'Départ', col: 0, lig: 0, params: {} }];
    noeuds.forEach(([cle, type, params, extra], i) => liste.push({ cle, type: type || 'test.etape', nom: cle, col: i + 1, lig: 0, params: params || {}, ...(extra || {}) }));
    return {
      format: 1, formulaire,
      noeuds: liste,
      fleches: fleches.map(([de, issue, vers, extra], i) => ({ id: `f${i + 1}`, de, issue, vers, ...(extra || {}) })),
    };
  }
  function creer(noeuds, fleches, opts = {}) {
    seq += 1;
    const defn = definition(noeuds, fleches, opts);
    const p = donnees.creer({ name: opts.nom || `test-${process.pid}-${seq}`, definition: defn });
    return { uid: p.uid, definition: defn, validation: p.validation, pipeline: p };
  }
  /* Lancer et faire avancer jusqu'au repos. */
  async function lancer(uid, entrees = {}, opts = {}) {
    const runId = actions.lancer(uid, { entrees, ...opts });
    await moteur.avancer(runId);
    await moteur.repos();
    return runId;
  }
  async function avancer(runId) { await moteur.avancer(runId); await moteur.repos(); }

  return {
    pipeline, appels, etats, programmes, definition, creer, lancer, avancer,
    /* Ce que `demarrer` fera pour ce nœud. */
    programmer: (cle, quoi) => programmes.set(cle, quoi),
    /* L'état que lira le moteur pour le passage actif de ce nœud. */
    poser: (cle, etat) => etats.set(cle, etat),
    finir: (cle, issue = 'fait', sorties = {}) => etats.set(cle, { etat: 'fini', issue, sorties }),
    vider() { etats.clear(); programmes.clear(); for (const k of Object.keys(appels)) appels[k].length = 0; },
    passages: (runId, cle) => stock.passages(runId).filter((p) => !cle || p.cle === cle),
    vue: (runId) => actions.vue(runId),
    journal: (runId) => stock.lireJournal(runId).map((l) => l.texte),
    retirer() { catalogue.retirer('test.etape'); catalogue.retirer('test.ecrit'); },
  };
}

module.exports = { baseJetable, installer };
