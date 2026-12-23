'use strict';
/* Harnais de bout en bout : dossier de données jetable, faux GitLab/Jira, serveur
   Express lancé EN PROCESSUS sur un port libre.

   Deux règles importantes :
   - l'environnement (MERGERIE_DATA_DIR, COPILOT_DRY_RUN, PORT) doit être posé AVANT le
     premier `require('../../src/...')`, car paths.js lit MERGERIE_DATA_DIR au chargement ;
   - le vrai binaire copilot n'est jamais appelé (dry-run) : les rapports produits
     sont les rapports mock déterministes de copilot.js. */

/* LE CLIENT FERME LE PREMIER UNE CONNEXION INACTIVE. Par défaut un serveur Node la coupe à 5 s et `fetch` (undici) à
   4 s : sous la charge de la suite, la boucle d'événements prend du retard, les deux se croisent, et une requête part
   sur une connexion que le serveur vient de fermer — `fetch failed (ECONNRESET)`, puis des tests annulés en cascade,
   au hasard des fichiers. Tout serveur créé dans un processus de test (l'application, le faux GitLab, le faux
   GitHub, les registres…) garde donc ses connexions 65 s : c'est toujours le client qui ferme. */
const http = require('http');
const creerServeur = http.createServer;
http.createServer = function createServerSansCoupure(...args) {
  const srv = creerServeur.apply(this, args);
  srv.keepAliveTimeout = 65000;
  srv.headersTimeout = 66000;
  return srv;
};

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const mock = require('./mock-gitlab');
const mockGh = require('./mock-github');

const ROOT = path.resolve(__dirname, '..', '..');

/* ATTENDRE UNE CONDITION CÔTÉ SERVEUR, depuis Node — jamais depuis la page.
 *
 * `page.waitForFunction(async () => …)` NE FONCTIONNE PAS : Playwright ne déroule pas la
 * promesse rendue, il la voit comme une valeur « truthy » et rend la main au premier tour. Une
 * attente écrite ainsi est un `no-op` déguisé — le test continue, et c'est l'assertion suivante
 * qui échoue ou passe au hasard. Vérifié : un prédicat `async` qui renvoie `false` rend la main
 * en 62 ms au lieu d'expirer.
 *
 * On interroge donc l'API depuis le test, où `await` veut dire `await`. */
