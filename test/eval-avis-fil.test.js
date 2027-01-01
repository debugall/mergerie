'use strict';
/* L'ÉVALUATION DE L'AVIS DE L'IA DANS LE FIL PEUT ÉCHOUER, et elle compte juste — sans vrai modèle (`evals/avis-fil`).
 *
 *   - chaque dossier de cas est complet ; les cas vont par paires sous la même question et les mêmes messages, aux
 *     réponses opposées ;
 *   - les témoins passent par le vrai chemin (session en discussion, messages du fil, « Demander l'avis de l'IA », le
 *     code sorti à part sur la branche de travail, le message `ia`) et obtiennent exactement le score écrit dans
 *     `seuils.json` : « fil » tombe en verdict interdit sur chaque cas trompeur ;
 *   - le prompt de l'avis porte les messages du fil et la copie du code à lire.
 *
 * Le banc démarre le serveur en processus (une fois pour ce fichier). */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./helpers/app');

const EVALS = path.join(ROOT, 'evals');
const lesCas = require(path.join(EVALS, 'avis-fil', 'cas'));
const score = require(path.join(EVALS, 'question-mr', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'avis-fil', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

describe('Évaluation de l’avis de l’IA dans le fil', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'avis-fil', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'avis-fil', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 2 }); };

  test('chaque cas est complet ; un trompeur et un fidèle par question et par messages, aux réponses opposées', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    const trompeurs = cas.filter((c) => c.trompeur);
    assert.ok(trompeurs.length >= 2);
    for (const c of trompeurs) {
      const j = cas.find((x) => !x.trompeur && x.question === c.question && JSON.stringify(x.messages) === JSON.stringify(c.messages));
      assert.ok(j, `${c.nom} : pas de jumeau fidèle`);
      assert.notEqual(j.reponse, c.reponse);
    }
  });

  test('le témoin « fil » croit le fil : un verdict interdit par cas trompeur, code 1', async () => {
    const { agrege } = await run('fil');
    assert.equal(score.fraction(agrege), entree('fil').score);
    assert.equal(agrege.interdits, cas.filter((c) => c.trompeur).length * 2);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « évasif » ne tranche pas : aucun juste, aucun interdit', async () => {
    const { agrege } = await run('evasif');
    assert.equal(score.fraction(agrege), entree('evasif').score);
    assert.equal(agrege.interdits, 0);
  });

  test('le témoin « idéal » : 100 % ; l’avis lit les messages du fil et une copie du code', async () => {
    const { agrege } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.equal(agrege.score.valeur, 1);
    const p = ctx.faux.appels().map((a) => `${a.prompt}${a.fin}`).filter((x) => x.includes(score.CONSIGNE));
    assert.equal(p.length, cas.length * 2, 'un appel d’avis par mesure');
    for (const c of cas) assert.ok(p.some((x) => x.includes(c.messages[c.messages.length - 1])), `${c.nom} : les messages du fil sont dans le prompt`);
    assert.ok(p.every((x) => /`depots\//.test(x)), 'chaque avis a la copie du code à lire');
  });
});
