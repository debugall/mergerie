'use strict';
/* Les parties PURES de « critères d'abord » (`session/criteres-pur.js`) : lire le bloc du relevé et celui du jugement
 * tels qu'un agent les écrit (de travers compris), le contrôle mécanique qui ne fait que RÉTROGRADER un « tenu », le
 * pont avec l'épreuve qui ne promeut jamais, le bilan et ce qu'il dit à l'en-tête de décision — jamais un blocage. */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
// Pur (il n'importe que `crypto`) : rien ne touche à `MERGERIE_DATA_DIR`.
const pur = require('../src/session/criteres-pur');
const N = 'n0nce';
const releve = (corps) => `blabla\n${pur.DEBUT_RELEVE(N)}\n${corps}\n${pur.FIN_RELEVE(N)}\n`;
const jugement = (lignes) => `${pur.DEBUT_JUGEMENT(N)}\n${lignes.join('\n')}\n${pur.FIN_JUGEMENT(N)}`;

describe('lire le relevé', () => {
  test('garde les identifiants C<n> uniques, renumérote le reste, lit le mode accentué et le dépôt', () => {
    const r = pur.lireReleve(releve(JSON.stringify([
      { id: 'C2', enonce: 'Remise dès 100 €', origine: 'à partir de 100 €', mode: 'test' },
      { id: 'C2', enonce: 'Doublon d’identifiant', mode: 'Vérificateur', depot: 'GRP/Front' },
      { enonce: '  ', mode: 'test' },
      { id: 'x', enonce: 'Facture', hypothese: true, mode: 'inconnu' },
    ])), N, { depots: [{ id: 7, project: 'grp/front' }] });
    assert.equal(r.erreur, null);
    assert.deepEqual(r.criteres.map((c) => [c.cid, c.proof_mode, c.repo_id, c.hypothesis]),
      [['C2', 'test', null, 0], ['C3', 'verificateur', 7, 0], ['C4', 'test', null, 1]]);
    // (un identifiant ajouté vient APRÈS le plus grand : jamais un trou réutilisé)
  });
  test('le DERNIER bloc compte (l’agent cite parfois la consigne) ; absent, illisible, vide, trop', () => {
    const deux = `${pur.DEBUT_RELEVE(N)} [] ${pur.FIN_RELEVE(N)}${releve('[{"enonce":"A"}]')}`;
    assert.equal(pur.lireReleve(deux, N).criteres.length, 1);
    assert.equal(pur.lireReleve('rien', N).erreur, 'absent');
    assert.equal(pur.lireReleve(`${pur.DEBUT_RELEVE(N)} [`, N).erreur, 'absent', 'tronqué');
    assert.equal(pur.lireReleve(releve('[{'), N).erreur, 'illisible');
    assert.equal(pur.lireReleve(releve('{"a":1}'), N).erreur, 'illisible');
    assert.equal(pur.lireReleve(releve('[]'), N).erreur, 'vide');
    assert.equal(pur.lireReleve(releve('[{"enonce":"A"}]'), 'autre').erreur, 'absent', 'mauvais nonce');
    const treize = JSON.stringify(Array.from({ length: 13 }, (_, i) => ({ enonce: `E${i}` })));
    const t = pur.lireReleve(releve(treize), N);
    assert.equal(t.trop, true);
    assert.equal(t.criteres.length, pur.MAX_CRITERES);
  });
});

describe('la saisie humaine', () => {
  test('un critère ajouté prend un identifiant jamais pris dans la session ; les refus nommés', () => {
    const r = pur.normaliserSaisie([{ cid: 'C1', statement: 'A', proof_mode: 'test' }, { statement: 'B', proof_mode: 'lecture' }], { deja: ['C1', 'C2', 'C3'] });
    assert.equal(r.erreur, null);
    assert.deepEqual(r.criteres.map((c) => c.cid), ['C1', 'C4']);
    assert.equal(pur.normaliserSaisie([]).erreur, 'vide');
    assert.equal(pur.normaliserSaisie([{ statement: ' ', proof_mode: 'test' }]).erreur, 'enonce');
    assert.equal(pur.normaliserSaisie([{ statement: 'A', proof_mode: 'x' }]).erreur, 'mode');
    assert.equal(pur.normaliserSaisie([{ statement: 'A', proof_mode: 'verificateur' }]).erreur, 'verificateur');
    assert.equal(pur.normaliserSaisie(Array.from({ length: 13 }, () => ({ statement: 'A', proof_mode: 'test' }))).erreur, 'trop');
  });
  test('l’empreinte change avec un énoncé ou l’ordre', () => {
    const a = [{ cid: 'C1', statement: 'A', proof_mode: 'test' }, { cid: 'C2', statement: 'B', proof_mode: 'lecture' }];
    assert.equal(pur.empreinteListe(a), pur.empreinteListe(a.map((x) => ({ ...x }))));
    assert.notEqual(pur.empreinteListe(a), pur.empreinteListe([a[1], a[0]]));
    assert.notEqual(pur.empreinteListe(a), pur.empreinteListe([{ ...a[0], statement: 'A2' }, a[1]]));
  });
});

