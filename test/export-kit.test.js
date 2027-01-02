'use strict';
/* CE QUE FAIT LE LIVRABLE D'UN EXPORT EN CODE (export-pipeline.md § 8.1 et 8.3). L'archive est téléchargée par la
   vraie route, extraite (droits compris) dans un dossier jetable, puis SA suite tourne comme chez celui qui l'a
   exportée : `node --test "test/*.test.js"`, sans Mergerie ni réseau — fausse forge, faux Jira, faux agent, et
   chaque issue de chaque étape prise par un chemin généré (`test/couverture.test.js` échoue sinon).
   Deux pipelines : le modèle « Ticket → MR prête » (boucles bornées de review, de diagnostic et de tests, base
   rouge soumise à approbation — exporté sans rien retirer) et un pipeline qui prend le reste (questions de l'agent,
   champ texte, Jira lire et commenter, MR ouverte puis commentée, condition OU sur les constats, flèche d'échec,
   nœud de jonction, vérification nommant deux vérificateurs de ce poste et déroulée jusqu'au bout, approbation aux
   deux issues fléchées, tests dont « couvert » finit le lancement, une base rouge sans flèche qui l'arrête). Chacun joue sa suite complète sur les deux forges (en
   français sur l'une, en anglais sur l'autre) ; une troisième combinaison joue la couverture et les unitaires. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startApp } = require('./helpers/app');
const { extraire } = require('./helpers/zip-lire');

const RICHE = {
  format: 1,
  formulaire: [
    { cle: 'ticket', type: 'ticket', libelle: 'Ticket', obligatoire: true },
    { cle: 'consigne', type: 'texte', libelle: 'Consigne', obligatoire: true },
  ],
  noeuds: [
    { cle: 'depart', type: 'declencheur.manuel', nom: 'Départ', col: 0, lig: 0, params: {} },
    { cle: 'lire_ticket', type: 'jira', nom: 'Lire le ticket', col: 1, lig: 0, params: { variante: 'lire', cle_ticket: '{{depart.ticket.key}}' } },
    { cle: 'codage', type: 'codage', nom: 'Codage', col: 2, lig: 0, params: { mode: 'nouvelle', prompt: '{{depart.consigne}}\n\n{{depart.ticket.summary}}', questions: true, push: true, mr: 'non' }, entrees: { ticket: { de: 'depart', sortie: 'ticket' } } },
    { cle: 'ouvrir', type: 'merge_request', nom: 'Ouvrir la MR', col: 3, lig: 0, params: { variante: 'ouvrir', titre: '{{depart.ticket.key}} {{depart.ticket.summary}}', brouillon: true } },
    { cle: 'review', type: 'review', nom: 'Review', col: 4, lig: 0, params: {} },
    { cle: 'grave', type: 'condition', nom: 'Constats graves ?', col: 5, lig: 0, params: { regle: { un: [{ gauche: 'review.bloquants', op: '>', droite: 0 }, { gauche: 'review.majeurs', op: '>=', droite: 2 }] } } },
    { cle: 'corriger', type: 'codage', nom: 'Corriger', col: 5, lig: 1, params: { mode: 'suite', suite_de: 'codage', prompt: 'Corrige :\n{{review.rapport}}' } },
    { cle: 'commenter', type: 'merge_request', nom: 'Commenter la MR', col: 6, lig: 0, params: { variante: 'commenter', texte: 'Note : {{review.note}}/10' } },
    { cle: 'verifier', type: 'verification', nom: 'Vérifier', col: 7, lig: 0, params: { verificateurs: ['unitaires', 'lint'], tout_derouler: true } },
    { cle: 'accord', type: 'approbation', nom: 'Continuer rouge ?', col: 7, lig: 1, params: { texte: 'La branche est rouge ({{verifier.statut}}) : continuer ?', a_relire: '{{verifier.extrait_log}}' } },
    { cle: 'tests_r', type: 'tests', nom: 'Tests', col: 8, lig: 0, params: { attendu: 'Le comportement de {{depart.ticket.key}} : {{depart.ticket.summary}}' }, entrees: { perimetre: { de: 'codage', sortie: 'perimetre' } } },
    { cle: 'jira_com', type: 'jira', nom: 'Commenter le ticket', col: 9, lig: 0, params: { variante: 'commenter', cle_ticket: '{{depart.ticket.key}}', texte: 'MR : {{ouvrir.lien}}' } },
    { cle: 'fin', type: 'sortie', nom: 'Prévenir', col: 10, lig: 0, params: { variante: 'notifier', texte: 'Fin pour {{depart.ticket.key}} ({{codage.statut}})' } },
  ],
  fleches: [
    { id: 'f1', de: 'depart', issue: 'fait', vers: 'lire_ticket' },
    { id: 'f2', de: 'lire_ticket', issue: 'fait', vers: 'codage' },
    { id: 'f3', de: 'codage', issue: 'fait', vers: 'ouvrir' },
    { id: 'f4', de: 'codage', issue: 'echec', vers: 'fin' },
    { id: 'f5', de: 'ouvrir', issue: 'fait', vers: 'review' },
    { id: 'f6', de: 'review', issue: 'fait', vers: 'grave' },
    { id: 'f7', de: 'grave', issue: 'oui', vers: 'corriger' },
    { id: 'f8', de: 'corriger', issue: 'fait', vers: 'review', max: 2 },
    { id: 'f9', de: 'grave', issue: 'non', vers: 'commenter' },
    { id: 'f10', de: 'commenter', issue: 'fait', vers: 'verifier' },
    { id: 'f11', de: 'jira_com', issue: 'fait', vers: 'fin' },
    { id: 'f12', de: 'verifier', issue: 'vert', vers: 'tests_r' },
    { id: 'f13', de: 'verifier', issue: 'branche_cassee', vers: 'accord' },
    { id: 'f14', de: 'verifier', issue: 'echec', vers: 'fin' },
    { id: 'f15', de: 'accord', issue: 'continuer', vers: 'tests_r' },
    { id: 'f16', de: 'accord', issue: 'refuser', vers: 'fin' },
    { id: 'f17', de: 'tests_r', issue: 'ecrits', vers: 'jira_com' },
  ],
};

/* La suite du livrable, dans son dossier, avec un environnement qui ne lui apprend rien de Mergerie. */
function suite(dossier, fichiers) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(MERGERIE_|NODE_TEST|NODE_OPTIONS|FORGE_|JIRA_|DEPOT_|AGENT)/.test(k)));
  return new Promise((resolve) => {
    const c = spawn(process.execPath, ['--test', '--test-reporter=tap', ...fichiers], { cwd: dossier, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    c.on('exit', (code) => {
      const n = (k) => Number((out.match(new RegExp(`^# ${k} (\\d+)`, 'm')) || [0, -1])[1]);
      // Ce qui a échoué, lisible : chaque « not ok » d'un chemin et son bloc d'erreur.
      const lignes = out.split('\n');
      const echecs = lignes.flatMap((l, i) => (/^\s{4,}not ok /.test(l) ? [lignes.slice(i, i + 40).join('\n')] : [])).join('\n\n');
      resolve({ code, out, echecs, pass: n('pass'), fail: n('fail'), skipped: n('skipped'), tests: n('tests') });
    });
  });
}

describe('Export en code : le livrable tourne seul, et prouve chaque issue', () => {
  let app; let racine; let uids;
  const exporter = async (uid, forge, langue) => {
    const r = await fetch(`${app.base}/api/pipelines/${uid}/export-code?forge=${forge}&lang=${langue}`, { headers: { Authorization: `Bearer ${app.localToken}` } });
    assert.equal(r.status, 200, await r.clone().text());
    const dossier = fs.mkdtempSync(path.join(racine, `${forge}-${langue}-`));
    extraire(Buffer.from(await r.arrayBuffer()), dossier);
    const [nom] = fs.readdirSync(dossier);
    return path.join(dossier, nom);
  };

  before(async () => {
    app = await startApp();
    racine = fs.mkdtempSync(path.join(os.tmpdir(), 'export-kit-'));
    // Les vérificateurs que le pipeline riche nomme : leurs commandes partent dans verificateurs.json.
    // `lint` a une variable : son NOM part (`env`), sa valeur reste sur ce poste.
    for (const [name, commande, base, env] of [['unitaires', 'npm test', 1, null], ['lint', 'npm run lint -- --quiet', 0, 'LINT_NPM_TOKEN=valeur-du-poste-lint']]) {
      const v = await app.api('POST', '/api/verifiers', { name, kind: 'commands', commands: [commande], timeout_s: 300, run_base: base, ...(env ? { env } : {}) });
      assert.equal(v.status, 200, JSON.stringify(v.body));
    }
    const a = (await app.api('POST', '/api/pipelines', { modele: 'ticket-mr', name: 'Ticket vers MR' })).body;
    const b = (await app.api('POST', '/api/pipelines', { name: 'Ticket riche', definition: RICHE })).body;
    uids = { ticketMr: a.uid, riche: b.uid };
    assert.ok(a.uid && b.uid);
    const apercu = (await app.api('GET', `/api/pipelines/${b.uid}/export-code?forge=github&lang=en&apercu=1`)).body;
    assert.deepEqual(apercu.refus, [], 'le pipeline riche s’exporte');
    assert.deepEqual(apercu.retires, [], 'rien n’est retiré');
    assert.deepEqual(apercu.verificateurs, [{ nom: 'unitaires', commandes: ['npm test'] }, { nom: 'lint', commandes: ['npm run lint -- --quiet'] }], 'l’aperçu montre les commandes qui partent');
  });
  after(async () => { if (racine) fs.rmSync(racine, { recursive: true, force: true }); if (app) await app.stop(); });

  const complet = (cas, forge, langue) => test(`${cas}, ${forge}/${langue} : la suite complète du livrable passe`, { timeout: 20 * 60 * 1000 }, async () => {
    const dossier = await exporter(uids[cas], forge, langue);
    assert.equal(fs.statSync(path.join(dossier, 'lancer.sh')).mode & 0o777, 0o755, 'lancer.sh sort exécutable de l’archive');
    const { PATHS } = require(path.join(dossier, 'test', 'chemins.test.js')); // eslint-disable-line global-require, import/no-dynamic-require
    const verifs = JSON.parse(fs.readFileSync(path.join(dossier, 'verificateurs.json'), 'utf8'));
    if (cas === 'riche') {
      assert.deepEqual(verifs, { verificateurs: [
        { nom: 'unitaires', depots: ['*'], commandes: ['npm test'], delai_s: 300, rejouer_sur_base: true },
        { nom: 'lint', depots: ['*'], commandes: ['npm run lint -- --quiet'], delai_s: 300, rejouer_sur_base: false, env: ['LINT_NPM_TOKEN'] },
      ], essais: 2 }, 'les vérificateurs de ce poste, avec leurs commandes et les noms de leurs variables');
      assert.ok(!fs.readFileSync(path.join(dossier, 'verificateurs.json'), 'utf8').includes('valeur-du-poste-lint'), 'jamais la valeur');
    } else assert.deepEqual(verifs, { verificateurs: [], essais: 2 });
    const r = await suite(dossier, ['test/*.test.js']);
    assert.equal(r.fail, 0, r.echecs.slice(0, 12000) || r.out.slice(-6000));
    assert.equal(r.code, 0, r.out.slice(-3000));
    assert.equal(r.skipped, 0, 'aucun test sauté');
    assert.ok(r.pass >= PATHS.length + 10, `chaque chemin a tourné (${r.pass} réussis pour ${PATHS.length} chemins)`);
    // Les garde-fous de sécurité ont bien tourné, pas seulement compté : l'agent qui fuit, git sans hooks, la page.
    for (const nom of ['leaking agent: the tokens it echoes are masked everywhere', 'planted .git in the work tree: no effect on the program', 'git: a .git planted in the work tree', 'git: fail closed', 'git: a nested repository left by the agent', 'git: the review diff shows a gitlink', 'git: a failed pass goes back', 'git: commondir, alternates', 'git: a work tree that is a symlink', 'agent: git run from the agent folder never discovers', 'git: the askpass parses the prompt strictly', 'agent: a background child of the agent is killed', 'agent: a background child holding', 'mask before truncating', 'page: the state needs the token',
      'verifier command: the environment WITHOUT the program\'s secrets', 'verifier command: its output is masked before it is cut', 'verifier command: stopped at its time limit', 'verifiers: verificateurs.json absent or empty gives nothing to run',
      'approval: a yes or a no, nothing else', 'tests: a COUVERT block at the nonce', 'no verificateurs.json: the verification fails, named', 'verificateurs.json changed before --reprendre: the resume is refused',
      'an agent rewriting verificateurs.json changes nothing', 'an answer planted by the agent before the approval is ignored', 'mask: any variable named like a secret', 'agent: claude is denied the .env, verificateurs.json',
      '--ui: the approval answered from the page', 'an approval answered neither yes nor no is asked again']) {
      assert.match(r.out, new RegExp(`^\\s*ok \\d+ - ${nom.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm'), nom);
    }
    assert.match(r.out, /^\s*ok \d+ - \S+ nested repository left → /m, 'un dépôt imbriqué laissé par l’agent : le pas échoue, nommé');
    if (cas === 'ticketMr') assert.match(r.out, /^\s*ok \d+ - diagnostic: the cause of the block at the nonce/m);
    assert.match(r.out, /^\s*ok \d+ - \S+ a command removes its work tree → /m, 'une commande qui supprime son dossier : la vérification échoue');
    assert.match(r.out, /^\s*ok \d+ - \S+ command time limit → /m, 'une commande au-delà de son délai : côté rouge');
    assert.match(r.out, /^\s*ok \d+ - \S+ two repositories, the first fails: the second is coded and pushed → /m, 'un dépôt en échec n’arrête pas les autres');
    assert.match(r.out, /^\s*ok \d+ - verifiers covering no repository of the run: the verification fails → /m, 'des vérificateurs hors des dépôts du lancement : échec, jamais vert');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dossier, 'test', 'non-prouve.json'), 'utf8')), [], 'rien de non prouvé');
  });
  const rapide = (cas, forge, langue) => test(`${cas}, ${forge}/${langue} : la couverture et les tests unitaires du livrable passent`, { timeout: 5 * 60 * 1000 }, async () => {
    const dossier = await exporter(uids[cas], forge, langue);
    const r = await suite(dossier, ['test/couverture.test.js', 'test/unitaires.test.js']);
    assert.equal(r.fail, 0, r.echecs.slice(0, 8000) || r.out.slice(-4000));
    assert.ok(r.pass >= 10, r.out.slice(-2000));
  });

  complet('ticketMr', 'gitlab', 'fr');
  complet('ticketMr', 'github', 'en');
  complet('riche', 'github', 'en');
  complet('riche', 'gitlab', 'fr');
  rapide('ticketMr', 'gitlab', 'en');
});
