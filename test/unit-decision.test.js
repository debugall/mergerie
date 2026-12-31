'use strict';
/* LA DÉCISION SUR UNE MERGE REQUEST — LA RÈGLE, FAIT PAR FAIT.
 *
 * `decider` est pure : on lui donne des faits, elle rend un verdict et ses raisons. Un test par blocage, par
 * inconnue et par décision restante, puis l'ordre de priorité (bloquée, inconnue, à décider, prête), ce qui ne
 * change PAS le verdict (constats mineurs, brouillons), et la merge request close, qui n'en a pas. `etatConstat`
 * rend un seul état par constat, dans un ordre fixe. */
const { test, before, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { lireSource } = require('./helpers/sources');

process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'decision-'));

describe('La décision sur une merge request', () => {
  let d;
  before(() => { d = require('../src/review/decision'); });

  const verte = { id: 7, verdict: 'verified_pass', stale: false, verifier_name: 'Tests', failed_count: 0 };
  /* Une merge request à laquelle il ne manque rien : chaque test n'en change qu'un fait. */
  const prete = (plus = {}) => ({
    closed: false, hasReview: true, note10: 9, seuil: 8, reviewStale: false, compromised: false, hasConflicts: false,
    ticketCategory: 'indeterminate', ticketKey: 'PROJ-1', verifiable: true, verification: verte,
    findings: [], findingsCheck: 'verified', convergence: null, drafts: 0, ...plus,
  });
  const codes = (l) => l.map((x) => x.code);
  const constat = (etat, severity) => ({ etat, severity });

  test('rien ne bloque, rien ne manque, rien à décider : prête', () => {
    const r = d.decider(prete());
    assert.equal(r.verdict, 'ready');
    assert.deepEqual([r.blockers, r.unknowns, r.todo, r.info], [[], [], [], []]);
  });

  test('les critères d’acceptation : une inconnue, une décision ou une information — jamais un blocage', () => {
    const item = (liste, code) => ({ criteres: { liste, item: { code, total: 2, task_id: 3 } } });
    const inconnue = d.decider(prete(item('unknowns', 'criteria-unchecked')));
    assert.deepEqual([inconnue.verdict, codes(inconnue.unknowns), inconnue.blockers], ['unknown', ['criteria-unchecked'], []]);
    const ouvert = d.decider(prete(item('todo', 'criteria-open')));
    assert.deepEqual([ouvert.verdict, codes(ouvert.todo), ouvert.blockers], ['undecided', ['criteria-open'], []]);
    const tenu = d.decider(prete(item('info', 'criteria')));
    assert.deepEqual([tenu.verdict, codes(tenu.info)], ['ready', ['criteria']]);
    // Un fait mal formé n'entre nulle part — surtout pas dans les blocages.
    const bizarre = d.decider(prete({ criteres: { liste: 'blockers', item: { code: 'criteria-open' } } }));
    assert.deepEqual([bizarre.verdict, bizarre.blockers], ['ready', []]);
  });

  test('sans ticket du tout, la merge request peut être prête', () => {
    assert.equal(d.decider(prete({ ticketCategory: null, ticketKey: '' })).verdict, 'ready');
  });

  for (const [nom, faits, code] of [
    ['un conflit avec la cible', { hasConflicts: true }, 'conflict'],
    ['un vérificateur rouge sur le commit courant', { verification: { ...verte, verdict: 'verified_fail', failed_count: 3 } }, 'verifier-red'],
    ['une base cassée quand la branche est rouge aussi', { verification: { ...verte, verdict: 'broken_base', head_pass: false } }, 'broken-base'],
    ['un constat bloquant ouvert', { findings: [constat('open', 'blocker')] }, 'blocker-open'],
    ['une note sous le seuil', { note10: 7.9 }, 'note-low'],
    ['un ticket « à faire »', { ticketCategory: 'new' }, 'ticket'],
    ['un ticket « terminé »', { ticketCategory: 'done' }, 'ticket'],
  ]) {
    test(`bloquée par ${nom}`, () => {
      const r = d.decider(prete(faits));
      assert.equal(r.verdict, 'blocked');
      assert.deepEqual(codes(r.blockers), [code]);
    });
  }

  test('le vérificateur rouge porte le nombre de tests imputables et mène à son rapport ; la base cassée ne nomme aucun test', () => {
    const rouge = d.decider(prete({ verification: { ...verte, verdict: 'verified_fail', failed_count: 3 } })).blockers[0];
    assert.deepEqual([rouge.verification, rouge.verifier, rouge.n], [7, 'Tests', 3]);
    const base = d.decider(prete({ verification: { ...verte, verdict: 'broken_base' } })).blockers[0];
    assert.equal(base.n, undefined);
  });

  test('base rouge et branche VERTE : rien ne bloque — le fait est dit, le verdict reste « prête »', () => {
    const r = d.decider(prete({ verification: { ...verte, verdict: 'broken_base', head_pass: true } }));
    assert.equal(r.verdict, 'ready');
    assert.deepEqual([codes(r.blockers), codes(r.unknowns), codes(r.info)], [[], [], ['base-red-branch-green']]);
    assert.equal(r.info[0].verification, 7);
  });

  test('la note au seuil exact ne bloque pas, et le seuil suit le réglage', () => {
    assert.equal(d.decider(prete({ note10: 8 })).verdict, 'ready');
    assert.equal(d.decider(prete({ note10: 8, seuil: 9 })).verdict, 'blocked');
    assert.equal(d.decider(prete({ note10: 6, seuil: 0 })).blockers[0].seuil, 8, 'un seuil absent vaut 8');
  });

  test('un constat majeur ouvert ne bloque pas : la note le porte déjà', () => {
    assert.equal(d.decider(prete({ findings: [constat('open', 'major')] })).verdict, 'ready');
  });

  test('un constat bloquant rejeté, corrigé ou réfuté ne bloque plus', () => {
    for (const etat of ['rejected', 'fixed', 'refuted']) {
      assert.equal(d.decider(prete({ findings: [constat(etat, 'blocker')] })).verdict, 'ready', etat);
    }
  });

  for (const [nom, faits, code] of [
    ['sans review', { hasReview: false, note10: null }, 'no-review'],
    ['avec une review sans note', { note10: null }, 'no-note'],
    ['quand la branche a bougé depuis la review', { reviewStale: true }, 'review-stale'],
    ['quand la dernière review a été écartée', { compromised: true }, 'compromised'],
    ['sans vérificateur sur le dépôt', { verifiable: false, verification: null }, 'no-verifier'],
    ['sans vérification', { verification: null }, 'no-verification'],
    ['avec une vérification périmée', { verification: { ...verte, stale: true } }, 'verification-stale'],
    ['avec une vérification qui n’a pas conclu', { verification: { ...verte, verdict: 'verify_error' } }, 'verify-error'],
  ]) {
    test(`inconnue ${nom}`, () => {
      const r = d.decider(prete(faits));
      assert.equal(r.verdict, 'unknown');
      assert.deepEqual(codes(r.unknowns), [code]);
      assert.deepEqual(r.blockers, []);
    });
  }

  test('un vérificateur rouge PÉRIMÉ ne bloque pas : on ne sait plus', () => {
    const r = d.decider(prete({ verification: { ...verte, verdict: 'verified_fail', stale: true } }));
    assert.equal(r.verdict, 'unknown');
    assert.deepEqual(codes(r.unknowns), ['verification-stale']);
  });

  for (const [nom, faits, code] of [
    ['un constat majeur incertain', { findings: [constat('uncertain', 'major')] }, 'uncertain'],
    ['un constat bloquant disparu sans correction vérifiée', { findings: [constat('disappeared', 'blocker')] }, 'disappeared'],
    ['un contrôle des constats qui n’a pas abouti', { findingsCheck: 'unverified' }, 'check-unverified'],
    ['une convergence qui attend une réponse', { convergence: { status: 'needs_input' } }, 'converge-input'],
  ]) {
    test(`à décider : ${nom}`, () => {
      const r = d.decider(prete(faits));
      assert.equal(r.verdict, 'undecided');
      assert.deepEqual(codes(r.todo), [code]);
    });
  }

  test('les constats mineurs incertains ou disparus et les brouillons se lisent sans changer le verdict', () => {
    // Le compte des constats à décider est rendu par gravité : l'écran dit « bloquant » et « majeur », pas « grave ».
    const g = d.decider(prete({ findings: [constat('uncertain', 'major'), constat('uncertain', 'major'), constat('uncertain', 'blocker'), constat('disappeared', 'blocker')] }));
    assert.deepEqual(g.todo, [{ code: 'uncertain', n: 3, blocker: 1, major: 2 }, { code: 'disappeared', n: 1, blocker: 1, major: 0 }]);
    const r = d.decider(prete({ findings: [constat('uncertain', 'minor'), constat('disappeared', 'info')], drafts: 2 }));
    assert.equal(r.verdict, 'ready');
    assert.deepEqual(codes(r.info), ['minor-uncertain', 'minor-disappeared', 'drafts']);
    assert.equal(r.info[2].n, 2);
  });

  test('une convergence finie ne demande rien : sa raison d’arrêt accompagne le verdict', () => {
    for (const status of ['converged', 'capped', 'regressed', 'no_change', 'stopped', 'error']) {
      const r = d.decider(prete({ convergence: { status } }));
      assert.equal(r.verdict, 'ready', status);
      assert.equal(r.convergence.status, status);
    }
  });

  test('l’ordre de priorité : bloquée, puis inconnue, puis à décider — et chaque liste reste complète', () => {
    const tout = d.decider(prete({ hasConflicts: true, reviewStale: true, findings: [constat('uncertain', 'major')] }));
    assert.equal(tout.verdict, 'blocked');
    assert.deepEqual([codes(tout.blockers), codes(tout.unknowns), codes(tout.todo)], [['conflict'], ['review-stale'], ['uncertain']]);
    assert.equal(d.decider(prete({ reviewStale: true, findings: [constat('uncertain', 'major')] })).verdict, 'unknown');
  });

  test('sans review, ni la note ni les constats ne sont jugés', () => {
    const r = d.decider(prete({ hasReview: false, note10: 3, findings: [constat('open', 'blocker')], findingsCheck: 'unverified' }));
    assert.deepEqual([codes(r.blockers), codes(r.unknowns), codes(r.todo)], [[], ['no-review'], []]);
  });

  test('une merge request fusionnée ou fermée n’a pas de verdict', () => {
    const f = d.decider(prete({ closed: true, merged: true, hasConflicts: true }));
    assert.deepEqual([f.verdict, f.closed, f.blockers], [null, 'merged', []]);
    assert.equal(d.decider(prete({ closed: true })).closed, 'closed');
  });

  test('les constats sont comptés par état', () => {
    const r = d.decider(prete({ findings: [constat('open', 'minor'), constat('open', 'major'), constat('fixed', 'major'), constat('rejected', 'blocker')] }));
    assert.deepEqual(r.counts, { rejected: 1, confirmed: 0, fixed: 1, refuted: 0, disappeared: 0, uncertain: 0, open: 2 });
  });

  test('un constat n’a qu’un état : rejeté, puis corrigé, réfuté, disparu, incertain, ouvert', () => {
    assert.equal(d.etatConstat({ status: 'resolved' }, { rejete: true, controle: 'refuted' }), 'rejected');
    assert.equal(d.etatConstat({ status: 'resolved' }, { controle: 'refuted' }), 'fixed');
    assert.equal(d.etatConstat({ status: 'resolved', recheck: 'fixed' }), 'confirmed');
    assert.equal(d.etatConstat({ status: 'disappeared', recheck: 'fixed' }), 'disappeared', 'l’IA ne résout rien sans git');
    assert.equal(d.etatConstat({ status: 'disappeared' }, { controle: 'refuted' }), 'refuted');
    assert.equal(d.etatConstat({ status: 'disappeared' }, { controle: 'uncertain' }), 'disappeared');
    assert.equal(d.etatConstat({ status: 'persistent' }, { controle: 'uncertain' }), 'uncertain');
    assert.equal(d.etatConstat({ status: 'new' }, { controle: 'confirmed' }), 'open');
    assert.equal(d.etatConstat({ status: 'persistent' }), 'open');
  });

  test('le détail du contrôle, venu d’un agent ou du dépôt d’équipe, est validé avant d’être compté ou affiché', () => {
    const db = require('../src/db');
    const repo = db.prepare("INSERT INTO repo (project, url, created_at) VALUES ('g/p', 'u', 'x')").run().lastInsertRowid;
    const mr = db.prepare("INSERT INTO mr (repo_id, iid, title, status) VALUES (?, 1, 't', 'reviewed')").run(repo).lastInsertRowid;
    const poser = (detail) => {
      db.prepare('DELETE FROM review_version WHERE mr_id = ?').run(mr);
      db.prepare("INSERT INTO review_version (mr_id, version, md_path, kind, created_at, findings_check, findings_check_detail) VALUES (?, 1, 'x', 'review', 'x', 'verified', ?)").run(mr, detail);
    };
    for (const illisible of ['{', '"texte"', '{"items":"pas une liste"}', '[1,2]', '{"items":[null,7,"x",{"verdict":"refuted"},{"fingerprint":"a","verdict":"inventé"}]}']) {
      poser(illisible);
      const c = d.constatsDe(mr);
      assert.deepEqual(c.findings, [], illisible);
      // …et un détail illisible ne vaut pas « contrôlé » : la merge request n'est jamais « prête » dessus.
      assert.equal(c.check, 'unverified', illisible);
      assert.equal(d.decider(prete({ findings: c.findings, findingsCheck: c.check })).verdict, 'undecided', illisible);
    }
    poser(null);
    assert.equal(d.constatsDe(mr).check, 'verified', 'une passe sans détail (antérieure) garde son état');
    poser(JSON.stringify({ items: [{ fingerprint: 'a', verdict: 'refuted', line: '<img src=x onerror=alert(1)>', severity: 'critique', file: { x: 1 }, title: 7, raison: ['r'] }] }));
    assert.equal(d.constatsDe(mr).check, 'verified', 'un détail bien formé, aux champs assainis, reste lu');
    const [f] = d.constatsDe(mr).findings;
    assert.deepEqual([f.etat, f.line, f.severity, f.file, f.title, f.raison], ['refuted', null, 'minor', null, '', '']);
  });

  describe('plusieurs vérificateurs sur la même merge request', () => {
    const A = (plus = {}) => ({ id: 11, verdict: 'verified_pass', stale: false, verifier_name: 'A', failed_count: 0, ...plus });
    const B = (plus = {}) => ({ id: 12, verdict: 'verified_pass', stale: false, verifier_name: 'B', failed_count: 0, ...plus });
    const avec = (...vs) => prete({ verification: undefined, verifications: vs });

    test('A rouge frais + B vert frais : bloquée, au nom de A, qui mène à SA vérification', () => {
      const r = d.decider(avec(A({ verdict: 'verified_fail', failed_count: 2 }), B()));
      assert.equal(r.verdict, 'blocked');
      assert.deepEqual(r.blockers.map((x) => [x.code, x.verifier, x.verification]), [['verifier-red', 'A', 11]]);
    });
    test('A vert + B vert : prête', () => {
      assert.equal(d.decider(avec(A(), B())).verdict, 'ready');
    });
    test('A et B rouges : deux blocages', () => {
      const r = d.decider(avec(A({ verdict: 'verified_fail' }), B({ verdict: 'verified_fail' })));
      assert.deepEqual(r.blockers.map((x) => x.verifier), ['A', 'B']);
    });
    test('A vert frais + B périmé : inconnue, B nommé', () => {
      const r = d.decider(avec(A(), B({ stale: true })));
      assert.equal(r.verdict, 'unknown');
      assert.deepEqual(r.unknowns.map((x) => [x.code, x.verifier, x.verification]), [['verification-stale', 'B', 12]]);
    });
    test('A vert + B en erreur : inconnue', () => {
      const r = d.decider(avec(A(), B({ verdict: 'verify_error' })));
      assert.equal(r.verdict, 'unknown');
      assert.deepEqual(r.unknowns.map((x) => [x.code, x.verifier]), [['verify-error', 'B']]);
    });
    test('A base rouge et branche verte + B vert : prête, avec l’information', () => {
      const r = d.decider(avec(A({ verdict: 'broken_base', head_pass: true }), B()));
      assert.equal(r.verdict, 'ready');
      assert.deepEqual(r.info.map((x) => [x.code, x.verifier]), [['base-red-branch-green', 'A']]);
    });
    test('un rouge PÉRIMÉ ne bloque pas, il rend la MR inconnue', () => {
      const r = d.decider(avec(A({ verdict: 'verified_fail', stale: true }), B()));
      assert.deepEqual([r.verdict, codes(r.blockers), codes(r.unknowns)], ['unknown', [], ['verification-stale']]);
    });
    test('aucune vérification : comme avant, selon que le dépôt est couvert ou non', () => {
      assert.deepEqual(codes(d.decider(avec()).unknowns), ['no-verification']);
      assert.deepEqual(codes(d.decider({ ...avec(), verifiable: false }).unknowns), ['no-verifier']);
    });
  });

  describe('la péremption d’une vérification de branche', () => {
    let perimee;
    before(() => { ({ perimee } = require('../src/verify/verifs-mr')); });
    const index = new Map([['1\u0000ai/a', ['aaa']], ['2\u0000ai/b', ['bbb2']]]);
    test('une cible de branche au commit de sa MR : à jour', () => {
      assert.equal(perimee([{ repo_id: 1, branch: 'ai/a', head_sha: 'aaa' }], {}, index), false);
    });
    test('deux dépôts : la MR de B a bougé, la vérification est périmée pour la MR de A aussi', () => {
      assert.equal(perimee([{ repo_id: 1, branch: 'ai/a', head_sha: 'aaa' }, { repo_id: 2, branch: 'ai/b', head_sha: 'bbb1' }], {}, index), true);
    });
    test('une branche sans MR, ou une cible prise tel quel, ne périme rien ; une cible qui nomme sa MR suit `estPerime`', () => {
      assert.equal(perimee([{ repo_id: 1, branch: 'ai/a', head_sha: 'aaa' }, { repo_id: 3, branch: 'x', head_sha: 'zzz' }], {}, index), false);
      assert.equal(perimee([{ repo_id: 1, branch: 'ai/a', head_sha: 'aaa' }, { repo_id: 2, branch: 'ai/b', tel_quel: true }], {}, index), false);
      assert.equal(perimee([{ repo_id: 1, mr_id: 9, branch: 'ai/a', head_sha: 'aaa' }], { 9: 'autre' }, index), true);
    });
  });

  describe('la vérification que montre la pastille', () => {
    let plusGrave;
    before(() => { ({ plusGrave } = require('../src/verify/verifs-mr')); });
    const v = (id, verdict, plus = {}) => ({ id, verdict, stale: false, ...plus });
    test('la plus grave des fraîches, pas la plus récente', () => {
      assert.equal(plusGrave([v(9, 'verified_pass'), v(3, 'verified_fail')]).id, 3);
      assert.equal(plusGrave([v(9, 'broken_base', { head_pass: true }), v(3, 'verify_error')]).id, 3);
      assert.equal(plusGrave([v(9, 'verified_pass'), v(3, 'broken_base', { head_pass: false })]).id, 3);
      assert.equal(plusGrave([v(9, 'verified_pass'), v(3, 'verified_pass')]).id, 9, 'à gravité égale, la plus récente');
    });
    test('un rouge périmé ne l’emporte pas sur un vert frais ; sans fraîche, la plus récente', () => {
      assert.equal(plusGrave([v(9, 'verified_pass'), v(3, 'verified_fail', { stale: true })]).id, 9);
      assert.equal(plusGrave([v(9, 'verified_pass', { stale: true }), v(3, 'verified_fail', { stale: true })]).id, 9);
      assert.equal(plusGrave([]), null);
    });
  });

  test('la règle ne groupe ni ne trie rien par personne', () => {
    const src = lireSource('review/decision').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(src, /author|auteur|GROUP BY\s+\w*\.?(author|user)/i);
  });
});