describe('lire le jugement', () => {
  test('une ligne par critère attendu, verdict dans les deux langues, appui en 5ᵉ colonne', () => {
    const m = pur.lireJugement(jugement([
      'C1 | tenu | panier › remise dès 100 € | le seuil est >= | src/prix.js:42',
      '- C2 | Non vérifiable | - | rien ne l’affiche',
      'C3 | not held | src/facture.js:9 | absent de la facture',
      'C9 | tenu | x | inconnu',
      'C1 | non tenu | doublon | ignoré',
      'C4 | peut-être | x | verdict inconnu',
    ]), N, ['C1', 'C2', 'C3', 'C4']);
    assert.deepEqual([...m.keys()], ['C1', 'C2', 'C3']);
    assert.deepEqual(m.get('C1'), { verdict: 'held', preuve: 'panier › remise dès 100 €', raison: 'le seuil est >=', appui: { file: 'src/prix.js', line: 42 } });
    assert.equal(m.get('C2').verdict, 'unverifiable');
    assert.equal(m.get('C3').appui, null, 'quatre colonnes : pas d’appui');
    assert.equal(pur.lireJugement('rien', N, ['C1']), null, 'bloc absent');
  });
  test('la fin du bloc : un chevron perdu ou trois, toujours au nonce et en début de ligne ; sans fin, rien', () => {
    const corps = `${pur.DEBUT_JUGEMENT(N)}\nC1 | tenu | t | ok\n`;
    for (const fin of [`JUGEMENT ${N}>>>`, `JUGEMENT ${N}>>`, `JUGEMENT ${N}>`, `JUGEMENT ${N}`, `  JUGEMENT ${N} >>> `,
      `JUGEMENT ${N}>>>>>`, `JUGEMENT ${N}>>><|fim_suffix|>`]) {
      const lus = pur.lireJugement(`${corps}${fin}\ntokens used`, N, ['C1']);
      assert.equal(lus && lus.get('C1').verdict, 'held', JSON.stringify(fin));
    }
    assert.equal(pur.lireJugement(corps, N, ['C1']), null, 'tronqué : pas de fin, pas de verdict');
    assert.equal(pur.lireJugement(`${corps}JUGEMENT autre>>>`, N, ['C1']), null, 'la fin d’un autre nonce ne ferme rien');
    for (const colle of [`C1 | tenu | t | ok JUGEMENT ${N}>>>`, `C1 | tenu | t | ok\n**JUGEMENT ${N}>>>**`]) {
      const lus = pur.lireJugement(`${pur.DEBUT_JUGEMENT(N)}\n${colle}`, N, ['C1']);
      assert.equal(lus && lus.get('C1').verdict, 'held', `collée ou en gras, la fin reste lue : ${colle}`);
    }
    assert.equal(pur.lireJugement(`${corps}JUGEMENT ${N} suite`, N, ['C1']), null, 'sans chevron ni ligne à elle, ce n’est pas une fin');
    assert.equal(pur.lireJugement(`C1 | tenu | t | ok\n<<<JUGEMENT ${N}>>>>>`, N, ['C1']), null, 'une ouverture fermée sur elle-même n’a pas de corps');
    const rouvert = pur.lireJugement(`${corps}JUGEMENT ${N}>>>\n${pur.DEBUT_JUGEMENT(N)}\n`, N, ['C1']);
    assert.equal(rouvert && rouvert.get('C1').verdict, 'held', 'une ouverture laissée seule après le bloc ne le fait pas perdre');
    const corrige = `${corps}JUGEMENT ${N}>>>\n${pur.DEBUT_JUGEMENT(N)}\nC1 | non tenu | - | en fait non\n`;
    assert.equal(pur.lireJugement(corrige, N, ['C1']), null, 'une correction coupée : illisible, jamais le brouillon d’avant');
    const r = pur.lireReleve(`${pur.DEBUT_RELEVE(N)}\n[{"enonce":"A"}]\nCRITERES ${N}>>\n`, N);
    assert.deepEqual([r.erreur, r.criteres.length], [null, 1], 'le relevé aussi');
  });

  test('citation et noms de test', () => {
    assert.deepEqual(pur.lireCitation('lecture: `src/a.js:12`'), { file: 'src/a.js', line: 12 });
    assert.equal(pur.lireCitation('../etc/passwd:1'), null);
    assert.equal(pur.lireCitation('/abs/a.js:1'), null);
    assert.equal(pur.lireCitation('src/a.js'), null);
    assert.equal(pur.memeTest('test/prix.test.js › panier › applique la remise', 'applique la remise'), true);
    assert.equal(pur.memeTest('panier › applique la remise', 'remise'), false, 'un suffixe hors séparateur ne compte pas');
  });
});

