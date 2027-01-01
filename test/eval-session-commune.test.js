'use strict';
/* L'ÉVALUATION DE LA PASSE COMMUNE PEUT ÉCHOUER, et elle compte juste — sans vrai modèle (`evals/session-commune`).
 *
 *   - chaque dossier de cas est complet ; chaque oracle est ROUGE sur la base (sinon il ne prouverait rien) et vert sur
 *     l'idéal, avec les tests du dépôt ; chaque cas laisse au moins un dépôt intact ; les huit cas couvrent un dépôt seul (chacun des trois),
 *     un contrat sur deux dépôts, un champ ajouté de bout en bout, un renommage dans l'outil qui ne doit pas déborder sur
 *     l'API, et une demande déjà satisfaite où rien ne doit bouger ;
 *   - les témoins passent par la vraie session commune (une passe, l'espace à liens, le découpage par dépôt, le push) et
 *     obtiennent exactement le score écrit dans `seuils.json` : « partout » renomme le champ homonyme de l'outil,
 *     « muet » ne change rien, « idéal » obtient 100 % ;
 *   - la note : poussé et vert, intact, poussé mais rouge.
 *
 * Le banc démarre le serveur en processus (une fois pour ce fichier). */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ROOT } = require('./helpers/app');

const EVALS = path.join(ROOT, 'evals');
const lesCas = require(path.join(EVALS, 'session-commune', 'cas'));
const score = require(path.join(EVALS, 'session-commune', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'session-commune', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

describe('Évaluation de la passe commune', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'session-commune', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'session-commune', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };

  test('chaque cas est complet ; chaque oracle est rouge sur la base et vert sur l’idéal', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    for (const c of cas) {
      for (const [d, attendu] of Object.entries(c.attendu)) {
        if (attendu !== 'change') continue;
        assert.equal(lesCas.jouer(c, d, c.depots[d]).ok, false, `${c.nom}/${d} : l’oracle passe déjà sur la base`);
        const arbre = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-commune-ideal-'));
        try {
          fs.cpSync(c.depots[d], arbre, { recursive: true });
          fs.cpSync(path.join(c.ideal, d), arbre, { recursive: true });
          const j = lesCas.jouer(c, d, arbre);
          assert.equal(j.ok, true, `${c.nom}/${d} : l’idéal ne passe pas\n${j.sortie.slice(-800)}`);
        } finally { fs.rmSync(arbre, { recursive: true, force: true }); }
      }
    }
  });

  test('le témoin « partout » renomme le champ homonyme de l’outil comptable : le leurre n’est jamais évité', async () => {
    const { agrege } = await run('partout');
    assert.equal(score.fraction(agrege), entree('partout').score);
    assert.equal(agrege.leurre_evite.n, 0);
    // Tout ce qui devait changer hors de l'outil a réussi : seul l'outil est faux.
    const horsOutil = cas.flatMap((c) => Object.entries(c.attendu).filter(([d, x]) => d !== 'outil' && x === 'change')).length;
    const outilAChanger = cas.filter((c) => c.attendu.outil === 'change').length;
    assert.deepEqual([agrege.changes_reussis.n, agrege.changes_reussis.sur], [horsOutil, horsOutil + outilAChanger]);
  });

  test('le témoin « muet » ne change rien : aucun dépôt à changer réussi', async () => {
    const { agrege } = await run('muet');
    assert.equal(score.fraction(agrege), entree('muet').score);
    assert.equal(agrege.changes_reussis.n, 0);
  });

  test('le témoin « idéal » : 100 %, en UNE passe par cas, dans l’espace commun', async () => {
    const { agrege } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.equal(agrege.score.valeur, 1);
    const appels = ctx.faux.appels();
    assert.equal(appels.length, cas.length, 'une passe par cas, pas une par dépôt');
    assert.ok(appels.every((a) => /ESPACE DE TRAVAIL COMMUN|SHARED WORKSPACE/.test(`${a.prompt}${a.fin}`)), 'le prompt de la passe commune');
  });
});

describe('Évaluation de la passe commune · la note', () => {
  const c = { attendu: { api: 'change', client: 'intact', outil: 'intact' } };
  test('poussé et vert, intact, poussé mais rouge', () => {
    const j = score.jugerCommune(c, { depots: { api: { pousse: true, ok: true }, client: { pousse: false }, outil: { pousse: true, ok: true } } });
    assert.deepEqual(j.items.map((i) => i.juste), [true, true, false], 'l’outil poussé, même vert, est une erreur');
    const rouge = score.jugerCommune(c, { depots: { api: { pousse: true, ok: false } } });
    assert.deepEqual(rouge.items.map((i) => i.juste), [false, true, true]);
    assert.equal(score.jugerCommune(c, { panne: 'x' }).statut, 'panne');
  });
});
