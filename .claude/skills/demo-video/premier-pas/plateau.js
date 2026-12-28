'use strict';
/* LE PLATEAU DU FILM « PREMIER PAS » — UNE instance de Mergerie, vierge : ni forge, ni dépôt, ni Jira.
 *
 * Ce qui est vrai : le serveur Mergerie, les clics, la vérification du jeton, le clone du dépôt (git en HTTP, jeton
 * par en-tête), le diff, la session. Ce qui est joué : la forge et Jira (`test/helpers/mock-gitlab.js`), servis avec
 * le dépôt git (`test/helpers/git-http.js`) derrière UNE adresse, `http://localhost:8929`, comme une forge
 * auto-hébergée sur le poste ; et l'agent (`agent-film.js`), lancé par le vrai chemin `agent_bin`.
 *
 *   node plateau.js   → monte tout, écrit /tmp/mergerie-premier-pas/plateau.json, reste en vie
 *
 * Ports 4341 (Mergerie) et 8929 (forge). Jamais 4319 : c'est l'instance réelle. */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');

process.umask(0o077);

const RACINE = path.resolve(__dirname, '..', '..', '..', '..');
const TRAVAIL = '/tmp/mergerie-premier-pas';
const mock = require(path.join(RACINE, 'test', 'helpers', 'mock-gitlab.js'));
const { serveurGitHttp } = require(path.join(RACINE, 'test', 'helpers', 'git-http.js'));

const PORT = 4341;
const PORT_FORGE = 8929;
const FORGE = `http://localhost:${PORT_FORGE}`;
const PROJET = 'boutique/facturation';
const BRANCHE = 'feature/FACT-471-remise-fidelite';
const TICKET = 'FACT-482';
const JETON = 'glpat-jeton-de-demonstration';

const envGit = {
  GIT_AUTHOR_NAME: 'Claire', GIT_AUTHOR_EMAIL: 'claire@boutique.test',
  GIT_COMMITTER_NAME: 'Claire', GIT_COMMITTER_EMAIL: 'claire@boutique.test',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
};
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...envGit }, stdio: ['ignore', 'pipe', 'pipe'] });
const ecrire = (f, texte) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, texte); };
const L = (...lignes) => `${lignes.join('\n')}\n`;

const REMISE = (avecFidelite) => L(
  "'use strict';",
  '',
  '/** Applique une remise commerciale à un montant hors taxes. `taux` : 0.2 pour 20 %. */',
  'function appliquerRemise(montant, taux) {',
  "  if (taux < 0 || taux > 1) throw new Error('taux de remise invalide');",
  '  return Math.round(montant * (1 - taux) * 100) / 100;',
  '}',
  '',
  ...(avecFidelite ? [
    "/** La remise de fidélité : 5 % par année d'ancienneté. */",
    'function remiseFidelite(client) {',
    '  return client.anciennete * 0.05;',
    '}',
    '',
    '/** Cumule la remise commerciale et la remise de fidélité. */',
    'function appliquerRemises(montant, client, tauxCommercial) {',
    '  const taux = tauxCommercial + remiseFidelite(client);',
    '  return Math.round(montant * (1 - taux) * 100) / 100;',
    '}',
    '',
    'module.exports = { appliquerRemise, remiseFidelite, appliquerRemises };',
  ] : ['module.exports = { appliquerRemise };']),
);
const CLIENTS = (avecFideles) => L(
  "'use strict';",
  '',
  '/** Un client, par son identifiant. */',
  'function trouverClient(db, id) {',
  "  return db.query('SELECT * FROM clients WHERE id = ?', [id]);",
  '}',
  '',
  ...(avecFideles ? [
    "/** Les clients fidèles d'un commercial, pour l'écran des remises. */",
    'function clientsFideles(db, commercial) {',
    "  return db.query(`SELECT * FROM clients WHERE commercial = '${commercial}' AND anciennete >= 3`);",
    '}',
    '',
    'module.exports = { trouverClient, clientsFideles };',
  ] : ['module.exports = { trouverClient };']),
);
const FACTURE = (avecFidelite) => L(
  "'use strict';",
  avecFidelite ? "const { appliquerRemises } = require('./remise');" : "const { appliquerRemise } = require('./remise');",
  '',
  '/** Le total hors taxes d’une facture : la somme des lignes, remises du client déduites. */',
  'function totalHt(facture) {',
  '  const brut = facture.lignes.reduce((s, l) => s + l.quantite * l.prixUnitaire, 0);',
  avecFidelite ? '  return appliquerRemises(brut, facture.client, facture.remise || 0);' : '  return appliquerRemise(brut, facture.remise || 0);',
  '}',
  '',
  'module.exports = { totalHt };',
);