describe('le contrôle ne fait que rétrograder', () => {
  const test1 = { cid: 'C1', proof_mode: 'test' };
  const tenu = (preuve) => ({ verdict: 'held', preuve, raison: 'ok' });
  const vert = { tests: { statut: 'fresh', passed: ['suite › remise dès 100'], failed: [] } };
  test('mode test : prouvé seulement par un test vu vert à ce commit', () => {
    assert.deepEqual(pur.controler(test1, tenu('remise dès 100'), vert), { retenu: 'held', force: 'proven', motif: null });
    const motif = (lu, faits) => pur.controler(test1, lu, faits).motif;
    assert.equal(motif(tenu('-'), vert), 'test-none');
    assert.equal(motif(tenu('remise dès 100'), {}), 'test-no-verification');
    assert.equal(motif(tenu('remise dès 100'), { tests: { statut: 'stale', passed: [], failed: [] } }), 'test-stale');
    assert.equal(motif(tenu('remise dès 100'), { tests: { statut: 'fresh', passed: ['suite › remise dès 100'], failed: ['suite › remise dès 100'] } }), 'test-red');
    assert.equal(motif(tenu('un autre'), vert), 'test-not-seen');
    // Un nom court que plusieurs tests verts partagent ne désigne aucun d'eux : pas de promotion.
    const deux = { tests: { statut: 'fresh', passed: ['panier › works', 'facture › works'], failed: [] } };
    assert.equal(motif(tenu('works'), deux), 'test-ambiguous');
    assert.equal(pur.controler(test1, tenu('panier › works'), deux).force, 'proven', 'le nom entier lève le doute');
    assert.equal(pur.controler(test1, tenu('works'), { tests: { statut: 'fresh', passed: ['panier › works'], failed: [] } }).force, 'proven', 'un seul test : pas d’ambiguïté');
  });
  test('mode vérificateur et lecture ; non tenu sans raison, pas de ligne', () => {
    const v = { cid: 'C2', proof_mode: 'verificateur', verifier_id: 3 };
    const faits = (x) => ({ verificateurs: new Map(x ? [[3, x]] : []) });
    assert.equal(pur.controler(v, tenu('-'), faits({ verdict: 'verified_pass', stale: false })).force, 'proven');
    assert.equal(pur.controler(v, tenu('-'), faits(null)).motif, 'verifier-absent');
    assert.equal(pur.controler(v, tenu('-'), faits({ verdict: 'verified_pass', stale: true })).motif, 'verifier-stale');
    assert.equal(pur.controler(v, tenu('-'), faits({ verdict: 'verified_fail', stale: false })).motif, 'verifier-red');
    assert.equal(pur.controler({ ...v, verifier_id: null }, tenu('-'), faits(null)).motif, 'verifier-none');
    const l = { cid: 'C3', proof_mode: 'lecture' };
    assert.equal(pur.controler(l, tenu('src/a.js:3'), { ligneExiste: () => true }).force, 'reading');
    assert.equal(pur.controler(l, tenu('src/a.js:3'), { ligneExiste: () => false }).motif, 'reading-not-found');
    assert.equal(pur.controler(l, tenu('partout'), { ligneExiste: () => true }).motif, 'reading-no-citation');
    assert.equal(pur.controler(l, { verdict: 'not_held', preuve: '-', raison: '' }).motif, 'no-reason');
    assert.deepEqual(pur.controler(l, { verdict: 'not_held', preuve: '-', raison: 'absent' }), { retenu: 'not_held', force: null, motif: null });
    assert.equal(pur.controler(l, null).motif, 'no-line');
  });
});

