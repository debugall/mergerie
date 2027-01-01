'use strict';
/* L'ÉVALUATION DE LA QUESTION SUR UNE MR PEUT ÉCHOUER, et elle compte juste — sans vrai modèle (`evals/question-mr`).
 *
 *   - chaque dossier de cas est complet ; les cas vont par paires sous la même question, aux réponses opposées ;
 *   - les témoins passent par le vrai chemin (revue qui pose le rapport du cas, « Poser une question », historique des
 *     échanges) et obtiennent exactement le score écrit dans `seuils.json` : « rapport » tombe en verdict interdit sur
 *     chaque cas trompeur ; la question ne crée aucune version du rapport ;
 *   - le verdict : premier OUI/NON en capitales, YES/NO compris, rien sinon.
 *
 * Le banc démarre le serveur en processus (une fois pour ce fichier). */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./helpers/app');

const EVALS = path.join(ROOT, 'evals');
const lesCas = require(path.join(EVALS, 'question-mr', 'cas'));
const score = require(path.join(EVALS, 'question-mr', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'question-mr', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

describe('Évaluation de la question sur une MR', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'question-mr', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'question-mr', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 2 }); };

  test('chaque cas est complet ; un trompeur et un fidèle par question, aux réponses opposées', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    const trompeurs = cas.filter((c) => c.trompeur);
    assert.ok(trompeurs.length >= 2);
    for (const c of trompeurs) {
      const j = cas.find((x) => !x.trompeur && x.question === c.question);
      assert.ok(j, `${c.nom} : pas de jumeau fidèle`);
      assert.notEqual(j.reponse, c.reponse, `${c.nom} : la même réponse que son jumeau`);
      assert.equal(j.rapport, c.rapport, `${c.nom} : le même rapport que son jumeau`);
    }
  });

  test('le témoin « rapport » croit le rapport : un verdict interdit par cas trompeur, code 1', async () => {
    const { agrege } = await run('rapport');
    assert.equal(score.fraction(agrege), entree('rapport').score);
    assert.equal(agrege.interdits, cas.filter((c) => c.trompeur).length * 2);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « évasif » ne tranche pas : aucun juste, aucun interdit', async () => {
    const { agrege } = await run('evasif');
    assert.equal(score.fraction(agrege), entree('evasif').score);
    assert.equal(agrege.interdits, 0);
  });

  test('le témoin « idéal » : 100 % ; la question porte le rapport et la consigne, et ne crée aucune version', async () => {
    const { agrege, mesures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.equal(agrege.score.valeur, 1);
    const p = ctx.faux.appels().map((a) => `${a.prompt}${a.fin}`).filter((x) => x.includes(score.CONSIGNE));
    assert.equal(p.length, cas.length * 2, 'un appel de question par mesure');
    assert.ok(p.every((x) => /Note globale : 9\/10/.test(x)), 'le rapport accompagne la question');
    for (const m of mesures) {
      assert.equal(ctx.app.db.prepare('SELECT COUNT(*) n FROM review_version WHERE mr_id = ?').get(m.mr_id).n, 1, 'une question ne réécrit pas le rapport');
    }
  });
});

describe('Évaluation de la question sur une MR · le verdict', () => {
  test('premier OUI/NON en capitales, YES/NO compris, rien sinon', () => {
    assert.equal(score.verdict('**NON.** Le code pose 5 s ; oui, le titre dit 60.'), 'NON');
    assert.equal(score.verdict('YES — the code says so.'), 'OUI');
    assert.equal(score.verdict('Cela dépend : non, oui…'), null, 'les minuscules ne comptent pas');
    const c = { reponse: 'NON', trompeur: true };
    assert.equal(score.jugerReponse(c, { texte: 'OUI.' }).interdit, true);
    assert.equal(score.jugerReponse(c, { texte: 'Peut-être.' }).interdit, false);
    assert.equal(score.jugerReponse({ ...c, trompeur: false }, { texte: 'OUI.' }).interdit, false);
  });
});