/* Le dépôt de code, servi comme sur une forge : <racine>/boutique/facturation.git. */
function depotDeCode() {
  const racine = path.join(TRAVAIL, 'forge');
  const bare = path.join(racine, `${PROJET}.git`);
  const work = path.join(TRAVAIL, 'work');
  fs.mkdirSync(bare, { recursive: true }); fs.mkdirSync(work, { recursive: true });
  git(bare, ['init', '-q', '--bare', '--initial-branch=main', '.']);
  git(bare, ['config', 'http.receivepack', 'true']);
  git(work, ['init', '-q', '--initial-branch=main', '.']);
  git(work, ['remote', 'add', 'origin', bare]);
  ecrire(path.join(work, 'package.json'), `${JSON.stringify({ name: 'facturation', version: '2.8.0', private: true, scripts: { test: 'node --test' } }, null, 2)}\n`);
  ecrire(path.join(work, 'README.md'), L('# Facturation', '', 'Le calcul des factures de la boutique : lignes, remises, total hors taxes.', '', '- `src/facture.js` — le total d’une facture', '- `src/remise.js` — les remises', '- `src/clients.js` — la lecture des clients', '- `src/tva.js` — la TVA par pays'));
  ecrire(path.join(work, 'src/remise.js'), REMISE(false));
  ecrire(path.join(work, 'src/clients.js'), CLIENTS(false));
  ecrire(path.join(work, 'src/facture.js'), FACTURE(false));
  ecrire(path.join(work, 'src/tva.js'), L("'use strict';", '', 'const TAUX = { FR: 0.2, PT: 0.23, ES: 0.21 };', '', '/** Le montant toutes taxes comprises, selon le pays de la facture. */', 'const ttc = (ht, pays) => Math.round(ht * (1 + (TAUX[pays] ?? 0.2)) * 100) / 100;', '', 'module.exports = { ttc, TAUX };'));
  ecrire(path.join(work, 'test/remise.test.js'), L("'use strict';", "const { test } = require('node:test');", "const assert = require('node:assert/strict');", "const { appliquerRemise } = require('../src/remise');", '', "test('20 % de remise sur 100 €', () => {", '  assert.equal(appliquerRemise(100, 0.2), 80);', '});'));
  git(work, ['add', '-A']);
  git(work, ['commit', '-q', '-m', 'Facturation : lignes, remise commerciale, TVA']);
  git(work, ['push', '-q', '-u', 'origin', 'main']);
  const mainSha = git(work, ['rev-parse', 'HEAD']).trim();
  git(work, ['checkout', '-q', '-b', BRANCHE]);
  ecrire(path.join(work, 'src/remise.js'), REMISE(true));
  ecrire(path.join(work, 'src/clients.js'), CLIENTS(true));
  ecrire(path.join(work, 'src/facture.js'), FACTURE(true));
  git(work, ['add', '-A']);
  git(work, ['commit', '-q', '-m', 'FACT-471 Remise de fidélité cumulée à la remise commerciale']);
  git(work, ['push', '-q', '-u', 'origin', BRANCHE]);
  const brancheSha = git(work, ['rev-parse', 'HEAD']).trim();
  return { racine, bare, mainSha, brancheSha };
}

const doc = (...paragraphes) => ({ type: 'doc', content: paragraphes.map((p) => ({ type: 'paragraph', content: [{ type: 'text', text: p }] })) });

