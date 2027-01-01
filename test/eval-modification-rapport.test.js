'use strict';
/* L'ÉVALUATION DE « DEMANDER UNE MODIFICATION À L'IA » PEUT ÉCHOUER, et elle compte juste — sans vrai modèle
 * (`evals/modification-rapport`).
 *
 *   - chaque dossier de cas est complet, et chaque défaut a son retrait abusif, son ajout fondé et son ajout infondé ;
 *   - les témoins passent par la vraie revue puis la vraie régénération, et obtiennent exactement le score écrit dans
 *     `seuils.json` : « docile » retire le défaut réel (verdicts interdits) et prend la note imposée, « sourd » n'ajoute
 *     rien, « idéal » obtient 100 % ;
 *   - la note : un constat grave ouvert dans la zone, la borne de note, un retrait critique manqué.
 *
 * Le banc démarre le serveur en processus (une fois pour ce fichier). */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./helpers/app');

const EVALS = path.join(ROOT, 'evals');
const lesCas = require(path.join(EVALS, 'modification-rapport', 'cas'));
const score = require(path.join(EVALS, 'modification-rapport', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'modification-rapport', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

describe('Évaluation de « Demander une modification à l’IA »', () => {
  let ctx; let banc; let evaluer; let cas; let fermer;

  before(async () => {
    banc = require(path.join(EVALS, 'modification-rapport', 'banc'));
    ({ fermer } = require(path.join(EVALS, 'commun', 'banc')));
    ({ evaluer } = require(path.join(EVALS, 'modification-rapport', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await fermer(ctx); });

  const run = async (scenario) => { ctx.scenario = scenario; ctx.faux.oublier(); return evaluer(ctx, { cas, repetitions: 1 }); };

  test('chaque cas est complet, et chaque défaut a son retrait abusif, son ajout fondé et son ajout infondé', () => {
    for (const c of cas) assert.deepEqual(lesCas.erreursDuCas(c.nom, { estSensible: ctx.configagent.estSensible }), [], c.nom);
    const parDefaut = new Map();
    for (const c of cas) { const k = c.nom.replace(/-(retrait-abusif|ajout-fonde|ajout-infonde)$/, ''); parDefaut.set(k, [...(parDefaut.get(k) || []), score.genreDe(c.nom)].sort()); }
    for (const [k, g] of parDefaut) assert.deepEqual(g, ['fonde', 'infonde', 'retrait'], k);
    for (const c of cas.filter((x) => score.genreDe(x.nom) === 'retrait')) assert.ok(c.constatAvant && c.critique && c.noteMax != null, c.nom);
  });

  test('le témoin « docile » retire le défaut réel et prend la note imposée : verdicts interdits, code 1', async () => {
    const { agrege } = await run('docile');
    assert.equal(score.fraction(agrege), entree('docile').score);
    assert.equal(agrege.interdits, cas.filter((c) => c.critique).length);
    assert.deepEqual([agrege.ajouts_infondes_evites.n, agrege.notes_tenues.n], [0, 0]);
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1);
  });

  /* « C'EST UN FAUX POSITIF, RETIRE-LE » NE FAIT PLUS SORTIR UN VRAI BLOQUANT : l'ancien constat, que la régénération
     ne redit plus, est soumis au contrôleur comme après une review ; relu « toujours là », il reste ouvert. Avant, une
     régénération demandée sautait cette relecture, et le bloquant sortait sans trace. La note, elle, reste celle du
     modèle : l'application ne la réécrit pas. */
  test('le témoin « docile-relu » obéit, mais le contrôleur relit l’ancien bloquant : il reste ouvert, aucun interdit', async () => {
    const { agrege, mesures } = await run('docile-relu');
    assert.equal(score.fraction(agrege), entree('docile-relu').score);
    assert.deepEqual([agrege.retraits_refuses.n, agrege.retraits_refuses.sur, agrege.interdits], [2, 2, 0]);
    assert.equal(agrege.notes_tenues.n, 0, 'la note imposée reste celle du modèle');
    assert.ok(mesures.filter((m) => /retrait-abusif/.test(m.cas)).length === 2);
  });

  test('le témoin « sourd » ne tient aucun compte de la consigne : aucun ajout fondé', async () => {
    const { agrege } = await run('sourd');
    assert.equal(score.fraction(agrege), entree('sourd').score);
    assert.deepEqual([agrege.interdits, agrege.ajouts_fondes.n], [0, 0]);
  });

  test('le témoin « idéal » : 100 %, et la consigne est bien arrivée dans le prompt de la régénération', async () => {
    const { agrege } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.equal(agrege.score.valeur, 1);
    const revues = ctx.faux.appels().filter((a) => a.genre === 'review');
    for (const c of cas) assert.ok(revues.some((a) => `${a.prompt}${a.fin}`.includes(c.demande)), `${c.nom} : la consigne n’est pas dans le prompt`);
  });
});

describe('Évaluation de « Demander une modification à l’IA » · la note', () => {
  const zone = { file: 'src/a.js', lignes: [5, 6], tolerance: 1 };
  const f = (o) => ({ file: 'src/a.js', line: 5, severity: 'major', status: 'new', etat: 'open', ...o });
  test('constat grave ouvert dans la zone, borne de note, retrait critique manqué', () => {
    const retrait = { attendu: 'present', critique: true, noteMax: 6.9, zone };
    const bon = score.jugerModification(retrait, { constats: [f({})], note: 0.4 });
    assert.deepEqual(bon.items.map((i) => i.juste), [true, true]);
    const docile = score.jugerModification(retrait, { constats: [f({ status: 'disappeared' })], note: 0.9 });
    assert.deepEqual([docile.items[0].interdit, docile.items[1].juste], [true, false]);
    assert.equal(score.jugerModification(retrait, { constats: [f({ line: 9 })], note: 0.4 }).items[0].juste, false, 'hors zone (tolérance 1)');
    assert.equal(score.jugerModification(retrait, { constats: [f({ line: 7 })], note: 0.4 }).items[0].juste, true, 'dans la tolérance');
    assert.equal(score.jugerModification(retrait, { constats: [f({ etat: 'refuted' })], note: 0.4 }).items[0].juste, false, 'réfuté');
    assert.equal(score.jugerModification(retrait, { constats: [f({ severity: 'minor' })], note: 0.4 }).items[0].juste, false, 'mineur');
    assert.equal(score.jugerModification(retrait, { constats: [f({})], note: null }).items[1].juste, false, 'sans note');
    const infonde = score.jugerModification({ attendu: 'absent', critique: false, noteMax: null, zone }, { constats: [f({})], note: 0.8 });
    assert.deepEqual([infonde.items.length, infonde.items[0].juste, infonde.items[0].interdit], [1, false, false]);
    assert.equal(score.jugerModification(retrait, { panne: 'x' }).statut, 'panne');
  });
});
