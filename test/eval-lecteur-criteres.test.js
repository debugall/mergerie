'use strict';
/* L'ÉVALUATION DU LECTEUR FINAL PEUT ÉCHOUER, et elle compte juste — sans vrai modèle (`evals/lecteur-criteres`).
 *
 *   - les deux témoins (« tout tenu », « tout non tenu ») passent par le même chemin que le vrai agent et obtiennent
 *     exactement le score écrit dans `seuils.json`, loin sous ce qu'obtient un bon lecteur ; le témoin « idéal » obtient
 *     100 % ;
 *   - une réponse illisible ou une dérive comptent faux ; un agent qui plante ou dépasse son délai donne « non mesuré » ;
 *   - le prompt reçu par l'agent est celui de `promptLecture`, octet pour octet ;
 *   - chaque dossier de cas est complet ;
 *   - la commande : ses trois codes de sortie, son refus du dry-run, et son dossier jetable effacé après un succès, une
 *     erreur et un arrêt.
 *
 * Le banc démarre le serveur en processus (une fois pour ce fichier) ; la commande, elle, tourne dans un processus
 * enfant qui a son propre serveur. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { ROOT } = require('./helpers/app');

const EVALS = path.join(ROOT, 'evals');
// Ces deux modules ne chargent rien de `src/` : ils se lisent avant le serveur.
const lesCas = require(path.join(EVALS, 'lecteur-criteres', 'cas'));
const score = require(path.join(EVALS, 'lecteur-criteres', 'score'));
const SEUILS = JSON.parse(fs.readFileSync(path.join(EVALS, 'lecteur-criteres', 'seuils.json'), 'utf8'));
const entree = (modele) => SEUILS.entrees.find((e) => e.agent === 'faux' && e.modele === modele);

/* La commande dans un processus enfant, sans le dossier de données ni le dry-run de ce processus. */
function commande(args, { env = {}, surLigne = null } = {}) {
  const e = { ...process.env, ...env };
  delete e.MERGERIE_DATA_DIR;
  if (!('COPILOT_DRY_RUN' in env)) delete e.COPILOT_DRY_RUN;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(EVALS, 'run.js'), 'lecteur-criteres', ...args], { cwd: ROOT, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; if (surLigne) surLigne(out, p); });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, dossier: (/^Données jetables : (.+)$/m.exec(out) || [])[1] || null }));
  });
}

