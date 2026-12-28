'use strict';
/* LE PLATEAU DU FILM « SESSION D'ÉQUIPE » — trois vraies instances de Mergerie, une par personne.
 *
 * Pas le mode démo : chacun agit sur SON écran, et ce qui passe de l'un à l'autre passe par un vrai dépôt de
 * données git, commité au nom de chacun. Ce qui est joué : la forge et Jira (le faux serveur des tests,
 * `test/helpers/mock-gitlab.js`), et l'agent (`agent-film.js`, un programme scénarisé lancé par le vrai chemin).
 *
 *   node plateau.js        → monte tout, écrit travail/equipe/plateau.json, reste en vie (Ctrl-C pour tout arrêter)
 *
 * Ports 4331 (Léa), 4332 (Claire), 4333 (Ali). Jamais 4319 : c'est l'instance réelle. */
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

/* Le plateau vit dans /tmp et écrit les jetons locaux des trois instances (`plateau.json`, données des postes) :
   tout ce que ce processus et ses enfants créent est réservé à son propriétaire. */
process.umask(0o077);

const RACINE = path.resolve(__dirname, '..', '..', '..', '..');
/* Dans /tmp, sous un nom neutre : ces chemins passent À L'IMAGE (le journal d'un job cite le clone). */
const TRAVAIL = '/tmp/mergerie-film';
const mock = require(path.join(RACINE, 'test', 'helpers', 'mock-gitlab.js'));
const { LANGUE, T, DEPOT } = require('./textes.js');

const PERSONNES = [
  { nom: 'Léa', cle: 'lea', port: 4331 },
  { nom: 'Claire', cle: 'claire', port: 4332 },
  { nom: 'Ali', cle: 'ali', port: 4333 },
];
const PROJET = LANGUE === 'en' ? 'shop/billing' : 'boutique/facturation';
const TICKET = 'FACT-482';

const envGit = (nom, cle) => ({
  GIT_AUTHOR_NAME: nom, GIT_AUTHOR_EMAIL: `${cle}@boutique.test`,
  GIT_COMMITTER_NAME: nom, GIT_COMMITTER_EMAIL: `${cle}@boutique.test`,
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
});
const git = (cwd, args, env = envGit('Équipe', 'equipe')) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
const ecrire = (f, texte) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, texte); };