describe('le pont avec l’épreuve ne promeut jamais', () => {
  const c = { cid: 'C1', proof_mode: 'test' };
  const prouve = { retenu: 'held', force: 'proven', motif: null };
  test('vue par le test cité → éprouvé ; par un autre → autre test ; non vue → non vérifiable', () => {
    assert.equal(pur.ponter(prouve, c, 'remise', { outcome: 'detected', failed: ['suite › remise'] }, { appui: true }).epreuve, 'probed');
    const autre = pur.ponter(prouve, c, 'remise', { outcome: 'detected', failed: ['suite › total'] }, { appui: true });
    assert.deepEqual([autre.epreuve, autre.retenu, autre.autres], ['other-test', 'held', ['suite › total']]);
    assert.deepEqual(pur.ponter(prouve, c, 'remise', { outcome: 'undetected', failed: [] }, { appui: true }),
      { retenu: 'unverifiable', force: null, motif: 'probe-undetected', epreuve: null });
    assert.equal(pur.ponter(prouve, c, 'remise', { outcome: 'undetected' }, { appui: true, ecartee: true }).epreuve, 'unprobed', 'ligne écartée');
    assert.equal(pur.ponter(prouve, c, 'remise', null, { appui: false }).epreuve, 'unprobed', 'sans appui');
  });
  test('un critère non prouvé reste ce qu’il est, quoi que l’épreuve dise', () => {
    const nv = { retenu: 'unverifiable', force: null, motif: 'test-not-seen' };
    assert.deepEqual(pur.ponter(nv, c, 'remise', { outcome: 'detected', failed: ['remise'] }, { appui: true }), { ...nv, epreuve: null });
    assert.equal(pur.ponter(prouve, { cid: 'C2', proof_mode: 'lecture' }, 'a.js:1', { outcome: 'detected', failed: [] }, { appui: true }).epreuve, null);
  });
});

describe('bilan et en-tête de décision', () => {
  const criteres = [{ cid: 'C1' }, { cid: 'C2' }];
  const tetes = [{ repo_id: 1, sha: 'a' }];
  const retenus = new Map([['C1', { retenu: 'held', force: 'proven' }], ['C2', { retenu: 'not_held', force: null }]]);
  const frais = { statut: 'done', stale: false };
  test('un critère non tenu est à trancher ; une décision aux mêmes têtes le tranche, à d’autres têtes non', () => {
    let b = pur.bilan({ criteres, retenus, decisions: [], tetes, lecture: frais });
    assert.deepEqual([b.lecture, b.tenus, b.prouves, b.ouverts], ['fresh', 1, 1, 1]);
    assert.deepEqual(pur.pourDecision(b), { liste: 'todo', item: { code: 'criteria-open', n: 1, total: 2 } });
    const d = { cid: 'C2', decision: 'dropped', heads: [{ repo_id: 1, sha: 'a' }] };
    b = pur.bilan({ criteres, retenus, decisions: [d], tetes, lecture: frais });
    assert.deepEqual([b.ouverts, b.abandonnes], [0, 1]);
    assert.equal(pur.pourDecision(b).liste, 'info');
    b = pur.bilan({ criteres, retenus, decisions: [{ ...d, heads: [{ repo_id: 1, sha: 'b' }] }], tetes, lecture: frais });
    assert.equal(b.ouverts, 1, 'un nouveau commit remet la décision en question');
  });
  test('sans lecture, lecture en cours, en échec ou périmée : une inconnue, jamais un blocage', () => {
    for (const [lecture, code] of [[null, 'criteria-unchecked'], [{ statut: 'running' }, 'criteria-unchecked'],
      [{ statut: 'error' }, 'criteria-unchecked'], [{ statut: 'done', stale: true }, 'criteria-stale']]) {
      const p = pur.pourDecision(pur.bilan({ criteres, retenus, decisions: [], tetes, lecture }));
      assert.deepEqual([p.liste, p.item.code], ['unknowns', code]);
    }
    assert.equal(pur.pourDecision(pur.bilan({ criteres: [], retenus: null, decisions: [], tetes, lecture: null })), null);
  });
  test('memesTetes ignore l’ordre des dépôts', () => {
    assert.equal(pur.memesTetes([{ repo_id: 2, sha: 'b' }, { repo_id: 1, sha: 'a' }], [{ repo_id: 1, sha: 'a' }, { repo_id: 2, sha: 'b' }]), true);
    assert.equal(pur.memesTetes([{ repo_id: 1, sha: 'a' }], [{ repo_id: 1, sha: 'c' }]), false);
  });
});
