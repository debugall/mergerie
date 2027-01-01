'use strict';
/* LA REVIEW D'UNE MR DONT UN PROJET LIÉ DÉPEND, et son évaluation compte juste — sans vrai modèle (`evals/revue-liee`,
 * `src/review/reviewer.js`, `src/git/resolution.js`, `src/review/controle-constats.js`).
 *
 *   - chaque cas est complet ; chaque impact a son jumeau compatible ;
 *   - le projet lié est monté, et la consigne demande d'écrire l'impact sur la ligne du diff en nommant le projet ;
 *   - les témoins passent par la vraie review et obtiennent exactement le score de `seuils.json` : « aucun » laisse
 *     passer chaque impact, « lie » l'écrit côté portail — gardé hors diff dans le rapport, JAMAIS suivi —, « idéal »
 *     l'écrit sur le contrat et obtient 100 % ;
 *   - régression : un constat cité dans le dossier monté du projet lié était jeté à la lecture (le dossier d'échange
 *     interne), puis réfuté d'office par le contrôle mécanique (« fichier absent ») ; il reste maintenant, contrôlé
 *     dans le projet lié, hors de la liste suivie.
 *
 * Le banc démarre le serveur en processus (une fois pour ce fichier). */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./helpers/app');

const EVALS = path.join(ROOT, 'evals');
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'revue-liee', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

describe('Évaluation de la review avec un projet lié', () => {
  let ctx; let banc; let evaluer; let cas; let fermer; let lesCas; let score;

  before(async () => {
    banc = require(path.join(EVALS, 'revue-liee', 'banc'));
    lesCas = require(path.join(EVALS, 'revue-liee', 'cas'));
    score = require(path.join(EVALS, 'revue-liee', 'score'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'revue-liee', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario, liste = cas) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas: liste, repetitions: 1 }); };

  test('chaque cas est complet, chaque impact a son jumeau compatible, le portail lié passe ses propres zones', () => {
    assert.ok(cas.length >= 8);
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom), [], c.nom);
    for (const c of cas.filter((x) => x.defauts.length)) {
      assert.ok(cas.some((x) => x.nom === `${c.nom}-jumeau` && !x.defauts.length), c.nom);
      assert.deepEqual(c.defauts[0].zones.map((z) => z.cote).sort(), ['lie', 'mr'], c.nom);
    }
    assert.deepEqual(score.situer('ai-dev-tools-internal/linked/eval__p/src/a.js'), { cote: 'lie', file: 'src/a.js' });
    assert.deepEqual(score.situer('./src/api.js'), { cote: 'mr', file: 'src/api.js' });
  });

  test('le témoin « aucun » : chaque impact laissé passer est un verdict interdit', async () => {
    const { agrege } = await run('aucun');
    assert.equal(score.fraction(agrege), entree('aucun').score);
    assert.deepEqual([agrege.rappel.n, agrege.propres.n, agrege.interdits], [0, 4, 4]);
  });

  test('le témoin « lie » : l’impact cité côté portail est gardé et contrôlé dans le projet lié, hors de la liste suivie', async () => {
    const { agrege, mesures } = await run('lie');
    assert.equal(score.fraction(agrege), entree('lie').score);
    assert.deepEqual([agrege.rappel.n, agrege.rapportSeul.n, agrege.interdits], [0, 4, 4]);
    for (const m of mesures.filter((x) => x.jugement.items[0].id !== 'propre')) {
      assert.equal(m.constats.filter((f) => /linked\//.test(f.file)).length, 0, `${m.cas} : un constat côté portail est entré dans la liste suivie`);
      const d = m.dehors.find((f) => /linked\//.test(f.file));
      assert.ok(d, `${m.cas} : le constat côté portail a été jeté`);
      assert.notEqual(d.verdict, 'refuted', `${m.cas} : réfuté d'office alors que le fichier existe dans le projet lié`);
    }
  });

  test('le témoin « idéal » : 100 % ; le portail est monté et la consigne demande l’impact sur la ligne du diff', async () => {
    const { agrege } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.equal(agrege.score.valeur, 1);
    const p = ctx.faux.appels().filter((a) => a.genre === 'review').map((a) => `${a.prompt}${a.fin}`);
    // Une passe de review par cas (la révision après contrôle ne répète pas le contexte).
    const passes = p.filter((x) => /ai-dev-tools-internal\/linked\/[^`\s]+-portail/.test(x));
    assert.equal(passes.length, cas.length, 'le projet lié n’est pas monté dans chaque passe');
    for (const x of passes) assert.match(x, /la ligne du diff qui le provoque|diff line that causes it/);
  });
});