/* Le dépôt de code : un petit module de facturation, tel qu'il est AVANT le ticket. */
function depotDeCode() {
  const bare = path.join(TRAVAIL, 'forge', 'facturation.git');
  const work = path.join(TRAVAIL, 'forge', 'work');
  fs.mkdirSync(bare, { recursive: true }); fs.mkdirSync(work, { recursive: true });
  git(bare, ['init', '-q', '--bare', '--initial-branch=main', '.']);
  git(work, ['init', '-q', '--initial-branch=main', '.']);
  git(work, ['remote', 'add', 'origin', bare]);
  ecrire(path.join(work, 'package.json'), `${JSON.stringify({ name: LANGUE === 'en' ? 'billing' : 'facturation', version: '2.8.0', private: true, scripts: { test: 'node --test' } }, null, 2)}\n`);
  for (const [rel, texte] of Object.entries(DEPOT.fichiers)) ecrire(path.join(work, rel), texte);
  git(work, ['add', '-A']);
  git(work, ['commit', '-q', '-m', DEPOT.commit]);
  git(work, ['push', '-q', '-u', 'origin', 'main']);
  return { bare, mainSha: git(work, ['rev-parse', 'HEAD']).trim() };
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

async function main() {
  fs.rmSync(TRAVAIL, { recursive: true, force: true });
  fs.mkdirSync(TRAVAIL, { recursive: true });
  const forge = await mock.start();
  const code = depotDeCode();
  const donnees = path.join(TRAVAIL, 'donnees.git');
  execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', donnees]);

  mock.state.projects.push({ id: 1, path_with_namespace: PROJET, name_with_namespace: LANGUE === 'en' ? 'Shop / Billing' : 'Boutique / Facturation', http_url_to_repo: code.bare, ssh_url_to_repo: code.bare, default_branch: 'main' });
  mock.state.branches[PROJET] = [{ name: 'main', default: true, protected: false, merged: false, commit: { id: code.mainSha } }];
  mock.state.jiraIssues[TICKET] = {
    key: TICKET,
    fields: {
      summary: T.ticket.titre,
      issuetype: { name: 'Story' }, priority: { name: 'High' },
      status: { name: T.ticket.statut, statusCategory: { key: 'new', name: 'To Do' } },
      assignee: { displayName: 'Léa', accountId: 'me-test' },
      description: doc(...T.ticket.description),
    },
    comments: [],
  };

  const enfants = [];
  const postes = [];
  for (const p of PERSONNES) {
    const dataDir = path.join(TRAVAIL, `poste-${p.cle}`);
    fs.mkdirSync(dataDir, { recursive: true });
    const agentDir = path.join(TRAVAIL, `agent-${p.cle}`);
    fs.mkdirSync(agentDir, { recursive: true });
    const bin = path.join(agentDir, 'agent-ia');
    fs.writeFileSync(bin, `#!${process.execPath}\nprocess.env.AGENT_FILM_DIR = ${JSON.stringify(agentDir)};\nprocess.env.AGENT_FILM_LANGUE = ${JSON.stringify(LANGUE)};\nrequire(${JSON.stringify(path.join(__dirname, 'agent-film.js'))});\n`);
    fs.chmodSync(bin, 0o755);
    const env = { ...process.env, ...envGit(p.nom, p.cle), MERGERIE_DATA_DIR: dataDir, PORT: String(p.port), COPILOT_DRY_RUN: '0', MERGERIE_RETRY_DELAYS_MS: '0,0' };
    for (const k of ['MERGERIE_DEMO', 'HOST', 'GIT_CLONE_SSH']) delete env[k];
    const journal = fs.openSync(path.join(TRAVAIL, `serveur-${p.cle}.log`), 'a');
    const enfant = spawn(process.execPath, ['src/server.js'], { cwd: RACINE, env, stdio: ['ignore', journal, journal] });
    enfants.push(enfant);
    const base = `http://127.0.0.1:${p.port}`;
    const jeton = path.join(dataDir, 'local-token');
    await attendre(() => fs.existsSync(jeton), `le jeton local de ${p.nom}`);
    const token = fs.readFileSync(jeton, 'utf8').trim();
    const api = async (method, chemin, body) => {
      const r = await fetch(base + chemin, { method, headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
      const texte = await r.text();
      let json = null; try { json = JSON.parse(texte); } catch { /* pas du JSON */ }
      if (r.status >= 400) throw new Error(`${p.nom} ${method} ${chemin} → ${r.status} ${texte.slice(0, 300)}`);
      return json;
    };
    await attendre(async () => (await fetch(`${base}/api/config`, { headers: { Authorization: `Bearer ${token}` } })).status === 200, `le serveur de ${p.nom}`);
    await api('PUT', '/api/config', {
      gitlab_url: forge.url, access_token: mock.state.token, clone_path: path.join(dataDir, 'clones'), brief_on_open: '0',
      jira_url: forge.url, jira_email: `${p.cle}@boutique.test`, jira_token: 'jeton-jira', jira_watch_minutes: '0',
      agent_bin: bin, agent_mode: 'secure', data_sync_seconds: '600', language: LANGUE,
    });
    const depot = await api('POST', '/api/repos', { project: PROJET, url: code.bare });
    await api('POST', '/api/data-sync/attach', { url: donnees });
    postes.push({ ...p, base, token, dataDir, agentDir, repoId: depot.id });
    console.log(`${p.nom} : ${base}`);
  }
  /* Claire et Ali ont déjà partagé quelque chose : c'est ainsi que l'équipe connaît ses membres (les auteurs du dépôt). */
  const appel = (p, method, chemin, body) => fetch(p.base + chemin, { method, headers: { Authorization: `Bearer ${p.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  await appel(postes[1], 'POST', '/api/todos', { title: T.todos[0], shared: 1 });
  await appel(postes[2], 'POST', '/api/todos', { title: T.todos[1], shared: 1 });
  for (let k = 0; k < 2; k += 1) for (const p of postes) await appel(p, 'POST', '/api/data-sync/now');
  fs.writeFileSync(path.join(TRAVAIL, 'plateau.json'), JSON.stringify({ forge: forge.url, jetonForge: mock.state.token, code: code.bare, donnees, projet: PROJET, ticket: TICKET, langue: LANGUE, postes }, null, 2));
  console.log('plateau prêt');

  /* Le faux serveur vit dans CE processus : le parcours lit son état par ce petit port de régie. */
  const regie = require('node:http').createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/mrs') return res.end(JSON.stringify(mock.state.mrs || {}));
    return res.end(JSON.stringify({ calls: mock.state.calls.slice(-40) }));
  });
  regie.listen(4339, '127.0.0.1');

  const fermer = () => { for (const e of enfants) { try { e.kill('SIGTERM'); } catch { /* déjà parti */ } } process.exit(0); };
  process.on('SIGINT', fermer); process.on('SIGTERM', fermer);
}

main().catch((e) => { console.error(e); process.exit(1); });