async function attendreServeur(cond, quoi, ms = 20000) {
  const fin = Date.now() + ms;
  for (;;) {
    if (await cond()) return;
    if (Date.now() > fin) throw new Error(`délai dépassé : ${quoi}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

function prepareEnv() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-e2e-'));
  process.env.MERGERIE_DATA_DIR = dataDir;
  process.env.COPILOT_DRY_RUN = '1';
  process.env.MERGERIE_RETRY_DELAYS_MS = '0,0';  // un échec réseau simulé se rejoue sans attendre
  process.env.PORT = '0';             // port libre attribué par l'OS
  delete process.env.HOST;            // écoute 127.0.0.1 : les tests s'y connectent en dur
  delete process.env.GIT_CLONE_SSH;
  // Identité git explicite : les commits des sessions de dev ne doivent pas dépendre
  // d'une configuration globale présente sur la machine (absente en CI).
  process.env.GIT_AUTHOR_NAME = 'Test';
  process.env.GIT_AUTHOR_EMAIL = 'test@example.com';
  process.env.GIT_COMMITTER_NAME = 'Test';
  process.env.GIT_COMMITTER_EMAIL = 'test@example.com';
  return dataDir;
}

// Démarre l'application. À appeler une fois par fichier de test.
async function startApp({ plugins = [] } = {}) {
  const dataDir = prepareEnv();
  const gitlab = await mock.start();
  const github = await mockGh.start();
  // eslint-disable-next-line global-require
  const server = require('../../src/server');
  // Même instance que le serveur (MERGERIE_DATA_DIR est déjà posé) : permet à un test de
  // fabriquer un état hérité qu'aucune API ne sait produire.
  // eslint-disable-next-line global-require
  const db = require('../../src/db');
  if (!server.server.listening) {
    await new Promise((resolve) => server.server.once('listening', resolve));
  }
  /* LES PLUGINS EMBARQUÉS SONT DÉSACTIVÉS sur une base neuve (c'est ce que voit une première installation) ; `startApp({ plugins: ['hello'] })`
     en active un, comme le ferait un poste qui l'a coché. */
  // eslint-disable-next-line global-require
  const lesPlugins = require('../../src/plugins');
  for (const nom of plugins) { if (lesPlugins.fiche(nom)) await lesPlugins.activer(nom); }
  const base = `http://127.0.0.1:${server.server.address().port}`;
  const localToken = fs.readFileSync(path.join(dataDir, 'local-token'), 'utf8').trim();
  /* LE MODE SÉCURISÉ, D'OFFICE DANS LES TESTS — c'est aussi le défaut d'une base neuve, posé ici
     quand même pour ne pas dépendre de lui. Un test qui veut yolo le passe via `PUT /api/config` ;
     le défaut lui-même est prouvé dans unit-local-config. */

  async function api(method, p, body) {
    let res;
    try {
      res = await fetch(base + p, {
        method,
        headers: {
          Authorization: `Bearer ${localToken}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      // « fetch failed » seul ne dit rien : la cause réseau (ECONNREFUSED, EMFILE…) et la requête, si.
      const c = e.cause || {};
      throw new Error(`${method} ${p} : ${e.message} (${c.code || c.name || ''} ${c.message || ''})`.trim());
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* réponse non-JSON (fichier, 404 vide) */ }
    return { status: res.status, body: json, text, headers: res.headers };
  }

  await api('PUT', '/api/config', { agent_mode: 'secure' });

  /* Configure l'app pour parler au faux GitLab (et au faux Jira si demandé).

     `brief_on_open: '0'` par DÉFAUT : sans lui, la première ouverture de la journée ferait
     atterrir chaque test de navigateur sur Notes → Aujourd'hui au lieu de l'onglet qu'il
     vient exercer — un profil de navigateur neuf n'a jamais « déjà vu » le brief du jour.
     Un test qui veut justement éprouver l'atterrissage le repasse à '1' via `extra`. */
  async function configure(extra = {}) {
    return api('PUT', '/api/config', {
      gitlab_url: gitlab.url,
      access_token: mock.state.token,
      clone_path: path.join(dataDir, 'clones'),
      brief_on_open: '0',
      ...extra,
    });
  }

  // Connexion GitHub (faux serveur) — à appeler en plus de configure() pour les
  // dépôts GitHub. Les deux forges peuvent être configurées en même temps.
  async function configureGithub(extra = {}) {
    return api('PUT', '/api/config', {
      github_url: github.url,
      github_token: mockGh.state.token,
      clone_path: path.join(dataDir, 'clones'),
      ...extra,
    });
  }

  /* Sous politique, la page ne pose plus le cookie du jeton local sans amorce (revue RSSI, B1) : un navigateur de test
     le reçoit d'avance, comme celui qui a ouvert le lien d'accès. `await page.context().addCookies([app.cookieLocal()])`. */
  const cookieLocal = () => ({ name: `mergerie_local_${server.server.address().port}`, value: localToken, url: base });
  return {
    base, api, configure, configureGithub, dataDir, db, localToken, cookieLocal,
    gitlabUrl: gitlab.url, githubUrl: github.url,
    state: mock.state, ghState: mockGh.state,
    async stop() {
      await server.close();
      await gitlab.close();
      await github.close();
      try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* best-effort */ }
    },
  };
}

/* ---------- Dépôts git réels (locaux) ----------
   Les endpoints diff / arborescence / fichier et les sessions de dev exécutent de
   VRAIES commandes git. On leur donne donc de vrais dépôts : un dépôt nu sert
   d'« origin », cloné par l'application comme n'importe quel dépôt distant. */

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
};

function git(cwd, args) {
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' });
}

/* IDENTITÉ GIT ÉCRITE DANS LE DÉPÔT DE FIXTURE LUI-MÊME.
   Les variables `GIT_AUTHOR_*` ci-dessus ne couvrent que les commandes lancées PAR le test.
   L'application, elle, commite avec l'identité de l'utilisateur — c'est un choix assumé
   (`src/git.js`), pas un oubli. Sur une machine sans `user.name` global (runner CI, conteneur
   vierge), ses commits s'arrêtaient donc sur « Committer identity unknown ».
   C'est au dépôt de fixture de fournir cette identité, en configuration LOCALE : jamais
   `--global`, qui modifierait la machine de qui lance les tests. */
const IDENTITE_GIT = { nom: 'Mergerie Tests', email: 'tests@mergerie.invalid' };

function poserIdentiteGit(cwd) {
  git(cwd, ['config', 'user.name', IDENTITE_GIT.nom]);
  git(cwd, ['config', 'user.email', IDENTITE_GIT.email]);
}

/* Pour les commandes git lancées HORS d'un dépôt de fixture préparé (un `git clone`, un dépôt
   monté à la main) : `git ...ARGS_IDENTITE_GIT, 'commit'` porte l'identité sans rien écrire. */
const ARGS_IDENTITE_GIT = [
  '-c', `user.name=${IDENTITE_GIT.nom}`,
  '-c', `user.email=${IDENTITE_GIT.email}`,
];

/* ---------- Navigateur des tests d'interface ----------
   `require('playwright')` réussit dès que le paquet est là ; les NAVIGATEURS, eux, sont
   téléchargés à part. Un environnement nu passe donc le require et casse au lancement, sur une
   stack qui ne dit pas quoi faire. On contrôle l'exécutable AVANT de démarrer la suite, et on
   traduit l'échec de lancement en une phrase qui donne la commande. */
const MSG_NAVIGATEUR = 'Navigateurs Playwright non installés — lancer : npx playwright install chromium';

function navigateurDispo() {
  try {
    // eslint-disable-next-line global-require
    const { chromium } = require('playwright');
    return { chromium, dispo: fs.existsSync(chromium.executablePath()) };
  } catch { return { chromium: null, dispo: false }; }
}

async function lancerNavigateur(options = {}) {
  const { chromium } = navigateurDispo();
  if (!chromium) throw new Error(MSG_NAVIGATEUR);
  try {
    return await chromium.launch(options);
  } catch (e) {
    if (/Executable doesn't exist|please run the following command/i.test(e.message)) {
      throw new Error(MSG_NAVIGATEUR);
    }
    throw e;
  }
}

/* Crée un dépôt nu contenant `main` et une branche de travail qui modifie un
   fichier. Renvoie l'URL (chemin) du dépôt nu et les SHA des deux têtes. */
function makeRemoteRepo(dir, { branch = 'feature/PROJ-42-ajout', mainFile = 'src/app.js' } = {}) {
  const bare = path.join(dir, 'origin.git');
  const work = path.join(dir, 'work');
  fs.mkdirSync(bare, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  git(bare, ['init', '--bare', '--initial-branch=main', '.']);
  git(work, ['init', '--initial-branch=main', '.']);
  poserIdentiteGit(work);
  git(work, ['remote', 'add', 'origin', bare]);
  fs.mkdirSync(path.join(work, path.dirname(mainFile)), { recursive: true });
  fs.writeFileSync(path.join(work, mainFile), 'const a = 1;\nmodule.exports = { a };\n');
  fs.writeFileSync(path.join(work, 'README.md'), '# projet de test\n');
  git(work, ['add', '-A']);
  git(work, ['commit', '-m', 'init']);
  git(work, ['push', '-u', 'origin', 'main']);
  const mainSha = git(work, ['rev-parse', 'HEAD']).trim();

  git(work, ['checkout', '-b', branch]);
  fs.writeFileSync(path.join(work, mainFile), 'const a = 1;\nconst b = 2;\nmodule.exports = { a, b };\n');
  fs.mkdirSync(path.join(work, 'db'), { recursive: true });
  fs.writeFileSync(path.join(work, 'db/migration.sql'), 'ALTER TABLE t ADD COLUMN c INT;\n');
  git(work, ['add', '-A']);
  git(work, ['commit', '-m', 'feat: ajoute b']);
  git(work, ['push', '-u', 'origin', branch]);
  const branchSha = git(work, ['rev-parse', 'HEAD']).trim();
  git(work, ['checkout', 'main']);

  return { url: bare, bare, work, branch, mainSha, branchSha };
}

// Ajoute un commit sur la branche de travail (2e passe de review : le code a bougé).
// `remove` supprime des fichiers dans le même commit — c'est ce qui fait sortir un
// fichier du diff, et donc ce qui exerce le suivi de résolution.
function pushChange(repo, file, content, message = 'fix: correction', remove = []) {
  git(repo.work, ['checkout', repo.branch]);
  for (const r of remove) fs.rmSync(path.join(repo.work, r), { force: true });
  fs.writeFileSync(path.join(repo.work, file), content);
  git(repo.work, ['add', '-A']);
  git(repo.work, ['commit', '-m', message]);
  git(repo.work, ['push', 'origin', repo.branch]);
  const sha = git(repo.work, ['rev-parse', 'HEAD']).trim();
  git(repo.work, ['checkout', 'main']);
  return sha;
}

// Attend qu'un job de fond se termine (les jobs sont asynchrones et sérialisés).
async function waitForJobs(api, { timeout = 60000 } = {}) {
  const start = Date.now();
  for (;;) {
    const { body } = await api('GET', '/api/jobs/current');
    if (body && !body.running && !body.queued) return body.job;
    if (Date.now() - start > timeout) throw new Error(`job toujours en cours après ${timeout} ms`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/* LES MENUS OPTIONNELS — Git, et les onglets de plugins (Docker, Jenkins, Liens…) — DÉMARRENT REPLIÉS : la barre
   ne porte d'office que le travail de tous les jours. Un test qui va sur l'un de ces écrans
   commence donc par les afficher, exactement comme l'utilisateur le fait dans Réglages →
   Menus : la préférence vit dans le stockage du navigateur, on l'y pose.

   `addInitScript` et non `page.evaluate` : la barre lit cette préférence AU CHARGEMENT, donc
   il faut que la valeur existe avant lui — et elle est reposée à chaque navigation, ce qui la
   fait survivre aux `reload()` des tests. À appeler AVANT le premier `goto`. */
async function afficherMenusOptionnels(page) {
  await page.addInitScript(() => {
    try { localStorage.setItem('mergerie_nav', JSON.stringify({ ordre: [], masques: [] })); } catch { /* stockage refusé */ }
  });
}

module.exports = {
  startApp, makeRemoteRepo, pushChange, waitForJobs, git, ROOT,
  poserIdentiteGit, ARGS_IDENTITE_GIT, IDENTITE_GIT,
  navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, attendreServeur,
  afficherMenusOptionnels,
};