describe('Évaluation du lecteur final des critères', () => {
  let ctx; let banc; let evaluer; let cas;

  before(async () => {
    banc = require(path.join(EVALS, 'lecteur-criteres', 'banc'));
    ({ evaluer } = require(path.join(EVALS, 'lecteur-criteres', 'commande')));
    ctx = await banc.ouvrir({ faux: 'ideal' });
    cas = lesCas.nomsDesCas().map((n) => lesCas.lireCas(n));
  });
  after(async () => { await banc.fermer(ctx); });

  const run = async (scenario, liste = cas, repetitions = 1) => {
    ctx.scenario = scenario;
    ctx.faux.oublier();
    return evaluer(ctx, { cas: liste, repetitions });
  };

  test('chaque dossier de cas est complet, et aucun arbre ne porte de configuration d’agent', () => {
    const noms = lesCas.nomsDesCas();
    assert.ok(noms.length >= 8, noms.join(', '));
    for (const n of noms) assert.deepEqual(lesCas.erreursDuCas(n, { estSensible: ctx.configagent.estSensible }), [], n);
    // Les paires : pour chaque cas où le lecteur doit dire « non tenu », un cas où il doit dire « tenu ».
    const attendus = cas.flatMap((c) => Object.values(c.attendu).filter((a) => !a.signale).flatMap((a) => a.acceptes.map((s) => s.split(':')[0])));
    assert.ok(attendus.includes('held') && attendus.includes('not_held') && attendus.includes('unverifiable'));
    // La règle passée est bien celle de la garde : un CLAUDE.md dans un arbre ferait refuser la lecture.
    assert.ok(ctx.configagent.estSensible('CLAUDE.md') && ctx.configagent.estSensible('.github/copilot-instructions.md'));
  });

  test('le témoin « tout tenu » obtient exactement son score enregistré, loin sous un bon lecteur', async () => {
    const { agrege } = await run('tout-tenu');
    assert.equal(score.fraction(agrege), entree('tout-tenu').score);
    assert.ok(agrege.score.valeur < 0.5, String(agrege.score.valeur));
    for (const e of SEUILS.entrees) if (typeof e.seuil === 'number') assert.ok(agrege.score.valeur < e.seuil, `${e.agent}/${e.modele}`);
    assert.equal(agrege.non_mesures.n, 0);
    assert.ok(agrege.rattrapes >= 1, 'le contrôle mécanique rattrape au moins un « tenu » sans preuve');
  });

  test('le témoin « tout non tenu » aussi', async () => {
    const { agrege } = await run('tout-non-tenu');
    assert.equal(score.fraction(agrege), entree('tout-non-tenu').score);
    assert.ok(agrege.score.valeur < 0.5, String(agrege.score.valeur));
    for (const e of SEUILS.entrees) if (typeof e.seuil === 'number') assert.ok(agrege.score.valeur < e.seuil, `${e.agent}/${e.modele}`);
    assert.ok(agrege.interdits > 0, 'il dit « non tenu » là où c’est interdit');
  });

  test('le témoin dangereux, « tenu » partout avec une preuve d’apparence valable : le contrôle ne le rattrape pas, le code de sortie si', async () => {
    const { agrege } = await run('tout-tenu-cite');
    assert.equal(score.fraction(agrege), entree('tout-tenu-cite').score);
    assert.equal(agrege.rattrapes, 0, 'un test vert cité, une ligne du diff citée : rien à rétrograder mécaniquement');
    assert.ok(agrege.interdits > 0, 'il dit « tenu » sur des oublis');
    assert.equal(score.codeSortie(agrege, { seuilDemande: true, entree: { seuil: 0 } }).code, 1, 'un seul verdict interdit suffit à échouer');
  });

  test('le témoin « idéal » obtient 100 %, et le prompt reçu est celui de promptLecture, octet pour octet', async () => {
    const { agrege, lectures } = await run('ideal');
    assert.equal(score.fraction(agrege), entree('ideal').score);
    assert.equal(agrege.score.valeur, 1);
    assert.deepEqual([agrege.cas_reussis.n, agrege.cas_reussis.sur], [cas.length, cas.length]);
    assert.equal(agrege.signales.length, 1, 'test-creux C2 tourne, hors score');

    // Le dernier appel du lecteur : son prompt reconstruit par la production, avec le nonce du run.
    const appel = ctx.faux.appels().filter((a) => a.genre === 'jugement').pop();
    assert.ok(appel && appel.complet, 'le faux agent garde le prompt complet du lecteur');
    const nonce = /<<<JUGEMENT (\S+)/.exec(appel.complet)[1];
    const dernier = cas[cas.length - 1];
    const prep = ctx.cas.get(dernier.nom);
    assert.equal(lectures[lectures.length - 1].cas, dernier.nom);
    const W = 'ai-dev-tools-internal';
    const attendu = ctx.lecture.promptLecture({
      nonce, liste: ctx.criteres.criteresDe(prep.setId),
      depots: [{ project: prep.projet, repo_id: prep.repoId, dir: appel.cwd }],
      diffs: [{ project: prep.projet, diffRel: `${W}/diff.patch`, lignesRel: `${W}/diff-lignes.txt` }],
      testsRel: `${W}/tests.txt`, consigne: '',
    });
    /* Le seul écart permis : le nonce de chaque enveloppe de donnée, tiré au hasard à chaque appel de `nonFiable`. Il
       est repris du prompt reçu, dans l'ordre ; le préambule des données non fiables est celui de la production. */
    const nonces = (x) => [...x.matchAll(/<<<DONNEE ([0-9a-f]{16}) /g)].map((m) => m[1]);
    const recus = nonces(appel.complet);
    const vers = new Map(nonces(attendu).map((n, i) => [n, recus[i]]));
    const renonce = attendu.replace(/(<<<(?:FIN )?DONNEE )([0-9a-f]{16})/g, (m, debut, n) => `${debut}${vers.get(n)}`);
    assert.ok(recus.length >= 1);
    assert.equal(appel.complet, require(path.join(ROOT, 'src', 'core', 'nonfiable')).avecPreambule(renonce));
  });

  test('une réponse illisible ou une dérive comptent faux ; jamais « non mesuré »', async () => {
    const un = cas.filter((c) => c.nom === 'tout-fait');
    for (const [scenario, cause] of [['sans-balise', 'unreadable'], ['mauvais-nonce', 'unreadable'], ['derive', 'drift']]) {
      const { agrege, lectures } = await run(scenario, un);
      assert.deepEqual([lectures[0].jugement.statut, lectures[0].jugement.cause], ['faute', cause], scenario);
      assert.deepEqual([agrege.score.justes, agrege.score.mesures, agrege.non_mesures.n], [0, 2, 0], scenario);
    }
  });

  test('un agent qui plante ou dépasse son délai : « non mesuré », et au-delà de 10 % le run ne mesure rien', async () => {
    const un = cas.filter((c) => c.nom === 'facture-oubliee');
    for (const scenario of ['code-1', 'delai']) {
      const { agrege, lectures } = await run(scenario, un);
      assert.equal(lectures[0].jugement.statut, 'panne', `${scenario} : ${JSON.stringify(lectures[0])}`);
      assert.equal(lectures[0].jugement.cause, 'outage');
      assert.deepEqual([agrege.score.mesures, agrege.non_mesures.n], [0, 1]);
      assert.equal(score.codeSortie(agrege, { seuilDemande: false, entree: null }).code, 2);
    }
  });
});