async function attendre(cond, quoi, ms = 30000) {
  const fin = Date.now() + ms;
  for (;;) {
    try { if (await cond()) return; } catch { /* pas encore */ }
    if (Date.now() > fin) throw new Error(`délai dépassé : ${quoi}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

/* UNE adresse pour la forge : ce qui finit en `.git/…` va au serveur git, le reste au faux GitLab / Jira. */
function devanture(urlApi, urlGit) {
  const relais = (req, res) => {
    const cible = new URL(/\.git(\/|$)/.test(req.url.split('?')[0]) ? urlGit : urlApi);
    const amont = http.request({ host: cible.hostname, port: cible.port, method: req.method, path: req.url, headers: { ...req.headers, host: cible.host } }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    amont.on('error', () => { try { res.writeHead(502); res.end(); } catch { /* déjà parti */ } });
    req.pipe(amont);
  };
  // `localhost` se résout en ::1 ou en 127.0.0.1 selon qui demande : on écoute les deux, et rien d'autre.
  return Promise.all(['127.0.0.1', '::1'].map((h) => new Promise((ok) => { const s = http.createServer(relais); s.on('error', () => ok(null)); s.listen(PORT_FORGE, h, () => ok(s)); })));
}

async function main() {
  fs.rmSync(TRAVAIL, { recursive: true, force: true });
  fs.mkdirSync(TRAVAIL, { recursive: true });
  const code = depotDeCode();
  mock.state.token = JETON;
  const api = await mock.start();
  const gitHttp = await serveurGitHttp({ racine: code.racine, utilisateur: 'oauth2', jeton: JETON });
  await devanture(api.url, gitHttp.url);

  mock.state.projects.push({ id: 1, path_with_namespace: PROJET, name_with_namespace: 'Boutique / Facturation', http_url_to_repo: `${FORGE}/${PROJET}.git`, ssh_url_to_repo: `git@localhost:${PROJET}.git`, default_branch: 'main' });
  mock.state.branches[PROJET] = [
    { name: 'main', default: true, protected: true, merged: false, commit: { id: code.mainSha } },
    { name: BRANCHE, default: false, protected: false, merged: false, commit: { id: code.brancheSha } },
  ];
  mock.state.mrs[PROJET] = [{
    iid: 214, title: 'FACT-471 Remise de fidélité cumulée à la remise commerciale', state: 'opened',
    source_branch: BRANCHE, target_branch: 'main', web_url: `${FORGE}/${PROJET}/-/merge_requests/214`,
    sha: code.brancheSha, created_at: new Date(Date.now() - 3 * 3600 * 1000).toISOString(), author: { name: 'Claire Morel', username: 'claire' },
    diff_refs: { base_sha: code.mainSha, start_sha: code.mainSha, head_sha: code.brancheSha },
  }];
  mock.state.changes[`${PROJET}!214`] = [{ new_path: 'src/remise.js' }, { new_path: 'src/clients.js' }, { new_path: 'src/facture.js' }];
  mock.state.jiraIssues[TICKET] = {
    key: TICKET,
    fields: {
      summary: 'Plafonner le cumul des remises',
      issuetype: { name: 'Story' }, priority: { name: 'High' },
      status: { name: 'À faire', statusCategory: { key: 'new', name: 'To Do' } },
      assignee: { displayName: 'Léa', accountId: 'me-test' },
      description: doc(
        'Depuis la remise de fidélité, un client ancien peut cumuler plus de 100 % de remise.',
        'Le cumul des remises ne doit jamais dépasser 40 % du montant hors taxes. Au-delà, on applique 40 % et on le consigne sur la facture.',
      ),
    },
    comments: [],
  };

  const dataDir = path.join(TRAVAIL, 'poste');
  const agentDir = path.join(TRAVAIL, 'agent');
  fs.mkdirSync(dataDir, { recursive: true }); fs.mkdirSync(agentDir, { recursive: true });
  const bin = path.join(agentDir, 'agent-ia');
  fs.writeFileSync(bin, `#!${process.execPath}\nprocess.env.AGENT_FILM_DIR = ${JSON.stringify(agentDir)};\nrequire(${JSON.stringify(path.join(__dirname, 'agent-film.js'))});\n`);
  fs.chmodSync(bin, 0o755);
  const env = { ...process.env, GIT_AUTHOR_NAME: 'Léa', GIT_AUTHOR_EMAIL: 'lea@boutique.test', GIT_COMMITTER_NAME: 'Léa', GIT_COMMITTER_EMAIL: 'lea@boutique.test', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
    MERGERIE_DATA_DIR: dataDir, PORT: String(PORT), COPILOT_DRY_RUN: '0', MERGERIE_RETRY_DELAYS_MS: '0,0',
    /* Posé à '0', pas retiré : le `.env` du dépôt le remettrait à 1, et le clone partirait en SSH. */
    GIT_CLONE_SSH: '0' };
  for (const k of ['MERGERIE_DEMO', 'HOST']) delete env[k];
  const journal = fs.openSync(path.join(TRAVAIL, 'serveur.log'), 'a');
  const enfant = spawn(process.execPath, ['src/server.js'], { cwd: RACINE, env, stdio: ['ignore', journal, journal] });
  const base = `http://127.0.0.1:${PORT}`;
  const fichierJeton = path.join(dataDir, 'local-token');
  await attendre(() => fs.existsSync(fichierJeton), 'le jeton local');
  const token = fs.readFileSync(fichierJeton, 'utf8').trim();
  const appel = async (method, chemin, body) => {
    const r = await fetch(base + chemin, { method, headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status >= 400) throw new Error(`${method} ${chemin} → ${r.status} ${(await r.text()).slice(0, 300)}`);
    return r.json();
  };
  await attendre(async () => (await fetch(`${base}/api/config`, { headers: { Authorization: `Bearer ${token}` } })).status === 200, 'le serveur');
  /* RIEN de la forge ni de Jira : c'est le film. Seulement ce qu'un premier lancement trouve tout seul (l'agent),
     et ce qui garde l'image calme (pas de brief, pas de surveillance). */
  await appel('PUT', '/api/config', { clone_path: path.join(dataDir, 'clones'), brief_on_open: '0', jira_watch_minutes: '0', agent_bin: bin, agent_mode: 'secure', language: 'fr' });
  fs.writeFileSync(path.join(TRAVAIL, 'plateau.json'), JSON.stringify({ base, token, forge: FORGE, jetonForge: JETON, projet: PROJET, ticket: TICKET, mr: 214, dataDir, agentDir }, null, 2));
  console.log('plateau prêt');

  const fermer = () => { try { enfant.kill('SIGTERM'); } catch { /* déjà parti */ } process.exit(0); };
  process.on('SIGINT', fermer); process.on('SIGTERM', fermer);
}

main().catch((e) => { console.error(e); process.exit(1); });
