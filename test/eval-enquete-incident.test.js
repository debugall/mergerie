'use strict';
/* L'ÉVALUATION DE L'ENQUÊTEUR D'INCIDENT PEUT ÉCHOUER, et elle compte juste — sans vrai modèle
 * (`evals/enquete-incident`).
 *
 *   - chaque dossier de cas est complet : le dépôt, le fichier et la cause, aucun déjà dans la question, et le fait
 *     « dépôt » ne vise qu'un dépôt du banc ;
 *   - les témoins passent par le vrai chemin (agent livré `investigator`, « Lancer », exploration de tous les dépôts) et
 *     obtiennent exactement le score écrit dans `seuils.json` — « trace » aucun : la note lit la réponse de l'agent, pas
 *     l'en-tête du rapport qui liste tous les dépôts ;
 *   - le prompt est celui du profil, avec la question et le sous-agent `chercheur`.
 *
 * Le banc démarre le serveur en processus (une fois pour ce fichier). */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./helpers/app');

const EVALS = path.join(ROOT, 'evals');
const lesCas = require(path.join(EVALS, 'enquete-incident', 'cas'));
const score = require(path.join(EVALS, 'enquete-incident', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'enquete-incident', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

describe('Évaluation de l’Enquêteur d’incident', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'enquete-incident', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'enquete-incident', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };

  test('chaque cas est complet ; chaque dépôt du banc est visé par un cas', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    const vises = cas.map((c) => lesCas.NOMS_DEPOTS().find((d) => new RegExp(c.faits.find((f) => f.id === 'depot').motif, 'i').test(d)));
    assert.deepEqual([...new Set(vises)].sort(), lesCas.NOMS_DEPOTS().sort());
  });

  test('le témoin « trace » reformule la question : aucun fait, même si le rapport liste tous les dépôts', async () => {
    const { agrege, mesures } = await run('trace');
    assert.equal(score.fraction(agrege), entree('trace').score);
    const md = (await ctx.app.api('GET', `/api/tasks/${mesures[0].task_id}/md`)).body.md;
    assert.ok(lesCas.NOMS_DEPOTS().every((d) => md.includes(`incident/${d}`)), 'l’en-tête du rapport nomme chaque dépôt');
  });

  test('le témoin « lieu » : le dépôt et le fichier, jamais la cause', async () => {
    const { agrege } = await run('lieu');
    assert.equal(score.fraction(agrege), entree('lieu').score);
    assert.equal(agrege.causes.n, 0);
  });

  test('le témoin « idéal » : 100 %, par le prompt du profil livré avec son sous-agent', async () => {
    const { agrege } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.equal(agrege.score.valeur, 1);
    const appels = ctx.faux.appels();
    assert.equal(appels.length, cas.length);
    for (const c of cas) assert.ok(appels.some((a) => `${a.prompt}${a.fin}`.includes(c.question.split('\n')[0])), `${c.nom} : la question est dans le prompt`);
    assert.ok(appels.every((a) => /chercheur/.test(`${a.prompt}${a.fin}`)), 'le sous-agent du profil est nommé');
  });
});