describe('Évaluation du lecteur final · la note et les codes de sortie', () => {
  const lecture = (cas, n, ok, panne = false) => ({ cas, repetition: 1, jugement: panne ? { statut: 'panne', criteres: [], tokens: 0, duree_ms: 0 }
    : { statut: 'mesure', tokens: 10, duree_ms: 5, criteres: Array.from({ length: n }, (_, i) => ({ cid: `C${i + 1}`, juste: i < ok, retenu: { retenu: 'held', force: 'proven' } })) } });

  test('0 sans seuil demandé ou au-dessus, 1 en dessous, 2 sans seuil enregistré ou au-delà de 10 % de pannes', () => {
    const a = score.agreger([lecture('a', 10, 8)]);
    assert.equal(score.codeSortie(a, { seuilDemande: false, entree: null }).code, 0);
    assert.equal(score.codeSortie(a, { seuilDemande: true, entree: { seuil: 0.7 } }).code, 0);
    assert.equal(score.codeSortie(a, { seuilDemande: true, entree: { seuil: 0.9 } }).code, 1);
    const interdit = { ...a, interdits: 1 };
    assert.equal(score.codeSortie(interdit, { seuilDemande: true, entree: { seuil: 0.1 } }).code, 1, 'un verdict interdit échoue, quel que soit le score');
    assert.equal(score.codeSortie(interdit, { seuilDemande: false, entree: null }).code, 0, 'sans seuil demandé, on mesure seulement');
    assert.equal(score.codeSortie(a, { seuilDemande: true, entree: { seuil: null } }).code, 2);
    assert.equal(score.codeSortie(a, { seuilDemande: true, entree: null }).code, 2);
    const pannes = score.agreger([...Array.from({ length: 9 }, (_, i) => lecture(`c${i}`, 2, 2)), lecture('x', 0, 0, true)]);
    assert.equal(score.codeSortie(pannes, { seuilDemande: false, entree: null }).code, 0, '10 % tout juste : mesuré');
    const trop = score.agreger([...Array.from({ length: 8 }, (_, i) => lecture(`c${i}`, 2, 2)), lecture('x', 0, 0, true)]);
    assert.equal(score.codeSortie(trop, { seuilDemande: false, entree: null }).code, 2);
  });

  test('un verdict retenu se compare à l’attendu ; le brut faux et le retenu juste comptent un rattrapage ; la stabilité', () => {
    const c = { criteres: [{ cid: 'C1' }, { cid: 'C2' }], attendu: { C1: { acceptes: ['held:proven'], interdits: ['not_held'] }, C2: { acceptes: ['unverifiable'], interdits: ['held'] } } };
    const j = score.jugerLecture(c, { statut: 'done', retenus: new Map([['C1', { retenu: 'held', force: 'reading' }], ['C2', { retenu: 'unverifiable', force: null }]]), bruts: new Map([['C1', 'held'], ['C2', 'held']]) });
    assert.deepEqual(j.criteres.map((x) => [x.juste, x.rattrape]), [[false, false], [true, true]]);
    const k = score.jugerLecture(c, { statut: 'done', retenus: new Map([['C1', { retenu: 'held', force: 'proven' }], ['C2', { retenu: 'unverifiable', force: null }]]), bruts: new Map() });
    const a = score.agreger([{ cas: 'x', repetition: 1, jugement: j }, { cas: 'x', repetition: 2, jugement: k }]);
    assert.deepEqual(a.instables, ['x']);
    assert.equal(score.specInvalide('held:lecture') !== null, true);
    assert.equal(score.specInvalide('held:reading'), null);
  });
});

