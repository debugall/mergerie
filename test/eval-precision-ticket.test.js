'use strict';
/* L'ÉVALUATION DE LA PRÉCISION TECHNIQUE D'UN TICKET PEUT ÉCHOUER, et elle compte juste — sans vrai modèle
 * (`evals/precision-ticket`).
 *
 *   - chaque dossier de cas est complet ; chaque fait est vérifié par son exemple, et le ticket ne le dit pas déjà ;
 *   - les témoins passent par le vrai chemin (faux Jira, « Analyser », session d'exploration, bloc SPEC extrait) et
 *     obtiennent exactement le score écrit dans `seuils.json` ; l'analyse ne pose pas de questions et lit le ticket ;
 *   - la note : un item par fait.
 *
 * Le banc démarre le serveur en processus (une fois pour ce fichier). */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./helpers/app');

const EVALS = path.join(ROOT, 'evals');
const lesCas = require(path.join(EVALS, 'precision-ticket', 'cas'));
const score = require(path.join(EVALS, 'precision-ticket', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'precision-ticket', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

describe('Évaluation de la précision technique d’un ticket', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'precision-ticket', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'precision-ticket', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };

  test('chaque cas est complet ; aucun fait n’est déjà dans le ticket', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    for (const c of cas) assert.ok(c.faits.some((f) => f.id === 'fichier'), `${c.nom} : le fichier à toucher`);
  });

  test('le témoin « ticket » reformule le ticket : aucun fait', async () => {
    const { agrege } = await run('ticket');
    assert.equal(score.fraction(agrege), entree('ticket').score);
    assert.equal(agrege.non_mesures.n, 0, 'la proposition est bien extraite');
  });

  test('le témoin « partiel » nomme les fichiers, pas ce que le code établit', async () => {
    const { agrege } = await run('partiel');
    assert.equal(score.fraction(agrege), entree('partiel').score);
    assert.equal(agrege.fichiers.n, agrege.fichiers.sur);
    assert.equal(agrege.faits_du_code.n, 0);
  });

  test('le témoin « idéal » : 100 %, une exploration sans questions qui porte le ticket', async () => {
    const { agrege } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.equal(agrege.score.valeur, 1);
    const p = ctx.faux.appels().map((a) => `${a.prompt}${a.fin}`);
    for (const c of cas) assert.ok(p.some((x) => x.includes(c.ticket.summary)), `${c.nom} : le ticket est dans le prompt`);
    assert.ok(ctx.faux.appels().every((a) => a.genre === 'code'), 'aucun appel de questions au développeur');
  });
});

describe('Évaluation de la précision technique · la note', () => {
  test('un item par fait', () => {
    const c = { faits: [{ id: 'fichier', motif: 'a\\.js' }, { id: 'x', motif: 'déjà' }] };
    assert.deepEqual(score.jugerSpec(c, { texte: 'Voir a.js.' }).items.map((i) => i.juste), [true, false]);
    assert.equal(score.jugerSpec(c, { panne: 'x' }).statut, 'panne');
  });
});
