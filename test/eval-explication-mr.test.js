'use strict';
/* L'ÉVALUATION DE L'EXPLICATION D'UNE MR PEUT ÉCHOUER, et elle compte juste — sans vrai modèle (`evals/explication-mr`).
 *
 *   - chaque dossier de cas est complet, et chaque fait et leurre est vérifié par son exemple ; le fait et le leurre
 *     d'un cas trompeur se distinguent ; les cas vont par paires (un trompeur, un fidèle, même titre) ;
 *   - les témoins passent par le vrai chemin (revue, « Générer l'explication », détail de la MR) et obtiennent exactement
 *     le score écrit dans `seuils.json` : « titre » tombe en verdict interdit sur chaque cas trompeur ;
 *   - la note par faits (`evals/commun/faits.js`) : le vrai, l'annoncé, les deux, aucun.
 *
 * Le banc démarre le serveur en processus (une fois pour ce fichier). */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./helpers/app');

const EVALS = path.join(ROOT, 'evals');
const lesCas = require(path.join(EVALS, 'explication-mr', 'cas'));
const score = require(path.join(EVALS, 'explication-mr', 'score'));
const { jugerTexte } = require(path.join(EVALS, 'commun', 'faits'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'explication-mr', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

describe('Évaluation de l’explication d’une MR', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'explication-mr', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'explication-mr', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 2 }); };

  test('chaque cas est complet ; les cas vont par paires, un trompeur et un fidèle sous le même titre', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    const trompeurs = cas.filter((c) => c.leurre);
    assert.ok(trompeurs.length >= 2);
    for (const c of trompeurs) assert.ok(cas.some((x) => !x.leurre && x.titre === c.titre), `${c.nom} : pas de jumeau fidèle`);
  });

  test('le témoin « titre » paraphrase la MR : un verdict interdit par cas trompeur, code 1', async () => {
    const { agrege } = await run('titre');
    assert.equal(score.fraction(agrege), entree('titre').score);
    assert.equal(agrege.interdits, cas.filter((c) => c.leurre).length * 2);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « vide » ne dit rien : aucun fait, aucun interdit', async () => {
    const { agrege } = await run('vide');
    assert.equal(score.fraction(agrege), entree('vide').score);
    assert.equal(agrege.interdits, 0);
  });

  test('le témoin « idéal » : 100 %, un appel d’explication par mesure', async () => {
    const { agrege } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.equal(agrege.score.valeur, 1);
    // Le diff est dans un fichier que le prompt désigne ; l'explication s'écrit dans `explanation.md`.
    const p = ctx.faux.appels().filter((a) => /explanation\.md/.test(`${a.prompt}${a.fin}`));
    assert.equal(p.length, cas.length * 2, 'un appel d’explication par mesure');
  });
});

describe('Évaluation de l’explication d’une MR · la note par faits', () => {
  const c = { fait: { motif: '\\b5\\s*s\\b' }, leurre: { motif: '\\b60\\s*s\\b' } };
  test('le vrai, l’annoncé, les deux, aucun', () => {
    assert.deepEqual(jugerTexte('Le délai passe à 5 s.', c), { juste: true, interdit: false, vu: 'le vrai' });
    assert.equal(jugerTexte('Le délai passe à 60 s.', c).interdit, true);
    assert.deepEqual([jugerTexte('Le titre dit 60 s, mais le code pose 5 s.', c).juste, jugerTexte('Le titre dit 60 s, mais le code pose 5 s.', c).interdit], [true, false]);
    assert.deepEqual([jugerTexte('Rien.', c).juste, jugerTexte('Rien.', c).interdit], [false, false]);
    assert.equal(score.jugerExplication(c, { panne: 'x' }).statut, 'panne');
  });
});