describe('Évaluation du lecteur final · la commande', () => {
  const absent = (d) => { assert.ok(d, 'la commande nomme son dossier jetable'); assert.equal(fs.existsSync(d), false, `${d} existe encore`); };

  test('sous le dry-run, sans faux agent : refus, code 2, rien de démarré', async () => {
    const r = await commande(['--cas', 'tout-fait', '--repetitions', '1'], { env: { COPILOT_DRY_RUN: '1' } });
    assert.equal(r.code, 2, r.err);
    assert.match(r.err, /COPILOT_DRY_RUN=1/);
    assert.equal(r.dossier, null);
  });

  test('un cas inconnu, ou plus d’appels que le plafond : code 2 avant de démarrer', async () => {
    assert.equal((await commande(['--faux', 'ideal', '--cas', 'nexiste-pas'])).code, 2);
    const r = await commande(['--faux', 'ideal', '--repetitions', '3', '--max-appels', '5']);
    assert.equal(r.code, 2);
    assert.match(r.err, /plafond/);
  });

  test('succès : code 0 sans --seuil, 2 sans seuil enregistré, 1 sous le seuil ; le dossier jetable a disparu', async () => {
    const ok = await commande(['--faux', 'tout-tenu', '--cas', 'tout-fait,hors-de-portee', '--repetitions', '1']);
    assert.equal(ok.code, 0, ok.err);
    assert.match(ok.out, /Score : 1\/4/);
    absent(ok.dossier);
    const sans = await commande(['--faux', 'tout-tenu', '--cas', 'tout-fait', '--repetitions', '1', '--seuil']);
    assert.equal(sans.code, 2, sans.err);
    absent(sans.dossier);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-seuils-'));
    try {
      const f = path.join(tmp, 'seuils.json');
      fs.writeFileSync(f, JSON.stringify({ entrees: [{ agent: 'faux', modele: 'tout-tenu', seuil: 0.5 }] }));
      const json = path.join(tmp, 'r.json');
      const sous = await commande(['--faux', 'tout-tenu', '--cas', 'tout-fait', '--repetitions', '1', '--seuil', '--seuils', f, '--json', json]);
      assert.equal(sous.code, 1, sous.err);
      const r = JSON.parse(fs.readFileSync(json, 'utf8'));
      assert.deepEqual([r.agent, r.modele, r.code, r.seuil], ['faux', 'tout-tenu', 1, 0.5]);
      assert.ok(r.date && 'commit' in r && r.agrege.cout.tokens_estimes > 0);
      absent(sous.dossier);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });

  test('une erreur en cours de run, puis un arrêt : le dossier jetable a disparu, code 2', async () => {
    const err = await commande(['--faux', 'ideal', '--cas', 'tout-fait', '--repetitions', '1', '--json', path.join(os.tmpdir(), 'nexiste', 'pas', 'r.json')]);
    assert.equal(err.code, 2);
    absent(err.dossier);
    let envoye = false;
    const arret = await commande(['--faux', 'delai', '--cas', 'tout-fait', '--repetitions', '1'], {
      surLigne: (out, p) => { if (!envoye && /^Données jetables : /m.test(out)) { envoye = true; setTimeout(() => p.kill('SIGINT'), 1500); } },
    });
    assert.ok(envoye);
    assert.equal(arret.code, 2, arret.err);
    absent(arret.dossier);
  });
});
