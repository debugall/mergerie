'use strict';
/* GIT → « DÉPÔT LOCAL », SUR UN VRAI DÉPÔT, DANS UN VRAI NAVIGATEUR.
 *
 * L'écran manipule le dépôt de l'utilisateur : la vérité se lit donc SUR LE DISQUE (`git status`,
 * `git log`, le contenu des fichiers), jamais dans le texte de l'écran.
 *   - au survol, chaque bouton dit son geste et la commande git exacte qu'il lance ;
 *   - Modifications : groupes par nature, diff d'un fichier suivi et d'un fichier jamais suivi,
 *     filtre qui masque sans décocher ;
 *   - annuler : confirmé, sauvegardé, rétabli par le toast puis par le bandeau ; un rétablissement
 *     qui écraserait un fichier retouché depuis est refusé ;
 *   - indexer, commiter, pousser (le dépôt nu reçoit le commit) ;
 *   - stash : mettre de côté une sélection, relire, réappliquer et retirer ; un stash en conflit
 *     reste appliqué avec ses conflits, et « Abandonner » défait ce qu'il a touché ; supprimer ;
 *   - historique : se placer sur un commit puis revenir, créer une branche, revert, ramener la
 *     branche (soft, puis hard) et rétablir ;
 *   - changer de branche depuis l'en-tête : les modifications suivent, git refuse s'il écraserait ;
 *     une branche distante est créée en local ;
 *   - merger une branche depuis l'en-tête, résoudre dans l'outil à trois volets (flèches, « les
 *     deux », annuler / refaire), appliquer, terminer le merge ; régler un conflit d'un côté entier,
 *     abandonner un merge ;
 *   - l'historique d'un fichier : depuis le détail d'une modification, ses vues, récupérer une version ;
 *   - le serveur refuse un chemin qui n'est pas dans le statut.
 *
 * Un seul `startApp()`, un seul navigateur ; les tests s'enchaînent dans l'ordre. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, git, poserIdentiteGit, attendreServeur, navigateurDispo, lancerNavigateur,
  MSG_NAVIGATEUR, afficherMenusOptionnels,
} = require('./helpers/app');

const { dispo } = navigateurDispo();
const INITIAL = 'const a = 1;\nmodule.exports = { a };\n';
const MODIFIE = 'const a = 1;\nconst neuf = 42;\nmodule.exports = { a, neuf };\n';

describe('Git → Dépôt local', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let distant; let dir; let idRacine;
  const erreurs = [];
  const lire = (rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
  const existe = (rel) => fs.existsSync(path.join(dir, rel));
  const g = (...a) => git(dir, a);
  const statut = () => g('status', '--porcelain').split('\n').filter(Boolean).sort();
  const nbStashs = () => g('stash', 'list').split('\n').filter(Boolean).length;
  /* Pendant que le serveur travaille, le disque passe par des états intermédiaires : `git checkout`
     efface puis réécrit un fichier, `git status` bute sur l'`index.lock` d'une opération en cours.
     Une lecture qui échoue là n'est pas un échec : la condition n'est simplement pas encore vraie.
     (Invisible ici, systématique sur le runner à 2 cœurs, plus lent.) */
  const surDisque = (cond, quoi) => attendreServeur(async () => { try { return await cond(); } catch { return false; } }, quoi, 15000);

  before(async () => {
    app = await startApp();
    await app.configure();
    const racine = path.join(app.dataDir, 'postes');
    fs.mkdirSync(racine, { recursive: true });
    distant = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'rem-')));
    git(racine, ['clone', distant.bare, 'proj']);
    dir = path.join(racine, 'proj');
    poserIdentiteGit(dir);
    // Du travail en cours de chaque nature.
    fs.writeFileSync(path.join(dir, 'src/app.js'), MODIFIE);
    fs.rmSync(path.join(dir, 'README.md'));
    fs.mkdirSync(path.join(dir, 'lib'));
    fs.writeFileSync(path.join(dir, 'lib/nouveau.js'), 'module.exports = 1;\n');
    g('add', 'lib/nouveau.js');
    fs.mkdirSync(path.join(dir, 'notes'));
    fs.writeFileSync(path.join(dir, 'notes/idee.txt'), 'une idée\n');
    idRacine = (await app.api('POST', '/api/local-roots', { path: racine, label: 'postes' })).body.id;
    assert.ok(idRacine);

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await afficherMenusOptionnels(page);
    await page.goto(app.base);
    await page.locator('nav button[data-tab="git"]').click();
    await page.waitForSelector('#tab-git.active');
    await page.locator('#tab-git .subnav [data-gsub="local"]').click();
    await page.waitForSelector('#gsub-local.active #atlGrille .atl-fichier');
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  /* ---------------------------------------------------------------- outils ---- */

  const ligne = (p) => page.locator(`#atlGrille .atl-fichier[data-path="${p}"]`);
  async function cocher(...chemins) {
    for (const p of chemins) await ligne(p).locator('.atl-coche').click();
  }
  async function confirmer({ cocherCase = false } = {}) {
    await page.waitForSelector('#confirmModal:not([hidden])');
    if (cocherCase) await page.locator('#confirmCheck').check();
    await page.locator('#confirmOk').click();
  }
  async function relire() {
    await page.locator('#atlRelire').click();
    await page.waitForFunction(() => !document.querySelector('#atlRelire[disabled]'));
  }
  async function onglet(cle) {
    await page.locator(`#atlCorps [data-atab="${cle}"]`).click();
    await page.waitForSelector(`#atlCorps [data-atab="${cle}"].active`);
  }
  const toastContient = (re) => page.waitForFunction((src) => [...document.querySelectorAll('#toasts .toast')]
    .some((t) => new RegExp(src, 'i').test(t.textContent)), re.source);
  // Les chemins listés, groupe par groupe : { 'Modifiés': ['src/app.js'], … }.
  const groupes = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#atlGrille .atl-groupe')]
    .map((s) => [s.querySelector('h4').firstChild.textContent.trim(), [...s.querySelectorAll('.atl-fichier')].map((l) => l.dataset.path)])));
  const ouvrirCommit = async (sujet) => {
    await page.locator('#atlLogListe .atl-commit-ligne', { hasText: sujet }).first().locator('.atl-ouvrir').click();
    await page.waitForFunction((s) => (document.querySelector('#atlDetail .atl-commit-message') || {}).textContent === s, sujet);
  };

  /* ----------------------------------------------------------------- tests ---- */

  test('les fichiers en cours sont groupés par nature, et chacun montre son diff', async () => {
    assert.deepEqual(await groupes(), {
      'Modifiés': ['src/app.js'], 'Ajoutés': ['lib/nouveau.js'], 'Supprimés': ['README.md'], 'Nouveaux, jamais suivis': ['notes/idee.txt'],
    });
    assert.match(await page.locator('#atlCorps [data-atab="modifs"]').textContent(), /4/);
    assert.equal(await page.locator('#atlCorps [data-combo="atl-branche-choix"]').inputValue(), 'main', 'la branche actuelle en tête');
    assert.equal(await ligne('lib/nouveau.js').locator('.atl-indexe').count(), 1, 'un fichier indexé le dit');

    await ligne('src/app.js').locator('.atl-ouvrir').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#atlDetail .dl-row.add')].some((r) => r.textContent.includes('const neuf = 42')));
    await ligne('notes/idee.txt').locator('.atl-ouvrir').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#atlDetail .dl-row.add')].some((r) => r.textContent.includes('une idée')));
  });

  test('le filtre masque des lignes sans en décocher aucune', async () => {
    await cocher('src/app.js');
    await page.locator('#atlFiltre').fill('notes');
    await page.waitForFunction(() => document.querySelector('#atlGrille .atl-fichier[data-path="src/app.js"]').hidden);
    assert.equal(await ligne('src/app.js').locator('.atl-coche').isChecked(), true);
    assert.match(await page.locator('#atlCompte').textContent(), /1 fichier coché/);
    await page.locator('#atlFiltre').fill('');
    await cocher('src/app.js');       // décoché : on repart d'une sélection vide
  });

  /* PAR DOSSIER : un arbre, un dossier à un seul sous-dossier fondu avec lui ; cocher un dossier coche ses fichiers,
     sous-dossiers compris (les visibles, comme « Tout cocher »), et sa case dit « en partie ». */
  test('grouper par dossier : cocher un dossier coche tous ses fichiers, sous-dossiers compris', async () => {
    fs.mkdirSync(path.join(dir, 'src/core/a'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src/core/a/x.js'), 'x\n');
    fs.writeFileSync(path.join(dir, 'src/core/a/y.js'), 'y\n');
    await relire();
    await page.locator('#atlParDossier').click();
    await page.waitForSelector('#atlGrille .atl-dossier');
    const arbre = () => page.evaluate(() => [...document.querySelectorAll('#atlGrille .atl-dossier, #atlGrille .atl-fichier')]
      .map((l) => (l.dataset.dossier != null ? `[${l.dataset.dossier}]` : l.dataset.path)));
    assert.deepEqual(await arbre(), ['[lib]', 'lib/nouveau.js', '[notes]', 'notes/idee.txt', '[src]', '[src/core/a]',
      'src/core/a/x.js', 'src/core/a/y.js', 'src/app.js', 'README.md']);
    assert.equal((await page.locator('#atlGrille .atl-dossier[data-dossier="src/core/a"] code').textContent()).trim(), 'core/a', 'deux étages fondus en un');
    assert.equal((await ligne('src/core/a/x.js').locator('code').textContent()).trim(), 'x.js', 'sous son dossier, le nom seul');

    const caseDe = (d) => page.locator(`#atlGrille .atl-dossier[data-dossier="${d}"] .atl-coche-dossier`);
    await caseDe('src').click();
    for (const p of ['src/app.js', 'src/core/a/x.js', 'src/core/a/y.js']) assert.equal(await ligne(p).locator('.atl-coche').isChecked(), true, p);
    assert.equal(await ligne('lib/nouveau.js').locator('.atl-coche').isChecked(), false);
    assert.match(await page.locator('#atlCompte').textContent(), /3 fichiers cochés/);
    assert.equal(await caseDe('src/core/a').isChecked(), true, 'le sous-dossier suit');

    await cocher('src/core/a/x.js');   // décoché
    const partiel = (d) => page.locator(`#atlGrille .atl-dossier[data-dossier="${d}"] .atl-coche-dossier`).evaluate((c) => c.indeterminate);
    assert.equal(await partiel('src'), true, 'en partie');
    assert.equal(await partiel('src/core/a'), true);
    await caseDe('src').click();       // en partie → tout coché
    assert.equal(await ligne('src/core/a/x.js').locator('.atl-coche').isChecked(), true);
    await caseDe('src').click();       // tout décoché
    assert.match(await page.locator('#atlCompte').textContent(), /Tout cocher/);

    // Le filtre masque le dossier vide de résultats, et un dossier ne coche que ce qui se voit.
    await page.locator('#atlFiltre').fill('x.js');
    await page.waitForFunction(() => document.querySelector('#atlGrille .atl-dossier[data-dossier="lib"]').hidden);
    await caseDe('src').click();
    assert.equal(await ligne('src/core/a/x.js').locator('.atl-coche').isChecked(), true);
    assert.equal(await ligne('src/core/a/y.js').locator('.atl-coche').isChecked(), false, 'masqué, pas coché');
    await page.locator('#atlFiltre').fill('');
    await cocher('src/core/a/x.js');

    // Le choix se garde ; le retirer rend les sections par nature.
    await page.reload();
    await page.locator('nav button[data-tab="git"]').click();
    await page.locator('#tab-git .subnav [data-gsub="local"]').click();
    await page.waitForSelector('#gsub-local.active #atlGrille .atl-dossier');
    await page.locator('#atlParDossier').click();
    await page.waitForFunction(() => !document.querySelector('#atlGrille .atl-dossier'));
    fs.rmSync(path.join(dir, 'src/core'), { recursive: true });
    await relire();
    assert.deepEqual(await groupes(), {
      'Modifiés': ['src/app.js'], 'Ajoutés': ['lib/nouveau.js'], 'Supprimés': ['README.md'], 'Nouveaux, jamais suivis': ['notes/idee.txt'],
    });
  });

  /* La bulle dit le geste, PUIS la commande exacte — avec les fichiers cochés, le message tapé. */
  /* Survoler fait défiler la page jusqu'au bouton s'il le faut, et TOUT défilement referme la bulle
     (elle est en position fixe) : un défilement qui arrive après le survol la referme aussitôt.
     On amène donc le bouton à l'écran d'abord, et l'on resurvole tant que la bulle n'est pas là. */
  const bulle = async (sel) => {
    await page.locator(sel).scrollIntoViewIfNeeded();
    const ouverte = (s) => document.querySelector('#tip.on') && document.querySelector('#tip .tip-cmd') && document.querySelector(s).matches(':hover');
    for (let essai = 0; ; essai++) {
      await page.mouse.move(0, 0);
      await page.locator(sel).hover();
      try { await page.waitForFunction(ouverte, sel, { timeout: 2000 }); break; }
      catch (e) { if (essai >= 4) throw e; }
    }
    return page.evaluate(() => ({
      texte: document.querySelector('#tip').firstChild.textContent,
      cmd: document.querySelector('#tip .tip-cmd').textContent,
    }));
  };

  test('au survol, chaque bouton dit ce qu’il fait et la commande qu’il lance', async () => {
    let b = await bulle('#atlPousser');
    assert.match(b.texte, /origin\/main/);
    assert.equal(b.cmd, 'git push');
    assert.equal((await bulle('#atlTirer')).cmd, 'git pull --ff-only --no-rebase');

    b = await bulle('#atlGrille [data-atl-sel="annuler"]');
    assert.equal(b.cmd, 'git checkout -q HEAD -- <fichiers cochés>', 'sans sélection, la place des fichiers');
    await cocher('src/app.js', 'notes/idee.txt');
    b = await bulle('#atlGrille [data-atl-sel="annuler"]');
    assert.match(b.texte, /dernier commit/);
    assert.equal(b.cmd, 'git checkout -q HEAD -- src/app.js\nrm notes/idee.txt');
    assert.equal((await bulle('#atlGrille [data-atl-sel="indexer"]')).cmd, 'git add -A -- src/app.js notes/idee.txt');
    assert.equal((await bulle('#atlGrille [data-atl-sel="stash"]')).cmd, 'git stash push --include-untracked -- src/app.js notes/idee.txt');
    await cocher('src/app.js', 'notes/idee.txt');

    await page.locator('#atlMessage').fill('mon "message"');
    assert.equal((await bulle('#atlCommit')).cmd, 'git add -A -- <fichiers cochés>\ngit commit -q -m "mon \\"message\\"" --only -- <fichiers cochés>');
    await page.locator('#atlMessage').fill('');
    await page.mouse.move(0, 0);
  });

  test('annuler deux fichiers : confirmé, sauvegardé, puis rétabli par le toast', async () => {
    await cocher('src/app.js', 'notes/idee.txt');
    await page.locator('#atlGrille [data-atl-sel="annuler"]').click();
    assert.match(await page.locator('#confirmBody').textContent(), /src\/app\.js[\s\S]*notes\/idee\.txt/);
    await confirmer();
    await surDisque(() => lire('src/app.js') === INITIAL && !existe('notes/idee.txt'), 'les deux fichiers annulés sur le disque');
    assert.equal(existe('notes'), false, 'le dossier devenu vide disparaît aussi');
    await page.waitForFunction(() => !document.querySelector('#atlGrille .atl-fichier[data-path="src/app.js"]'));

    await page.locator('#toasts .toast-btn').last().click();
    await surDisque(() => lire('src/app.js') === MODIFIE && existe('notes/idee.txt'), 'rétablis depuis la sauvegarde');
    await page.waitForSelector('#atlGrille .atl-fichier[data-path="notes/idee.txt"]');
  });

  test('le bandeau des sauvegardes rétablit aussi, et refuse un fichier retouché depuis', async () => {
    await ligne('src/app.js').locator('.atl-ouvrir').click();
    await page.waitForSelector('#atlDetail [data-atl-un="annuler"]');
    await page.locator('#atlDetail [data-atl-un="annuler"]').click();
    await confirmer();
    await surDisque(() => lire('src/app.js') === INITIAL, 'src/app.js annulé');

    fs.writeFileSync(path.join(dir, 'src/app.js'), 'retouché depuis\n');
    await relire();
    await page.locator('#atlCorps .atl-sauvegardes summary').click();
    await page.locator('#atlCorps [data-atl-retablir]').first().click();
    await toastContient(/retouchés depuis/);
    assert.equal(lire('src/app.js'), 'retouché depuis\n', 'le nouveau travail n’est pas écrasé');

    g('checkout', '--', 'src/app.js');
    await relire();
    if (!await page.locator('#atlCorps .atl-sauvegardes[open]').count()) await page.locator('#atlCorps .atl-sauvegardes summary').click();
    await page.locator('#atlCorps [data-atl-retablir]').first().click();
    await surDisque(() => lire('src/app.js') === MODIFIE, 'rétabli depuis le bandeau');
    await page.waitForFunction(() => !document.querySelector('#atlCorps .atl-sauvegardes'));
  });

  test('commiter les fichiers cochés, et eux seuls, puis pousser : le dépôt distant reçoit le commit', async () => {
    await page.waitForSelector('#atlGrille .atl-fichier[data-path="src/app.js"]');
    // README.md supprimé ET indexé, mais pas coché : il doit rester indexé, hors du commit.
    g('add', 'README.md');
    await relire();
    assert.ok(await page.locator('#atlCommit').isDisabled(), 'rien de coché : rien à commiter');
    // src/app.js n'est PAS indexé : le cocher suffit.
    await cocher('src/app.js', 'lib/nouveau.js');
    await page.waitForFunction(() => !document.querySelector('#atlCommit[disabled]'));
    assert.match(await page.locator('#atlCommitCompte').textContent(), /2 fichiers cochés/);
    assert.equal((await bulle('#atlCommit')).cmd.split('\n')[0], 'git add -A -- src/app.js lib/nouveau.js');

    await page.locator('#atlMessage').fill('app : la constante neuf');
    await page.locator('#atlCommit').click();
    await surDisque(() => g('log', '-1', '--format=%s').trim() === 'app : la constante neuf', 'le commit existe');
    assert.deepEqual(g('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort(), ['lib/nouveau.js', 'src/app.js']);
    assert.ok(statut().includes('D  README.md'), 'README.md toujours indexé, hors du commit');
    assert.ok(statut().some((l) => l.startsWith('?? notes/')), 'le fichier neuf non coché n’a pas bougé');
    g('reset', '-q', '--', 'README.md');          // les tests suivants l'attendent supprimé, non indexé
    await page.waitForFunction(() => document.querySelector('#atlMessage') && document.querySelector('#atlMessage').value === '');
    await page.waitForFunction(() => /↑ 1/.test(document.querySelector('#atlCorps .atl-tete').textContent));

    await page.locator('#atlPousser').click();
    const head = g('rev-parse', 'HEAD').trim();
    await surDisque(() => git(distant.bare, ['rev-parse', 'main']).trim() === head, 'main poussée vers le dépôt nu');
    await page.waitForFunction(() => /↑ 0/.test(document.querySelector('#atlCorps .atl-tete').textContent));
  });

  test('stash : mettre de côté une sélection, la relire, la réappliquer et la retirer', async () => {
    await cocher('notes/idee.txt');
    await page.locator('#atlGrille [data-atl-sel="stash"]').click();
    await surDisque(() => !existe('notes/idee.txt') && nbStashs() === 1, 'le fichier nouveau est dans le stash');
    assert.ok(statut().includes(' D README.md'), 'le reste du travail n’a pas bougé');

    await onglet('stash');
    await page.locator('#atlStashListe .atl-stash .atl-ouvrir').first().click();
    await page.waitForFunction(() => /notes\/idee\.txt/.test((document.querySelector('#atlDetail') || {}).textContent || ''));
    await page.locator('#atlDetail [data-atl-stash="pop"]').click();
    await surDisque(() => existe('notes/idee.txt') && nbStashs() === 0, 'réappliqué et retiré');
    await page.waitForSelector('#atlStashListe .atl-vide');
  });

  test('un stash en conflit reste appliqué avec ses conflits ; « Abandonner » défait ce qu’il a touché ; puis on le supprime', async () => {
    fs.writeFileSync(path.join(dir, 'src/app.js'), 'version du stash\n');
    g('stash', 'push', '-m', 'conflit à venir', '--', 'src/app.js');
    fs.writeFileSync(path.join(dir, 'src/app.js'), 'version commitée\n');
    g('commit', '-q', '-m', 'app : autre version', '--', 'src/app.js');
    const avant = statut();
    await relire();
    await onglet('stash');
    await page.locator('#atlStashListe .atl-stash .atl-ouvrir').first().click();
    await page.waitForSelector('#atlDetail [data-atl-stash="appliquer"]');
    await page.locator('#atlDetail [data-atl-stash="appliquer"]').click();
    await toastContient(/Stash appliqué avec 1 conflit/);
    assert.ok(statut().includes('UU src/app.js'), 'le conflit est là, à résoudre');
    await page.waitForFunction(() => /Stash « conflit à venir »/.test((document.querySelector('#atlCorps .atl-operation') || {}).textContent || ''));
    await page.waitForSelector('#atlGrille .atl-fichier[data-path="src/app.js"] [data-atl-fusion]');
    assert.ok(await page.locator('#atlOpTerminer').isDisabled(), 'on ne termine pas avec un conflit ouvert');
    await page.locator('#atlOpAbandonner').click();
    await confirmer();
    await surDisque(() => JSON.stringify(statut()) === JSON.stringify(avant), 'le stash défait, le reste intact');
    assert.equal(lire('src/app.js'), 'version commitée\n');
    assert.equal(nbStashs(), 1, 'le stash est toujours là');
    await page.waitForFunction(() => !document.querySelector('#atlCorps .atl-operation'));

    await onglet('stash');
    await page.locator('#atlStashListe .atl-stash .atl-ouvrir').first().click();
    await page.waitForSelector('#atlDetail [data-atl-stash="supprimer"]');
    await page.locator('#atlDetail [data-atl-stash="supprimer"]').click();
    await confirmer();
    await surDisque(() => nbStashs() === 0, 'stash supprimé');
  });

  test('historique : se placer sur un commit, puis revenir sur la branche', async () => {
    g('checkout', '--', 'README.md');            // l'arbre suivi doit être propre pour partir
    // Deux tags sur « init », un léger et un annoté : tous deux montrés, à part des branches.
    g('tag', 'v0.1', distant.mainSha); g('tag', '-a', 'v0.1-annote', '-m', 'annoté', distant.mainSha);
    await relire();
    await onglet('historique');
    await page.waitForSelector('#atlLogListe .atl-commit-ligne');
    const sujets = await page.locator('#atlLogListe .atl-commit-sujet').allTextContents();
    assert.deepEqual(sujets, ['app : autre version', 'app : la constante neuf', 'init']);
    assert.equal(await page.locator('#atlLogListe .atl-non-pousse').count(), 1, 'seul le dernier commit n’est pas poussé');
    // Chaque ligne dit son état : les deux commits que origin/main contient sont marqués « poussé ».
    const etats = await page.locator('#atlLogListe .atl-commit-ligne').evaluateAll((ls) => ls.map((l) =>
      (l.querySelector('.atl-pousse') ? 'poussé' : (l.querySelector('.atl-non-pousse') ? 'non poussé' : '?'))));
    assert.deepEqual(etats, ['non poussé', 'poussé', 'poussé']);
    /* Chaque ligne dit où est le commit : les branches et tags qui le CONTIENNENT, arrivés juste
       après la liste. Tous les commits sont sur main ; la pointe de main (HEAD) est marquée. */
    await page.waitForFunction(() => [...document.querySelectorAll('#atlLogListe [data-contenant]')].every((el) => el.querySelector('.atl-branche')));
    const branchesDe = (l) => l.locator('.atl-contenant .atl-branche').allTextContents().then((xs) => xs.map((x) => x.trim()));
    for (const l of await page.locator('#atlLogListe .atl-commit-ligne').all()) assert.ok((await branchesDe(l)).includes('main'));
    assert.equal(await page.locator('#atlLogListe .atl-commit-ligne').first().locator('.atl-branche.is-pointe', { hasText: /^main$/ }).count(), 1, 'main pointe sur le dernier commit');
    const ligneInit = page.locator('#atlLogListe .atl-commit-ligne', { hasText: 'init' });
    assert.deepEqual((await ligneInit.locator('.atl-tag').allTextContents()).map((x) => x.trim()).sort(), ['v0.1', 'v0.1-annote']);
    assert.ok(!/tag:/.test(await ligneInit.textContent()), 'plus de « tag: » brut parmi les branches');
    assert.equal(await page.locator('#atlLogListe .atl-tag').count(), 2, 'les commits d’après init ne sont pas dans ses tags');

    await ouvrirCommit('init');
    // Le détail montre le SHA complet, à copier tel quel, et l'état poussé du commit.
    assert.equal((await page.locator('#atlDetail .atl-sha-complet code').textContent()).trim(), distant.mainSha);
    assert.equal(await page.locator('#atlDetail .atl-sha-complet').getAttribute('data-copy-txt'), distant.mainSha);
    assert.equal(await page.locator('#atlDetail .atl-commit-tete .atl-pousse').count(), 1);
    await page.locator('#atlContenantDetail .atl-tag').first().waitFor();
    assert.deepEqual((await page.locator('#atlContenantDetail .atl-tag').allTextContents()).map((x) => x.trim()).sort(), ['v0.1', 'v0.1-annote']);
    assert.ok((await page.locator('#atlContenantDetail .atl-branche').allTextContents()).map((x) => x.trim()).includes('main'));
    g('tag', '-d', 'v0.1', 'v0.1-annote');       // les tests suivants comptent les tags du dépôt
    const court = distant.mainSha.slice(0, 7);
    assert.equal((await bulle('#atlDetail [data-atl-log="seplacer"]')).cmd, `git checkout -q --detach ${court}`);
    assert.match((await bulle('#atlDetail [data-atl-log="reset"]')).cmd, new RegExp(`^git reset -q --soft ${court}\\n.*git reset -q --hard ${court}$`));
    await page.locator('#atlDetail [data-atl-log="seplacer"]').click();
    await confirmer();
    await surDisque(() => g('rev-parse', '--abbrev-ref', 'HEAD').trim() === 'HEAD', 'HEAD détachée');
    await page.waitForSelector('#atlCorps .atl-bandeau');
    await page.locator('#atlRetour').click();
    await surDisque(() => g('rev-parse', '--abbrev-ref', 'HEAD').trim() === 'main', 'de retour sur main');
    await page.waitForFunction(() => !document.querySelector('#atlCorps .atl-bandeau'));
  });

  test('chercher, créer une branche ici, revert', async () => {
    await onglet('historique');
    await page.locator('#atlLogQ').fill('constante');
    await page.waitForFunction(() => [...document.querySelectorAll('#atlLogListe .atl-commit-sujet')].map((e) => e.textContent).join('|') === 'app : la constante neuf');
    await page.locator('#atlLogQ').fill('');
    await page.waitForFunction(() => document.querySelectorAll('#atlLogListe .atl-commit-ligne').length === 3);

    await ouvrirCommit('init');
    await page.locator('#atlDetail [data-atl-log="branche"]').click();
    await page.locator('#atlBrancheNom').fill('essai/depuis-init');
    await page.locator('#atlBrancheForm button[type="submit"]').click();
    await surDisque(() => g('branch', '--show-current').trim() === 'essai/depuis-init', 'branche créée et sortie');
    assert.equal(g('rev-parse', 'HEAD').trim(), distant.mainSha);
    g('checkout', '-q', 'main');

    await relire();
    await onglet('historique');
    await ouvrirCommit('app : autre version');
    await page.locator('#atlDetail [data-atl-log="revert"]').click();
    await confirmer();
    await surDisque(() => /^Revert "app : autre version"/.test(g('log', '-1', '--format=%s').trim()), 'commit de revert créé');
    assert.equal(lire('src/app.js'), MODIFIE);
  });

  test('ramener la branche à un commit : soft, rétabli ; puis hard, rétabli depuis le bandeau', async () => {
    const depart = g('rev-parse', 'HEAD').trim();
    await relire();
    await onglet('historique');
    await ouvrirCommit('init');
    await page.locator('#atlDetail [data-atl-log="reset"]').click();
    assert.match(await page.locator('#confirmText').textContent(), /3 commits quittent la branche/);
    await confirmer();
    await surDisque(() => g('rev-parse', 'HEAD').trim() === distant.mainSha, 'branche ramenée (soft)');
    assert.ok(g('diff', '--cached', '--name-only').includes('src/app.js'), 'soft : les changements restent, indexés');
    /* LE TOAST DE CE GESTE, pas « le dernier » : le disque a changé avant que l'écran n'ait reçu la réponse — sur un
       runner lent, le dernier toast est encore celui du geste précédent (12 s), et son « Annuler » défait autre chose. */
    const toastSoft = page.locator('#toasts .toast', { hasText: /ramenée à .*conservés/i });
    await toastSoft.waitFor();
    await toastSoft.locator('.toast-btn').click();
    await surDisque(() => g('rev-parse', 'HEAD').trim() === depart, 'soft rétabli');

    fs.writeFileSync(path.join(dir, 'src/app.js'), 'travail en cours\n');
    await relire();
    await onglet('historique');
    await ouvrirCommit('init');
    await page.locator('#atlDetail [data-atl-log="reset"]').click();
    await confirmer({ cocherCase: true });
    // La seconde confirmation : un fichier modifié sera écrasé.
    await page.waitForFunction(() => /Écraser/.test(document.querySelector('#confirmTitle').textContent)
      && !document.querySelector('#confirmModal').hidden);
    await confirmer();
    await surDisque(() => g('rev-parse', 'HEAD').trim() === distant.mainSha && lire('src/app.js') === INITIAL, 'branche ramenée (hard)');

    /* Le bandeau liste DÉJÀ des sauvegardes des tests d'avant : tant que l'écran ne s'est pas relu après le
       « hard », son premier « Rétablir » est une ancienne sauvegarde — la rétablir défait un autre geste et
       laisse le dépôt faux pour la suite du fichier. On vise donc la sauvegarde du « hard », par son id. */
    const hard = (await app.api('GET', `/api/git/atelier/etat?root_id=${idRacine}&name=proj`)).body.sauvegardes
      .find((s) => s.head && s.mode === 'hard');
    assert.ok(hard, 'la sauvegarde du hard est listée');
    const bouton = page.locator(`#atlCorps [data-atl-retablir="${hard.id}"]`);
    await bouton.waitFor({ state: 'attached' });
    if (!await page.locator('#atlCorps .atl-sauvegardes[open]').count()) await page.locator('#atlCorps .atl-sauvegardes summary').click();
    await bouton.click();
    await surDisque(() => g('rev-parse', 'HEAD').trim() === depart && lire('src/app.js') === 'travail en cours\n', 'hard rétabli');
  });

  test('changer de branche depuis l’en-tête : refusé si un fichier serait écrasé, sinon les modifications suivent ; une distante est créée en local', async () => {
    // État laissé par le test précédent : sur main, src/app.js modifié ; essai/depuis-init existe.
    g('push', '-q', 'origin', `${distant.mainSha}:refs/heads/feature-distante`);
    g('fetch', '-q', 'origin');
    fs.writeFileSync(path.join(dir, 'README.md'), 'readme retouché\n');
    await relire();
    const choix = '#atlCorps [data-combo="atl-branche-choix"]';
    assert.equal(await page.locator(choix).inputValue(), 'main');
    assert.equal((await bulle('#atlCorps .atl-branche-box > svg')).cmd, 'git switch <branche>');
    // La liste dépliée n'a pas la bulle par-dessus : ni au focus du champ, ni au survol des options.
    await page.locator(choix).click();
    const opt = page.locator('#atlCorps .atl-branche-box .combo-opt').first();
    await opt.waitFor();
    await opt.hover();
    await page.waitForFunction(() => !document.querySelector('#tip.on'));
    await page.keyboard.press('Escape');
    const choisir = async (filtre, valeur) => {
      await page.locator(choix).click();
      await page.locator(choix).fill(filtre);
      await page.locator(`#atlCorps .combo-opt[data-v="${valeur}"]`).click();
    };

    // src/app.js diffère entre main et init : git refuse, rien ne bouge.
    await choisir('essai', 'L:essai/depuis-init');
    await toastContient(/src\/app\.js/);
    assert.equal(g('branch', '--show-current').trim(), 'main');
    assert.equal(lire('src/app.js'), 'travail en cours\n');

    g('checkout', '--', 'src/app.js');
    await relire();
    await choisir('essai', 'L:essai/depuis-init');
    await surDisque(() => g('branch', '--show-current').trim() === 'essai/depuis-init', 'sur essai/depuis-init');
    assert.equal(lire('README.md'), 'readme retouché\n', 'la modification a suivi');
    await toastContient(/1 fichier modifié a suivi/);
    await page.waitForFunction((s) => document.querySelector(s).value === 'essai/depuis-init', choix);

    await choisir('feature', 'R:origin/feature-distante');
    await surDisque(() => g('branch', '--show-current').trim() === 'feature-distante', 'branche distante créée en local');
    assert.equal(g('rev-parse', '--abbrev-ref', '@{u}').trim(), 'origin/feature-distante');
    assert.equal(lire('README.md'), 'readme retouché\n');
    g('checkout', '-q', '--', 'README.md');
    g('checkout', '-q', 'main');
  });

  /* Un conflit construit sur le disque : `fusion.txt` change à la ligne 2 des deux côtés (conflit),
     main change aussi la ligne 4 et la branche ajoute une ligne 6 (sans conflit). */
  const FUS_BASE = 'un\ndeux\ntrois\nquatre\ncinq\n';
  function preparerConflit(branche) {
    fs.writeFileSync(path.join(dir, 'fusion.txt'), FUS_BASE);
    g('add', 'fusion.txt'); g('commit', '-q', '-m', `fusion : base pour ${branche}`);
    g('checkout', '-q', '-b', branche);
    fs.writeFileSync(path.join(dir, 'fusion.txt'), 'un\nDEUX-theme\ntrois\nquatre\ncinq\nsix\n');
    g('commit', '-q', '-am', 'fusion : côté thème');
    g('checkout', '-q', 'main');
    fs.writeFileSync(path.join(dir, 'fusion.txt'), 'un\nDEUX-main\ntrois\nQUATRE\ncinq\n');
    g('commit', '-q', '-am', 'fusion : côté main');
  }
  const enMerge = () => { try { g('rev-parse', '-q', '--verify', 'MERGE_HEAD'); return true; } catch { return false; } };
  const valeurMilieu = () => page.locator('#atlFusTexte').inputValue();
  async function mergerDepuisLEntete(branche) {
    await page.locator('#atlMergerOuvrir').click();
    await page.locator('#atlCorps [data-combo="atl-merger-src"]').click();
    await page.locator('#atlCorps [data-combo="atl-merger-src"]').fill(branche);
    await page.locator(`#atlCorps .combo-opt[data-v="L:${branche}"]`).click();
    assert.equal((await bulle('#atlMerger')).cmd, `git merge --no-edit ${branche}`);
    await page.locator('#atlMerger').click();
    await surDisque(() => enMerge(), 'merge arrêté sur le conflit');
    await page.waitForSelector('#atlGrille .atl-fichier[data-path="fusion.txt"] [data-atl-fusion]');
  }

  test('merger une branche, résoudre dans les trois volets (flèches, les deux, Ctrl+Z), appliquer, terminer', async () => {
    preparerConflit('theme');
    await relire();
    await mergerDepuisLEntete('theme');
    assert.match(await page.locator('#atlCorps .atl-operation').textContent(), /Merge de theme dans main en cours\..*1 fichier en conflit/s);

    // Un clic sur le fichier en conflit ouvre l'outil ; le non-conflictuel est déjà appliqué.
    await page.locator('#atlGrille .atl-fichier[data-path="fusion.txt"] .atl-ouvrir').click();
    await page.waitForSelector('#atlFusTexte');
    assert.match(await page.locator('#atlFusionModal .atl-fus-titre').first().textContent(), /Ta version — main/);
    assert.match(await page.locator('#atlFusionModal .atl-fus-titre').last().textContent(), /Leur version — theme/);
    assert.equal(await valeurMilieu(), 'un\ndeux\ntrois\nQUATRE\ncinq\nsix\n', 'l’ancêtre au milieu, les changements sans conflit appliqués');
    await page.waitForFunction(() => /1 conflit restant/.test(document.querySelector('#atlFusCompte').textContent));

    await page.locator('#atlFusLienG [data-fus-prendre="g"]').click();
    await page.waitForFunction(() => document.querySelector('#atlFusTexte').value.includes('DEUX-main'));
    // Les flèches se redessinent à l'image suivante : l'autre côté propose maintenant de s'AJOUTER.
    await page.waitForFunction(() => /Ajouter aussi/.test((document.querySelector('#atlFusLienD [data-fus-prendre="d"]') || { dataset: {} }).dataset.tip || ''));
    await page.locator('#atlFusLienD [data-fus-prendre="d"]').click();
    await page.waitForFunction(() => /Tout est résolu/.test(document.querySelector('#atlFusCompte').textContent));
    assert.equal(await valeurMilieu(), 'un\nDEUX-main\nDEUX-theme\ntrois\nQUATRE\ncinq\nsix\n');

    await page.keyboard.press('ControlOrMeta+z');
    await page.waitForFunction(() => !document.querySelector('#atlFusTexte').value.includes('DEUX-theme'));
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await page.waitForFunction(() => document.querySelector('#atlFusTexte').value.includes('DEUX-theme'));

    await page.locator('#atlFusAppliquer').click();
    await page.waitForSelector('#atlFusionModal', { state: 'hidden' });
    await surDisque(() => lire('fusion.txt') === 'un\nDEUX-main\nDEUX-theme\ntrois\nQUATRE\ncinq\nsix\n', 'résultat écrit');
    assert.ok(statut().includes('M  fusion.txt'), 'indexé : résolu');
    await page.waitForFunction(() => /Tous les conflits sont résolus/.test((document.querySelector('#atlCorps .atl-operation') || {}).textContent || ''));
    // Comme `git commit` au terminal : le message préparé par git, la liste des conflits en commentaire.
    await page.waitForFunction(() => /# Conflicts:/.test(document.querySelector('#atlMessage').value));
    const propose = await page.locator('#atlMessage').inputValue();
    assert.match(propose, /^Merge branch 'theme'/);
    assert.match(propose, /#\s+fusion\.txt/, 'le fichier qui était en conflit est listé');
    assert.equal(await page.locator('#atlCommit').isDisabled(), false, 'le commit termine le merge, sans case à cocher');
    assert.equal((await bulle('#atlOpTerminer')).cmd, 'git commit --no-edit --cleanup=whitespace');
    await page.locator('#atlOpTerminer').click();
    await surDisque(() => !enMerge(), 'merge terminé');
    assert.equal(g('rev-list', '--parents', '-n1', 'HEAD').trim().split(' ').length, 3, 'un commit de merge');
    assert.equal(g('log', '-1', '--format=%B').trim(), "Merge branch 'theme'\n\n# Conflicts:\n#\tfusion.txt", 'la liste des conflits reste dans le message, comme PhpStorm');
    await page.waitForFunction(() => !document.querySelector('#atlCorps .atl-operation'));
    await page.waitForFunction(() => document.querySelector('#atlMessage').value === '', 'le message du merge s’en va avec lui');
  });

  /* Le geste du terminal : conflits résolus, `git commit` — message pré-rempli, retouché, et TOUT l'index part. */
  test('conflits résolus : « Commiter » termine le merge avec le message retouché, l’index entier, la liste des conflits gardée', async () => {
    preparerConflit('theme3');
    await relire();
    await mergerDepuisLEntete('theme3');
    fs.writeFileSync(path.join(dir, 'fusion.txt'), 'un\nDEUX-résolu\ntrois\nQUATRE\ncinq\nsix\n');
    g('add', 'fusion.txt');
    await relire();
    await page.waitForFunction(() => /# Conflicts:/.test(document.querySelector('#atlMessage').value)
      && !document.querySelector('#atlCommit').disabled);
    assert.match(await page.locator('#atlCommitCompte').textContent(), /Tout l’index/);
    assert.match((await bulle('#atlCommit')).cmd, /^git commit -q --cleanup=whitespace -m "Merge branch 'theme3'/);
    const propose = await page.locator('#atlMessage').inputValue();
    await page.locator('#atlMessage').fill(propose.replace("Merge branch 'theme3'", 'Merge theme3 : DEUX résolu à la main'));
    await page.locator('#atlCommit').click();
    await surDisque(() => !enMerge(), 'merge terminé par le commit');
    assert.equal(g('rev-list', '--parents', '-n1', 'HEAD').trim().split(' ').length, 3, 'un commit de merge');
    assert.equal(g('log', '-1', '--format=%B').trim(), 'Merge theme3 : DEUX résolu à la main\n\n# Conflicts:\n#\tfusion.txt');
    assert.deepEqual(statut().filter((l) => !l.startsWith('??')), [], 'tout l’index est parti');
    await page.waitForFunction(() => document.querySelector('#atlMessage').value === '');
  });

  test('un conflit se règle aussi d’un côté entier ; un merge s’abandonne', async () => {
    preparerConflit('theme2');
    const depart = g('rev-parse', 'HEAD').trim();
    await relire();
    await mergerDepuisLEntete('theme2');
    await page.locator('#atlGrille .atl-fichier[data-path="fusion.txt"] [data-atl-garder="theirs"]').click();
    await page.waitForFunction(() => /Garder leur version/.test(document.querySelector('#confirmTitle').textContent) && !document.querySelector('#confirmModal').hidden);
    assert.match(await page.locator('#confirmText').textContent(), /\(theme2\)/, 'la confirmation nomme le côté gardé');
    await page.locator('#confirmCancel').click();
    await page.waitForSelector('#confirmModal', { state: 'hidden' });
    assert.ok(statut().includes('UU fusion.txt'), 'refusé : rien n’a bougé');
    await page.locator('#atlGrille .atl-fichier[data-path="fusion.txt"] [data-atl-garder="theirs"]').click();
    await confirmer();
    await surDisque(() => lire('fusion.txt') === 'un\nDEUX-theme\ntrois\nquatre\ncinq\nsix\n' && statut().includes('M  fusion.txt'), 'leur version gardée, indexée');
    await page.waitForSelector('#atlOpAbandonner');
    await page.locator('#atlOpAbandonner').click();
    await confirmer();
    await surDisque(() => !enMerge() && lire('fusion.txt') === 'un\nDEUX-main\ntrois\nQUATRE\ncinq\n', 'merge abandonné');
    assert.equal(g('rev-parse', 'HEAD').trim(), depart);
    assert.deepEqual(statut().filter((l) => !l.startsWith('??')), [], 'rien de suivi ne reste modifié');
  });

  test('l’historique d’un fichier : depuis une modification, ses vues, récupérer une version', async () => {
    fs.writeFileSync(path.join(dir, 'fusion.txt'), 'travail en cours\n');
    /* Un tag posé sur « fusion : base pour theme » : ce commit est DANS ce tag, ses descendants non. */
    const base = g('log', '--follow', '--format=%H %s', 'HEAD', '--', 'fusion.txt').split('\n').find((l) => l.endsWith(' fusion : base pour theme')).split(' ')[0];
    g('tag', 'fich-v1', base);
    /* Un commit qui touche le fichier sur une AUTRE branche seulement, posé dans un worktree à part
       (la copie de travail ne change pas de branche) : l'historique du fichier le montre, marqué
       « hors de main ». */
    const wt = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'fich-ailleurs-'));
    fs.rmdirSync(wt);
    g('worktree', 'add', '-q', '-b', 'fich-ailleurs', wt, 'HEAD');
    fs.writeFileSync(path.join(wt, 'fusion.txt'), 'ailleurs\n');
    git(wt, ['commit', '-q', '-am', 'fusion : sur une autre branche']);
    g('worktree', 'remove', '--force', wt);
    const contiennent = g('for-each-ref', '--contains', base, '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean).sort();
    await relire();
    await onglet('modifs');
    await ligne('fusion.txt').locator('.atl-ouvrir').click();
    await page.locator('#atlDetail [data-atl-histo="fusion.txt"]').click();
    await page.waitForSelector('#atlCorps [data-atab="historique"].active');
    await page.waitForFunction(() => document.querySelectorAll('#atlLogListe [data-fich-commit]').length >= 4);
    const sujets = await page.locator('#atlLogListe .atl-commit-sujet').allTextContents();
    assert.ok(sujets.includes('fusion : base pour theme') && sujets.includes('fusion : côté thème'), sujets.join(' | '));
    assert.ok(!sujets.includes('app : autre version'), 'seulement les commits du fichier');
    assert.equal(await page.locator('#atlCorps [data-combo="atl-fich-choix"]').inputValue(), 'fusion.txt');

    // Chaque ligne dit où se trouve cette version : branches et tags qui contiennent le commit.
    // Le sujet EXACT : « fusion : base pour theme2 » existe aussi.
    const ligneDe = (sujet) => page.locator('#atlLogListe .atl-commit-ligne').filter({ has: page.locator('.atl-commit-sujet', { hasText: new RegExp(`^${sujet}$`) }) }).first();
    const ligneBase = ligneDe('fusion : base pour theme');
    await ligneBase.locator('.atl-contenant .atl-tag', { hasText: 'fich-v1' }).waitFor();
    assert.equal(await ligneBase.locator('.atl-contenant .atl-branche').first().textContent(), 'main', 'la branche courante en tête');
    const ligneTheme = ligneDe('fusion : côté thème');
    // Toutes branches confondues : le commit de fich-ailleurs est là, et dit qu'il n'est pas sur main.
    const ligneAilleurs = ligneDe('fusion : sur une autre branche');
    await ligneAilleurs.locator('.atl-contenant .atl-branche', { hasText: 'fich-ailleurs' }).waitFor();
    assert.equal(await ligneAilleurs.locator('.atl-ailleurs').textContent(), 'hors de main');
    assert.equal(await ligneBase.locator('.atl-ailleurs').count(), 0, 'un commit de main n’est pas marqué');

    // La recherche parmi les commits du fichier (sujet, auteur, SHA), sans casse même accentuée.
    const sujetsFich = () => page.locator('#atlLogListe .atl-commit-sujet').allTextContents();
    const nbAvant = (await sujetsFich()).length;
    await page.locator('#atlFichQ').fill('CÔTÉ THÈME');
    await page.waitForFunction(() => { const s = [...document.querySelectorAll('#atlLogListe .atl-commit-sujet')].map((x) => x.textContent); return s.length && s.every((t) => t === 'fusion : côté thème'); });
    await page.locator('#atlFichQ').fill('introuvable-xyz');
    await page.waitForFunction(() => /Aucun commit de ce fichier ne correspond/.test(document.querySelector('#atlLogListe').textContent));
    await page.locator('#atlFichQ').fill('');
    await page.waitForFunction((n) => document.querySelectorAll('#atlLogListe .atl-commit-sujet').length === n, nbAvant);
    await ligneTheme.locator('.atl-contenant .atl-branche').first().waitFor();
    assert.equal(await ligneTheme.locator('.atl-contenant .atl-tag', { hasText: 'fich-v1' }).count(), 0, 'un descendant n’est pas dans le tag');

    await ligneBase.locator('.atl-ouvrir').click();
    await page.waitForSelector('#atlFichVue .atl-diff');
    // Le détail donne les listes entières.
    const detail = page.locator('#atlContenantDetail');
    await detail.locator('.atl-tag', { hasText: 'fich-v1' }).waitFor();
    const noms = (await detail.locator('.atl-branche').allTextContents()).filter((n) => !n.includes('/'));
    assert.deepEqual(noms.sort(), contiennent);
    await page.locator('#atlDetail [data-fich-vue="version"]').click();
    await page.waitForFunction((t) => (document.querySelector('#atlFichVue .atl-fich-code') || {}).textContent === t, FUS_BASE.replace(/\n$/, ''));
    await page.locator('#atlDetail [data-fich-vue="actuel"]').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#atlFichVue .dl-row.add')].some((r) => r.textContent.includes('travail en cours')));

    await page.locator('#atlDetail [data-fich-geste="recuperer"]').click();
    await confirmer();
    await surDisque(() => lire('fusion.txt') === FUS_BASE, 'version récupérée');
    assert.ok(statut().includes('M  fusion.txt'), 'récupérée et indexée');
    await page.locator('#toasts .toast-btn').last().click();
    await surDisque(() => lire('fusion.txt') === 'travail en cours\n', 'rétablie par le toast');
    g('checkout', '-q', 'HEAD', '--', 'fusion.txt');
    g('tag', '-d', 'fich-v1');
    g('branch', '-D', 'fich-ailleurs');
  });

  test('l’onglet Fichiers : l’arbre et ses statuts, le contenu coloré, sur disque ou sur une branche, l’historique, la recherche', async () => {
    fs.writeFileSync(path.join(dir, 'src/app.js'), 'const vu = "dans l’arbre";\n');
    fs.mkdirSync(path.join(dir, 'docs/guide'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'docs/guide/intro.md'), '# intro\n');
    await relire();
    await onglet('fichiers');
    const fichierArbre = (p) => page.locator(`#atlArbre [data-arb-path="${p}"]`);
    // Les dossiers qui portent un changement s'ouvrent seuls, avec leur pastille ; les fichiers ont la leur.
    await fichierArbre('src/app.js').waitFor();
    await fichierArbre('docs/guide/intro.md').waitFor();
    assert.equal((await fichierArbre('src/app.js').locator('.atl-nat').textContent()).trim(), 'M');
    assert.equal((await fichierArbre('docs/guide/intro.md').locator('.atl-nat').textContent()).trim(), '?');
    assert.equal(await page.locator('#atlArbre details[data-arb-dir="src"] > summary .atl-arb-modifie').count(), 1);

    // Le contenu sur le disque, coloré comme dans la visionneuse des merge requests.
    await fichierArbre('src/app.js').click();
    await page.waitForFunction(() => (document.querySelector('#atlArbVue .atl-fich-code') || {}).textContent === 'const vu = "dans l’arbre";');
    assert.equal(await page.locator('#atlArbVue .atl-fich-code .c-kw').first().textContent(), 'const');
    assert.equal(await page.locator('#atlArbVue .atl-fich-code .c-str').count(), 1);

    // Le même fichier sur une autre branche, sans s'y placer.
    const ref = '#atlArbDetail [data-combo="atl-arb-ref"]';
    await page.locator(ref).click();
    await page.locator(ref).fill('essai');
    await page.locator('#atlArbDetail .combo-opt[data-v="essai/depuis-init"]').click();
    await page.waitForFunction((t) => (document.querySelector('#atlArbVue .atl-fich-code') || {}).textContent === t, INITIAL.replace(/\n$/, ''));
    assert.equal(g('branch', '--show-current').trim(), 'main', 'on n’a pas changé de branche');
    await page.locator(ref).click();
    await page.locator('#atlArbDetail .combo-opt[data-v=""]').click();
    await page.waitForFunction(() => ((document.querySelector('#atlArbVue .atl-fich-code') || {}).textContent || '').startsWith('const vu'));

    // Son historique, dans le même volet.
    await page.locator('#atlArbDetail [data-arb-vue="historique"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#atlArbDetail #atlLogListe [data-fich-commit]').length >= 2);
    // Sa recherche est là aussi, et la liste a de la hauteur.
    assert.equal(await page.locator('#atlArbDetail #atlFichQ').count(), 1);
    assert.equal(await page.locator('#atlArbDetail #atlLogListe').evaluate((el) => getComputedStyle(el).maxHeight), '440px');
    await page.locator('#atlArbDetail #atlLogListe .atl-ouvrir').first().click();
    await page.waitForSelector('#atlArbDetail #atlFichVue .atl-diff');
    assert.ok(await page.locator('#atlCorps [data-atab="fichiers"].active').count(), 'toujours dans l’onglet Fichiers');

    // La recherche aplatit l'arbre.
    await page.locator('#atlArbQ').fill('intro');
    await page.waitForFunction(() => [...document.querySelectorAll('#atlArbre [data-arb-path]')].map((b) => b.dataset.arbPath).join() === 'docs/guide/intro.md');
    // À la IntelliJ : les lettres dans l'ordre, pas forcément côte à côte, le nom avant le chemin, les lettres marquées.
    await page.locator('#atlArbQ').fill('itrmd');
    await page.waitForFunction(() => (document.querySelector('#atlArbre [data-arb-path]') || {}).dataset?.arbPath === 'docs/guide/intro.md');
    assert.equal(await page.locator('#atlArbre [data-arb-path="docs/guide/intro.md"] .atl-flou-mark').allInnerTexts().then((l) => l.join('')), 'itrmd');
    await page.locator('#atlArbQ').fill('apjs');
    await page.waitForFunction(() => (document.querySelector('#atlArbre [data-arb-path]') || {}).dataset?.arbPath === 'src/app.js');
    await page.locator('#atlArbQ').fill('');
    await fichierArbre('src/app.js').waitFor();

    // « Voir la modification » mène à l'onglet Modifications, sur ce fichier.
    await page.locator('#atlArbDetail [data-arb-vue="contenu"]').click();
    await page.locator('#atlArbDetail [data-arb-modif="src/app.js"]').click();
    await page.waitForSelector('#atlGrille .atl-fichier.active[data-path="src/app.js"]');

    // L'onglet Historique, lui, montre toujours la branche entière.
    await onglet('historique');
    await page.waitForFunction(() => document.querySelectorAll('#atlLogListe .atl-commit-ligne').length >= 2);

    const q = `root_id=${idRacine}&name=proj`;
    assert.equal((await app.api('GET', `/api/git/atelier/contenu?${q}&path=src/app.js&ref=${encodeURIComponent('--output=/tmp/x')}`)).status, 404);
    assert.ok((await app.api('GET', `/api/git/atelier/contenu?${q}&path=${encodeURIComponent('../x')}`)).status >= 400);
    g('checkout', '-q', '--', 'src/app.js');
    fs.rmSync(path.join(dir, 'docs'), { recursive: true });
  });

  test('plein écran : toute la zone par-dessus l’application, Échap en sort sauf si une modale s’ouvre par-dessus', async () => {
    const fixe = () => page.evaluate(() => getComputedStyle(document.querySelector('#atlCorps')).position === 'fixed');
    await page.locator('#atlPleinEcran').click();
    await page.waitForSelector('#atlCorps.atl-plein-ecran #atlPleinEcran[aria-pressed="true"]');
    assert.ok(await fixe());
    // L'onglet et le geste restent utilisables : une confirmation s'ouvre au-dessus, Échap la ferme seule.
    fs.writeFileSync(path.join(dir, 'src/app.js'), 'plein écran\n');
    await relire();
    await onglet('modifs');
    await cocher('src/app.js');
    await page.locator('#atlCorps [data-atl-sel="annuler"]').click();
    await page.waitForSelector('#confirmModal:not([hidden])');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#confirmModal', { state: 'hidden' });
    assert.ok(await fixe(), 'toujours en plein écran');
    assert.equal(lire('src/app.js'), 'plein écran\n', 'rien d’annulé');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#atlCorps:not(.atl-plein-ecran) #atlPleinEcran[aria-pressed="false"]');
    assert.ok(!await fixe());
    await cocher('src/app.js');
    g('checkout', '-q', '--', 'src/app.js');
    await relire();
  });

  test('tirer : la branche reçoit en avance rapide ce qu’un autre a poussé', async () => {
    g('push', '-q', 'origin', 'main');
    const autre = path.join(app.dataDir, 'autre-clone');
    git(app.dataDir, ['clone', '-q', distant.bare, autre]);
    poserIdentiteGit(autre);
    fs.writeFileSync(path.join(autre, 'tire.txt'), 'venu d’ailleurs\n');
    git(autre, ['add', 'tire.txt']); git(autre, ['commit', '-q', '-m', 'tire : un commit d’ailleurs']); git(autre, ['push', '-q', 'origin', 'HEAD:main']);
    g('fetch', '-q', 'origin');
    await relire();
    await page.waitForFunction(() => /↓ 1/.test(document.querySelector('#atlCorps .atl-tete').textContent));
    assert.equal((await bulle('#atlTirer')).cmd, 'git pull --ff-only --no-rebase');
    await page.locator('#atlTirer').click();
    await surDisque(() => existe('tire.txt') && lire('tire.txt') === 'venu d’ailleurs\n', 'le commit tiré est là');
    await page.waitForFunction(() => /↓ 0/.test(document.querySelector('#atlCorps .atl-tete').textContent));
  });

  /* UNE BRANCHE QUI A DIVERGÉ : des commits ici qu'origin n'a pas, et l'inverse. L'avance rapide est impossible ;
     « Tirer… » ouvre le choix — rebaser (historique linéaire) ou fusionner (commit de merge) —, un conflit passe à
     l'outil de résolution, et un arbre modifié est refusé. */
  test('tirer une branche qui a divergé : rebaser, fusionner, un conflit repris par le bandeau, un arbre modifié refusé', async () => {
    const autre = path.join(app.dataDir, 'autre-clone');
    const traces = statut().filter((l) => !l.startsWith('??'));
    if (traces.length) g('stash', 'push', '-q');   // le travail laissé par les tests d'avant, rendu à la fin
    const diverger = (nom, fichier = nom) => {
      git(autre, ['pull', '-q', '--no-rebase', 'origin', 'main']);
      fs.writeFileSync(path.join(autre, `${fichier}.txt`), `${nom} là-bas\n`);
      git(autre, ['add', '-A']); git(autre, ['commit', '-q', '-m', `${nom} : là-bas`]); git(autre, ['push', '-q', 'origin', 'HEAD:main']);
      fs.writeFileSync(path.join(dir, `${fichier === nom ? `${nom}-ici` : fichier}.txt`), `${nom} ici\n`);
      g('add', '-A', '--', `${fichier === nom ? `${nom}-ici` : fichier}.txt`); g('commit', '-q', '-m', `${nom} : ici`);
      g('fetch', '-q', 'origin');
    };

    // 1. Rebaser.
    diverger('rebase1');
    await relire();
    await page.waitForFunction(() => /↑ 1/.test(document.querySelector('#atlCorps .atl-tete').textContent)
      && /↓ 1/.test(document.querySelector('#atlCorps .atl-tete').textContent));
    assert.match(await page.locator('#atlTirer').textContent(), /Tirer…/);
    await page.locator('#atlTirer').click();
    await page.locator('#atlTirerForm').waitFor();
    assert.match(await page.locator('#atlTirerForm').textContent(), /1 commit ici que origin\/main n’a pas, et 1 là-bas/);
    assert.equal((await bulle('#atlTirerForm [data-atl-tirer="rebase"]')).cmd, 'git pull --rebase --no-autostash');
    assert.equal((await bulle('#atlTirerForm [data-atl-tirer="merge"]')).cmd, 'git pull --no-rebase --no-ff --no-edit');
    await page.locator('#atlTirerForm [data-atl-tirer="rebase"]').click();
    await surDisque(() => g('log', '-1', '--format=%s').trim() === 'rebase1 : ici' && g('rev-parse', 'HEAD~1').trim() === g('rev-parse', 'origin/main').trim(),
      'le commit local rejoué par-dessus origin/main');
    assert.ok(existe('rebase1.txt'), 'le commit d’origin est là');
    await toastContient(/rejoués par-dessus l’amont/);
    await page.waitForFunction(() => /↓ 0/.test(document.querySelector('#atlCorps .atl-tete').textContent) && !document.querySelector('#atlTirerForm'));
    assert.match(await page.locator('#atlCorps .atl-sauvegardes summary').textContent(), /\d/);
    assert.match(await page.locator('#atlCorps .atl-sauvegardes').textContent(), /Avant le rebase sur l’amont/);
    g('push', '-q', 'origin', 'main');

    // 2. Fusionner.
    diverger('merge1');
    await relire();
    await page.waitForFunction(() => /↓ 1/.test(document.querySelector('#atlCorps .atl-tete').textContent));
    await page.locator('#atlTirer').click();
    await page.locator('#atlTirerForm [data-atl-tirer="merge"]').click();
    await surDisque(() => g('rev-list', '--parents', '-n1', 'HEAD').trim().split(' ').length === 3, 'un commit de merge');
    assert.ok(existe('merge1.txt') && existe('merge1-ici.txt'));
    await toastContient(/commit de merge créé/);
    g('push', '-q', 'origin', 'main');

    // 3. Un conflit : le même fichier des deux côtés. Le rebase s'arrête, le bandeau d'opération le reprend.
    diverger('conflit1', 'conflit-commun');
    await relire();
    await page.waitForFunction(() => /↓ 1/.test(document.querySelector('#atlCorps .atl-tete').textContent));
    const avant = g('rev-parse', 'HEAD').trim();
    await page.locator('#atlTirer').click();
    await page.locator('#atlTirerForm [data-atl-tirer="rebase"]').click();
    await toastContient(/Le rebase s’arrête sur 1 conflit/);
    await page.waitForFunction(() => /Rebase/.test((document.querySelector('#atlCorps .atl-operation') || {}).textContent || ''));
    await page.locator('#atlOpAbandonner').click();
    await confirmer();
    await surDisque(() => !fs.existsSync(path.join(dir, '.git', 'rebase-merge')) && g('rev-parse', 'HEAD').trim() === avant, 'rebase abandonné, rien perdu');

    // 4. Un fichier suivi modifié : refusé, rien ne bouge ; un mode inconnu aussi.
    fs.appendFileSync(path.join(dir, 'conflit-commun.txt'), 'en cours\n');
    const corps = { root_id: idRacine, name: 'proj' };
    const r = await app.api('POST', '/api/git/atelier/tirer', { ...corps, mode: 'merge' });
    assert.notEqual(r.status, 200);
    assert.match(r.body.error || r.text, /modifications en cours/);
    assert.equal(g('rev-parse', 'HEAD').trim(), avant);
    assert.equal((await app.api('POST', '/api/git/atelier/tirer', { ...corps, mode: 'force' })).status >= 400, true);
    // L'avance rapide sur une branche divergée : refusée en le disant, pas avec le message brut de git.
    const ff = await app.api('POST', '/api/git/atelier/tirer', corps);
    assert.match(ff.body.error || ff.text, /a divergé/);
    g('checkout', '-q', '--', 'conflit-commun.txt');
    g('reset', '-q', '--hard', 'origin/main');
    if (traces.length) g('stash', 'pop', '-q');
    await relire();
  });

  /* UNE OPÉRATION LANCÉE AILLEURS : un rebase arrêté sur un conflit dans le terminal. L'écran la reconnaît,
     la nomme, et la mène au bout — résoudre (ici, en gardant le commit rejoué), puis « Continuer ». */
  test('un rebase lancé dans le terminal : le bandeau le reprend, on résout, « Continuer » le termine', async () => {
    preparerConflit('rebase-src');
    g('checkout', '-q', 'rebase-src');
    assert.throws(() => g('rebase', 'main'), 'le rebase s’arrête sur le conflit');
    const enRebase = () => fs.existsSync(path.join(dir, '.git', 'rebase-merge')) || fs.existsSync(path.join(dir, '.git', 'rebase-apply'));
    await relire();
    await page.waitForFunction(() => /Rebase de rebase-src sur main/.test((document.querySelector('#atlCorps .atl-operation') || {}).textContent || ''));
    assert.match(await page.locator('#atlOpTerminer').textContent(), /Continuer/);
    assert.ok(await page.locator('#atlOpTerminer').isDisabled(), 'tant qu’un conflit reste, on ne continue pas');
    await onglet('modifs');
    await page.locator('#atlGrille .atl-fichier[data-path="fusion.txt"] [data-atl-garder="theirs"]').click();
    await confirmer();
    await surDisque(() => statut().includes('M  fusion.txt'), 'résolu, indexé');
    await page.waitForSelector('#atlOpTerminer:not([disabled])');
    await page.locator('#atlOpTerminer').click();
    await surDisque(() => !enRebase(), 'rebase terminé');
    assert.equal(g('branch', '--show-current').trim(), 'rebase-src');
    assert.equal(lire('fusion.txt'), 'un\nDEUX-theme\ntrois\nquatre\ncinq\nsix\n');
    assert.equal(g('log', '-1', '--format=%s').trim(), 'fusion : côté thème', 'le commit rejoué est au bout');
    assert.equal(g('rev-parse', 'HEAD~1').trim(), g('rev-parse', 'main').trim(), 'posé sur main');
    await page.waitForFunction(() => !document.querySelector('#atlCorps .atl-operation'));
    g('checkout', '-q', 'main');
    await relire();
  });

  /* UN CONFLIT SANS TEXTE : modifié ici, supprimé de l'autre côté. L'arbre le marque, « Résoudre… » l'ouvre
     depuis l'onglet Fichiers, et l'outil propose une version entière ou la suppression. */
  test('un fichier supprimé d’un côté : repéré dans l’arbre, réglé en entier dans l’outil, le merge se termine', async () => {
    fs.writeFileSync(path.join(dir, 'sup.txt'), 'base\n');
    g('add', 'sup.txt'); g('commit', '-q', '-m', 'sup : base');
    g('checkout', '-q', '-b', 'sup-src'); g('rm', '-q', 'sup.txt'); g('commit', '-q', '-m', 'sup : supprimé');
    g('checkout', '-q', 'main');
    fs.writeFileSync(path.join(dir, 'sup.txt'), 'modifié ici\n');
    g('commit', '-q', '-am', 'sup : modifié');
    assert.throws(() => g('merge', '--no-edit', 'sup-src'));
    await relire();
    await onglet('fichiers');
    const ligneArbre = page.locator('#atlArbre [data-arb-path="sup.txt"]');
    await ligneArbre.waitFor();
    assert.equal((await ligneArbre.locator('.atl-nat').textContent()).trim(), 'U');
    await ligneArbre.click();
    await page.locator('#atlArbDetail [data-atl-fusion="sup.txt"]').click();
    await page.waitForSelector('#atlFusionModal .atl-fus-binaire');
    assert.match(await page.locator('#atlFusionModal .atl-fus-binaire').textContent(), /supprimé du leur/);
    await page.locator('#atlFusionModal [data-fus-garder="theirs"]').click();
    await confirmer();
    await surDisque(() => !existe('sup.txt') && statut().includes('D  sup.txt'), 'la suppression gardée, indexée');
    await page.waitForSelector('#atlOpTerminer:not([disabled])');
    await page.locator('#atlOpTerminer').click();
    await surDisque(() => !enMerge(), 'merge terminé');
    assert.equal(g('rev-list', '--parents', '-n1', 'HEAD').trim().split(' ').length, 3);
  });

  test('l’arbre : un dossier fermé se remplit à l’ouverture et reste comme on l’a laissé ; un fichier supprimé le dit', async () => {
    fs.mkdirSync(path.join(dir, 'outils'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'outils/x.js'), 'module.exports = 1;\n');
    fs.writeFileSync(path.join(dir, 'efface.md'), '# efface\n');
    g('add', 'outils/x.js', 'efface.md'); g('commit', '-q', '-m', 'arbre : un dossier et un fichier');
    fs.rmSync(path.join(dir, 'efface.md'));
    await relire();
    await onglet('fichiers');
    const dossierOutils = page.locator('#atlArbre details[data-arb-dir="outils"]');
    await dossierOutils.waitFor();
    assert.equal(await dossierOutils.evaluate((d) => d.open), false, 'sans changement : fermé');
    assert.equal(await dossierOutils.locator('.tree-children > *').count(), 0, 'fermé : son contenu n’est pas dans la page');
    await dossierOutils.locator('summary').click();
    await page.locator('#atlArbre [data-arb-path="outils/x.js"]').waitFor();
    await relire();
    await page.locator('#atlArbre [data-arb-path="outils/x.js"]').waitFor();
    assert.equal(await page.locator('#atlArbre details[data-arb-dir="outils"]').evaluate((d) => d.open), true, 'ouvert à la main : le reste');

    const efface = page.locator('#atlArbre [data-arb-path="efface.md"]');
    assert.equal((await efface.locator('.atl-nat').textContent()).trim(), 'D');
    await efface.click();
    await page.waitForFunction(() => /plus dans la copie de travail/.test((document.querySelector('#atlArbVue') || {}).textContent || ''));
    g('checkout', '-q', '--', 'efface.md');
    await relire();
  });

  test('le serveur refuse un chemin qui n’est pas dans le statut', async () => {
    const corps = { root_id: idRacine, name: 'proj' };
    const r1 = await app.api('POST', '/api/git/atelier/annuler', { ...corps, paths: ['../../etc/passwd'] });
    assert.equal(r1.status, 409);
    const r2 = await app.api('GET', `/api/git/atelier/diff?root_id=${idRacine}&name=proj&path=${encodeURIComponent('../x')}`);
    assert.equal(r2.status, 409);
    const r3 = await app.api('GET', `/api/git/atelier/etat?root_id=${idRacine}&name=${encodeURIComponent('../proj')}`);
    assert.equal(r3.status, 400);
  });

  /* Un commit dont le diff dépasse la limite : il disait « diff trop gros » d'un bloc, sans même le nom des fichiers.
     Chaque fichier garde sa ligne ; seul celui qui ne tient plus perd son diff. « Tout replier » / « Tout déplier ». */
  test('un commit trop gros : chaque fichier garde son nom, seul le trop gros perd son diff ; tout replier, tout déplier', async () => {
    fs.writeFileSync(path.join(dir, 'petit.txt'), 'petit\n');
    fs.writeFileSync(path.join(dir, 'gros.txt'), Array.from({ length: 30000 }, (_, i) => `ligne ${i} ${'x'.repeat(20)}`).join('\n'));
    g('add', 'petit.txt', 'gros.txt'); g('commit', '-q', '-m', 'un commit trop gros');
    await page.evaluate(() => atlLogReinit());       // une recherche laissée par un test d'avant filtrerait la liste
    await relire();
    await onglet('historique');
    await ouvrirCommit('un commit trop gros');
    const fichiers = () => page.locator('#atlDetail details.atl-diff-fichier');
    assert.deepEqual((await fichiers().locator('summary').allTextContents()).map((x) => x.trim()).sort(), ['gros.txt', 'petit.txt']);
    assert.match(await fichiers().filter({ hasText: 'gros.txt' }).textContent(), /trop gros pour être affiché pour ce fichier/);
    assert.match(await fichiers().filter({ hasText: 'petit.txt' }).locator('.atl-diff').textContent(), /petit/, 'le petit garde son diff');

    const bouton = page.locator('#atlDetail [data-atl-diff-replier]');
    assert.equal((await bouton.textContent()).trim(), 'Tout replier');
    await bouton.click();
    await page.waitForFunction(() => [...document.querySelectorAll('#atlDetail details.atl-diff-fichier')].every((d) => !d.open));
    assert.equal((await bouton.textContent()).trim(), 'Tout déplier');
    await bouton.click();
    await page.waitForFunction(() => [...document.querySelectorAll('#atlDetail details.atl-diff-fichier')].every((d) => d.open));
    assert.equal((await bouton.textContent()).trim(), 'Tout replier');
  });

  /* Un cherry-pick de DEUX commits arrêté sur le premier : « Terminer » le commite avec la liste des conflits (un
     `--continue` seul l'aurait retirée), puis applique le second. */
  test('cherry-pick de deux commits en conflit : Terminer garde la liste des conflits et applique la suite', async () => {
    preparerConflit('theme4');
    g('checkout', '-q', 'theme4');
    fs.writeFileSync(path.join(dir, 'suite.txt'), 'suite\n');
    g('add', 'suite.txt'); g('commit', '-q', '-m', 'theme4 : la suite');
    g('checkout', '-q', 'main');
    const depart = g('rev-parse', 'HEAD').trim();
    try { g('cherry-pick', 'main..theme4'); } catch { /* arrêté sur le conflit, voulu */ }
    assert.ok(fs.existsSync(path.join(dir, '.git', 'CHERRY_PICK_HEAD')), 'arrêté sur le premier commit');
    fs.writeFileSync(path.join(dir, 'fusion.txt'), 'un\nDEUX-cp\ntrois\nQUATRE\ncinq\n');
    g('add', 'fusion.txt');
    const r = await app.api('POST', '/api/git/atelier/continuer', { root_id: idRacine, name: 'proj', message: "fusion : côté thème, repris\n\n# Conflicts:\n#\tfusion.txt" });
    assert.equal(r.status, 200, r.text);
    assert.equal(g('rev-list', '--count', `${depart}..HEAD`).trim(), '2', 'les deux commits sont appliqués');
    assert.equal(g('log', '-1', '--format=%s').trim(), 'theme4 : la suite');
    assert.equal(g('log', '-1', '--format=%B', 'HEAD~1').trim(), 'fusion : côté thème, repris\n\n# Conflicts:\n#\tfusion.txt');
    assert.ok(!fs.existsSync(path.join(dir, '.git', 'sequencer')), 'la séquence est finie');
    await relire();
  });

  /* « FICHIER ENTIER » depuis le diff de Modifications : l'onglet Fichiers, ce fichier choisi et visible (dossier fermé
     à la main rouvert, filtre vidé), tout son contenu sur le disque ; « Voir la modification » ramène au diff. */
  test('depuis un diff, « Fichier entier » ouvre le fichier dans l’onglet Fichiers, et l’on en revient', async () => {
    const rel = 'entier/profond/long.txt';
    fs.mkdirSync(path.join(dir, 'entier/profond'), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), Array.from({ length: 300 }, (_, i) => `ligne ${i + 1}`).join('\n') + '\n');
    try {
      // Le dossier fermé à la main et un filtre qui ne le montre pas : le geste doit lever les deux.
      await onglet('fichiers');
      await page.locator('#atlArbQ').fill('rien-ne-correspond');
      await page.evaluate(() => { ATL_ARB.dirs.entier = false; });   // eslint-disable-line no-undef
      await relire();
      await onglet('modifs');
      await ligne(rel).locator('.atl-ouvrir').click();
      await page.locator('#atlDetail [data-atl-entier]').click();
      await page.waitForSelector('#atlCorps [data-atab="fichiers"].active');
      const choisi = page.locator(`#atlArbre [data-arb-path="${rel}"].active`);
      await choisi.waitFor({ state: 'visible' });
      assert.equal(await page.locator('#atlArbQ').inputValue(), '', 'filtre vidé');
      await page.waitForFunction(() => /ligne 300$/.test((document.querySelector('#atlArbVue .atl-fich-code') || {}).textContent || ''));
      assert.match(await page.locator('#atlArbVue .atl-fich-code').textContent(), /^ligne 1\n/);

      await page.locator('#atlArbDetail [data-arb-modif]').click();
      await page.waitForSelector('#atlCorps [data-atab="modifs"].active');
      await page.waitForFunction(() => [...document.querySelectorAll('#atlDetail .dl-row.add')].some((r) => r.textContent.includes('ligne 300')));
    } finally {
      fs.rmSync(path.join(dir, 'entier'), { recursive: true, force: true });
    }
  });

  test('aucune erreur JavaScript', () => {
    assert.deepEqual(erreurs, []);
  });
});
