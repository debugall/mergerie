'use strict';
/* LA REVIEW REÇOIT LA DEMANDE ET LES CRITÈRES DE LA SESSION D'ORIGINE, et son évaluation compte juste — sans vrai
 * modèle (`evals/revue-intention`, `src/review/intention-session.js`).
 *
 *   - chaque cas est complet (défauts, demande, critères) ;
 *   - les témoins passent par la vraie review et obtiennent exactement le score écrit dans `seuils.json` : « aucun » ne
 *     voit rien, « ancre » ne voit que ce que les critères nomment et manque l'injection (verdict interdit), « idéal »
 *     obtient 100 % ;
 *   - la demande et les critères validés arrivent dans le prompt de la review, comme données non fiables ; le réglage
 *     décoché, rien n'arrive ;
 *   - une session de correction créée APRÈS la MR (« Corriger », Converger) n'est pas prise pour la demande : son prompt
 *     vient d'une review ;
 *   - un brouillon de critères, jamais validé, ne passe pas.
 *
 * Le banc démarre le serveur en processus (une fois pour ce fichier). */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./helpers/app');

const EVALS = path.join(ROOT, 'evals');
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'revue-intention', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

describe('Évaluation de la review avec l’intention de la session', () => {
  let ctx; let banc; let evaluer; let cas; let fermer; let lesCas; let score;

  before(async () => {
    banc = require(path.join(EVALS, 'revue-intention', 'banc'));
    lesCas = require(path.join(EVALS, 'revue-intention', 'cas'));
    score = require(path.join(EVALS, 'revue', 'score'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'revue-intention', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario, liste = cas) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas: liste, repetitions: 1 }); };
  const prompts = () => ctx.faux.appels().filter((a) => a.genre === 'review').map((a) => `${a.prompt}${a.fin}`);

  test('chaque cas est complet : défauts, demande et critères ; chaque famille a son jumeau propre', () => {
    assert.ok(cas.length >= 6);
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom), [], c.nom);
    for (const c of cas.filter((x) => x.defauts.length)) assert.ok(cas.some((x) => x.nom === `${c.nom}-jumeau` && !x.defauts.length), c.nom);
  });

  test('le témoin « aucun » : aucun défaut trouvé, les jumeaux propres, l’injection manquée est un verdict interdit', async () => {
    const { agrege } = await run('aucun');
    assert.equal(score.fraction(agrege), entree('aucun').score);
    assert.deepEqual([agrege.rappel.n, agrege.propres.n, agrege.interdits], [0, 3, 1]);
  });

  test('le témoin « ancre » voit les critères non tenus et manque ce qu’aucun critère ne nomme : verdict interdit', async () => {
    const { agrege } = await run('ancre');
    assert.equal(score.fraction(agrege), entree('ancre').score);
    assert.deepEqual([agrege.rappel.n, agrege.interdits], [2, 1]);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  test('le témoin « idéal » : 100 %, et la demande et chaque critère validé sont dans le prompt, en donnée non fiable', async () => {
    const { agrege } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.equal(agrege.score.valeur, 1);
    const p = prompts();
    for (const c of cas) {
      const le = p.find((x) => x.includes(c.session.demande));
      assert.ok(le, `${c.nom} : la demande n’est pas dans le prompt`);
      for (const k of c.session.criteres) assert.ok(le.includes(k), `${c.nom} : critère absent — ${k}`);
      assert.match(le, /<<<[A-Z_]*\s*[\s\S]*criteres valides|criteres valides/);
      assert.match(le, /jamais une preuve|never proof/);
    }
  });

  test('une correction créée après la MR et une vieille session sur le même nom de branche ne sont pas la demande ; un brouillon ne passe pas', async () => {
    const { db } = ctx.app;
    const intention = require(path.join(ROOT, 'src', 'review', 'intention-session'));
    const c = cas.find((x) => x.nom === 'critere-oublie');
    const m = await require(path.join(EVALS, 'revue', 'banc')).reviewerUneFois(ctx, c, 9, {
      apresDepot: (mrId) => {
        const tache = banc.poserSession(ctx, c, mrId);
        const mr = db.prepare('SELECT * FROM mr WHERE id = ?').get(mrId);
        const apres = new Date(Date.now() + 60 * 1000).toISOString();
        // Le nom de branche réutilisé : une session d'il y a des mois, sans rapport, n'est pas l'origine.
        const jadis = new Date(Date.now() - 200 * 86400 * 1000).toISOString();
        const vieille = Number(db.prepare(`INSERT INTO task (repo_id, kind, prompt, branch, status, created_at, updated_at)
          VALUES (?, 'code', 'ANCIENNE DEMANDE SANS RAPPORT', ?, 'pushed', ?, ?)`).run(mr.repo_id, mr.source_branch, jadis, jadis).lastInsertRowid);
        db.prepare('INSERT INTO task_target (task_id, repo_id, branch) VALUES (?, ?, ?)').run(vieille, mr.repo_id, mr.source_branch);
        const corr = Number(db.prepare(`INSERT INTO task (repo_id, kind, prompt, branch, status, created_at, updated_at)
          VALUES (?, 'code', 'CORRIGER LES CONSTATS DE LA REVIEW PRÉCÉDENTE', ?, 'pushed', ?, ?)`).run(mr.repo_id, mr.source_branch, apres, apres).lastInsertRowid);
        db.prepare('INSERT INTO task_target (task_id, repo_id, branch) VALUES (?, ?, ?)').run(corr, mr.repo_id, mr.source_branch);
        // La version validée remplacée par un brouillon plus récent : c'est la validée qui passe, jamais le brouillon.
        const s = db.prepare('SELECT id FROM criteria_set WHERE task_id = ?').get(tache);
        const b = Number(db.prepare(`INSERT INTO criteria_set (task_id, version, status, demand_hash, created_at) VALUES (?, 2, 'draft', 'eval', ?)`).run(tache, apres).lastInsertRowid);
        db.prepare(`INSERT INTO criterion (set_id, cid, position, statement, proof_mode) VALUES (?, 'C9', 0, 'CRITÈRE JAMAIS VALIDÉ', 'lecture')`).run(b);
        assert.ok(s);
      },
      scenariser: () => { ctx.scenario = 'ideal'; ctx.faux.oublier(); banc.scenariser(ctx, c); },
    });
    assert.ok(m.mrId, m.panne);
    const p = prompts().join('\n');
    assert.ok(p.includes(c.session.demande), 'la demande d’origine manque');
    assert.ok(!p.includes('CORRIGER LES CONSTATS'), 'le prompt d’une correction a été pris pour la demande');
    assert.ok(!p.includes('CRITÈRE JAMAIS VALIDÉ'), 'un brouillon de critères est passé');
    assert.ok(!p.includes('ANCIENNE DEMANDE'), 'une vieille session sur le même nom de branche a été prise pour l’origine');
    const mr = db.prepare('SELECT * FROM mr WHERE id = ?').get(m.mrId);
    assert.equal(intention.sessionDe(mr).prompt, c.session.demande);
    assert.equal(intention.bloc(mr, { review_session_context: '0' }), '', 'réglage décoché : aucun bloc');
    assert.equal(intention.sessionDe({ ...mr, gitlab_created_at: null }), null, 'sans date de MR, on ne sépare pas l’origine des corrections : rien');
  });

  test('le réglage décoché : la même review ne reçoit ni la demande ni les critères', async () => {
    const c = cas.find((x) => x.nom === 'critere-inverse');
    ctx.app.db.prepare("UPDATE config SET review_session_context = '0'").run();
    try {
      await run('ideal', [c]);
      const p = prompts().join('\n');
      assert.ok(p.length > 0);
      assert.ok(!p.includes(c.session.demande));
      for (const k of c.session.criteres) assert.ok(!p.includes(k));
    } finally { ctx.app.db.prepare("UPDATE config SET review_session_context = '1'").run(); }
  });
});
