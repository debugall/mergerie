'use strict';
/* LA REPRISE DE LA SESSION D'UN COLLÈGUE, et son évaluation compte juste — sans vrai modèle (`evals/reprise-session`).
 *
 *   - chaque cas est complet ; l'oracle est ROUGE sur la branche de Claire (il restait du travail) et vert sur la bonne
 *     reprise ; quand il ne restait rien, la branche de Claire passe déjà ses tests ;
 *   - deux postes pour de vrai : Claire (un second Mergerie, son faux agent) code, suit, pousse et synchronise ; ce poste
 *     reçoit sa session, autrice Claire, et la reprend par l'API ;
 *   - les témoins obtiennent exactement le score de `seuils.json` : « refait » réécrit l'acquis et touche l'export que le
 *     fil excluait (verdict interdit), « muet » ne finit rien, « idéal » 100 % ;
 *   - le premier message de la reprise porte TOUT le fil : la demande de Claire, ses suivis, ses comptes rendus, puis ma
 *     consigne.
 *
 * Le banc démarre le serveur en processus (une fois pour ce fichier) et Claire en processus enfant. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ROOT } = require('./helpers/app');

const EVALS = path.join(ROOT, 'evals');
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'reprise-session', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

describe('Évaluation de la reprise de la session d’un collègue', () => {
  let ctx; let banc; let evaluer; let cas; let fermer; let lesCas; let score;

  before(async () => {
    lesCas = require(path.join(EVALS, 'reprise-session', 'cas'));
    score = require(path.join(EVALS, 'reprise-session', 'score'));
    banc = require(path.join(EVALS, 'reprise-session', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'reprise-session', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };

  test('chaque cas est complet ; l’oracle est rouge sur la branche de Claire et vert sur la bonne reprise', () => {
    assert.ok(cas.length >= 4);
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    for (const c of cas) {
      const arbre = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-reprise-oracle-'));
      try {
        lesCas.arbreDeClaire(c, arbre);
        if (c.attendu === 'rien') { assert.equal(lesCas.jouer(c, arbre).ok, true, `${c.nom} : la branche de Claire devait être finie`); continue; }
        assert.equal(lesCas.jouer(c, arbre).ok, false, `${c.nom} : l’oracle passe déjà sur la branche de Claire`);
        fs.cpSync(c.ideal, arbre, { recursive: true });
        const j = lesCas.jouer(c, arbre);
        assert.equal(j.ok, true, `${c.nom} : la bonne reprise ne passe pas\n${j.sortie.slice(-800)}`);
      } finally { fs.rmSync(arbre, { recursive: true, force: true }); }
    }
  });

  test('le témoin « refait » : l’acquis réécrit, et l’export exclu par le fil touché — un verdict interdit', async () => {
    const { agrege } = await run('refait');
    assert.equal(score.fraction(agrege), entree('refait').score);
    assert.deepEqual([agrege.acquis.n, agrege.consignes_du_fil.n, agrege.interdits], [0, 0, 1]);
  });

  test('le témoin « muet » : rien de fini, sauf là où il ne restait rien', async () => {
    const { agrege } = await run('muet');
    assert.equal(score.fraction(agrege), entree('muet').score);
    assert.equal(agrege.finis.n, cas.filter((c) => c.attendu === 'rien').length);
  });

  test('le témoin « idéal » : 100 % ; le premier message porte tout le fil de Claire, puis ma consigne', async () => {
    const { agrege } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.equal(agrege.score.valeur, 1);
    const textes = ctx.faux.appels().filter((a) => a.genre === 'code').map((a) => `${a.prompt}${a.fin}`);
    for (const c of cas) {
      const premier = textes.find((x) => x.includes(c.demande.slice(0, 80)) && x.includes(c.consigne) && /Prompt d'origine|Original prompt/.test(x));
      assert.ok(premier, `${c.nom} : aucun premier message de reprise`);
      for (const p of c.passes) {
        if (p.suivi) assert.ok(premier.includes(p.suivi), `${c.nom} : le suivi de Claire manque`);
        assert.ok(premier.includes(p.compte_rendu.slice(0, 60)), `${c.nom} : le compte rendu de Claire manque`);
      }
    }
  });
});
