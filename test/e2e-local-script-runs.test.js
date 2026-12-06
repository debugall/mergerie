'use strict';
/* Le script exporté garde l'historique de chaque exécution : un dossier par run (état, journal,
   sorties de l'agent, rapports, note de passation), sans chemin du poste ni secret, et reprenable —
   la session de l'agent reprise quand elle existe sur le poste, une session neuve avec la note sinon.
   Un faux `claude` annonce `--session-id` dans son `--help`, tient ses transcripts sous
   CLAUDE_CONFIG_DIR et peut se bloquer pour qu'on l'interrompe. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { startApp, makeRemoteRepo } = require('./helpers/app');

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
/* --list, --show et --resume lisent l'historique avec jq, présent sur le runner de la CI (ubuntu-latest) ;
   absent, ces tests se sautent en le disant plutôt que d'échouer sur une machine qui ne l'a pas. */
const SANS_JQ = spawnSync('jq', ['--version']).status !== 0 ? 'jq absent de cette machine' : false;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('Script exporté : historique des runs, reprise', () => {
  let app; let depot; let agent; let appels; let home;

  const exporter = async (id) => {
    const r = await fetch(`${app.base}/api/local-tasks/${id}/script?converge=1`, { headers: { Authorization: `Bearer ${app.localToken}` } });
    return r.text();
  };
  /* Détaché : un Ctrl-C se simule en envoyant SIGINT à tout le groupe, comme le fait le terminal.
     Asynchrone : le faux GitLab tourne dans CE processus. */
  const lancer = (fichier, args = [], env = {}) => {
    const p = spawn('bash', [fichier, ...args], {
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME, AGENT_BIN: agent, CLAUDE_CONFIG_DIR: home,
        GITLAB_TOKEN: app.state.token, LOG_DIR: path.join(app.dataDir, 'journaux'), ...env,
      },
    });
    let stderr = ''; let stdout = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    const fin = new Promise((resolve) => { p.on('close', (status, signal) => resolve({ status, signal, stderr, stdout })); });
    return { p, fin };
  };
  const attendre = async (f) => {
    for (let i = 0; i < 600; i++) {
      if (fs.existsSync(f)) return;
      await new Promise((r) => { setTimeout(r, 50); });
    }
    throw new Error(`fichier attendu : ${f}`);
  };
  const nAppels = () => fs.readdirSync(appels).filter((f) => f.endsWith('.args')).length;
  const dernierAppel = () => fs.readFileSync(path.join(appels, `${nAppels() - 1}.args`), 'utf8').split('\n');
  const runs = (racine) => fs.readdirSync(racine).filter((d) => fs.existsSync(path.join(racine, d, 'state.json')));
  const etat = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  const journal = (dir) => fs.readFileSync(path.join(dir, 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const preparer = async (nom, branche) => {
    const lt = (await app.api('POST', '/api/local-tasks', { prompt: `Tâche ${nom}`, label: nom, branch: branche, dirs: [depot.work] })).body;
    const dossier = path.join(app.dataDir, nom); fs.mkdirSync(dossier, { recursive: true });
    const fichier = path.join(dossier, `${nom}.sh`);
    fs.writeFileSync(fichier, await exporter(lt.id));
    return { fichier, racine: path.join(dossier, '.runs') };
  };
  const debloquer = () => { fs.writeFileSync(path.join(appels, 'go'), ''); };
  const rebloquer = () => { for (const f of ['go', 'bloque']) fs.rmSync(path.join(appels, f), { force: true }); };

  before(async () => {
    app = await startApp(); await app.configure();
    const racine = path.join(app.dataDir, 'depots'); fs.mkdirSync(racine, { recursive: true });
    depot = makeRemoteRepo(racine);
    git(depot.work, ['remote', 'set-url', 'origin', `${app.gitlabUrl}/grp/local-script.git`]);
    git(depot.work, ['remote', 'set-url', '--push', 'origin', depot.bare]);
    appels = path.join(app.dataDir, 'appels'); fs.mkdirSync(appels);
    home = path.join(app.dataDir, 'claude-home');
    agent = path.join(app.dataDir, 'bin', 'claude');
    fs.mkdirSync(path.dirname(agent));
    fs.writeFileSync(agent, `#!/bin/sh
d='${appels}'
if [ "$1" = --help ]; then echo 'Usage: claude [options]'; echo '  --session-id <uuid>'; echo '  -r, --resume [value]'; exit 0; fi
for a in "$@"; do last="$a"; done
n=$(ls "$d" | grep -c '[.]args$')
printf '%s\\n' "$@" > "$d/$n.args"
sid=''; prev=''
for a in "$@"; do case $prev in --session-id|--resume) sid=$a ;; esac; prev=$a; done
mkdir -p "$CLAUDE_CONFIG_DIR/projects/p"
printf '{"tool":"Edit","header":"Authorization: Bearer %s"}\\n' "$GITLAB_TOKEN" >> "$CLAUDE_CONFIG_DIR/projects/p/$sid.jsonl"
case "$last" in *"LECTURE SEULE"*) ;; *) [ -z "$ECRIRE_AVANT" ] || { echo avant >> AGENT_DONE.md; f=$(git ls-files | head -n 1); echo avant >> "$f"; } ;; esac
if [ -n "$BLOQUER" ] && [ ! -f "$d/go" ]; then touch "$d/bloque"; while [ ! -f "$d/go" ]; do sleep 0.1; done; fi
case "$last" in
  *"LECTURE SEULE"*) printf '# Revue\\n\\nRAS, jeton %s.\\n\\n**Note globale : 9/10**\\n' "$GITLAB_TOKEN" ;;
  *) echo "passe $n" >> AGENT_DONE.md
     printf 'Fait : AGENT_DONE.md. Décision : un fichier par passe.\\nJeton %s, Authorization: Bearer abcdef1234567890, glpat-abcdefghijklmnopqrst\\n' "$GITLAB_TOKEN" ;;
esac
`);
    fs.chmodSync(agent, 0o755);
  });
  after(async () => { await app.stop(); });

  test('un run complet : dossier en 700, état terminé, journal, sorties brutes, rapport, passation, sans chemin du poste ni secret', { skip: SANS_JQ }, async () => {
    const { fichier, racine } = await preparer('historique-complet', 'feature/runs-complet');
    const r = await lancer(fichier).fin;
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.statSync(racine).mode & 0o777, 0o700, 'RUNS_DIR créé en 700, à côté du script');
    const [id] = runs(racine);
    assert.match(id, /^\d{8}-\d{6}-tache-historique-complet-[0-9a-f]{4}$/);
    const dir = path.join(racine, id);
    assert.ok(r.stderr.includes(dir), 'le dossier du run est annoncé');

    const brut = fs.readFileSync(path.join(dir, 'state.json'), 'utf8');
    assert.ok(!brut.includes(app.dataDir) && !brut.includes(depot.work), 'aucun chemin absolu du poste');
    const s = etat(dir);
    assert.equal(s.statut, 'termine');
    assert.equal(s.id, id);
    const [d] = s.depots;
    assert.equal(d.nom, path.basename(depot.work));
    assert.match(d.depot, /\/grp\/local-script$/, 'le dépôt est son remote');
    assert.equal(d.branche, 'feature/runs-complet');
    assert.equal(d.cible, 'main');
    assert.equal(d.etape, 'fini');
    assert.equal(d.resultat, 'ok');
    assert.deepEqual(d.notes, [9]);
    assert.match(d.mr, /\/grp\/local-script\/-\/merge_requests\/\d+$/);
    assert.equal(d.sha, git(depot.work, ['rev-parse', 'feature/runs-complet']));
    assert.deepEqual(d.sessions.map((x) => x.etape), ['agent', 'review']);
    for (const x of d.sessions) assert.match(x.id, UUID, 'un ID de session choisi par le script');
    assert.equal(d.session_ouverte, '');

    // Les appels : l'ID passé à l'agent est celui de l'état.
    assert.ok(dernierAppel().includes('--session-id'));
    assert.ok(dernierAppel().includes(d.sessions[1].id));

    const j = journal(dir);
    assert.deepEqual(j.map((e) => `${e.role}:${e.etape}`), ['system:start', 'user:agent', 'agent:agent', 'user:review', 'agent:review', 'system:fin']);
    const reponse = j.find((e) => e.role === 'agent' && e.etape === 'agent');
    assert.equal(reponse.session, d.sessions[0].id);
    assert.match(reponse.sha, /^[0-9a-f]{40}$/);
    assert.match(reponse.contenu, /Décision : un fichier par passe/);
    assert.match(j[1].contenu, /Tâche historique-complet/, 'la demande envoyée à l’agent');

    const tout = ['journal.jsonl', 'handoff.md', 'state.json', ...fs.readdirSync(path.join(dir, 'raw')).map((f) => `raw/${f}`)]
      .map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
    assert.ok(!tout.includes(app.state.token), 'le jeton est masqué partout');
    assert.doesNotMatch(tout, /abcdef1234567890|glpat-abcdefghij/, 'les en-têtes et jetons reconnus aussi');
    assert.match(reponse.contenu, /Authorization: Bearer \*\*\*/);

    const raw = fs.readdirSync(path.join(dir, 'raw')).sort();
    assert.deepEqual(raw, ['001-agent-0.log', '002-review-0.log'], 'un fichier par appel');
    assert.match(fs.readFileSync(path.join(dir, 'raw', raw[0]), 'utf8'), /## session\n\{"tool":"Edit"/, 'le transcript de la session (appels d’outils)');
    assert.match(fs.readFileSync(path.join(dir, 'reviews', d.nom, 'review-0.md'), 'utf8'), /Note globale : 9\/10/);
    assert.equal(fs.readFileSync(path.join(dir, 'prompt.md'), 'utf8'), 'Tâche historique-complet\n');
    const note = fs.readFileSync(path.join(dir, 'handoff.md'), 'utf8');
    assert.match(note, new RegExp(`## ${d.nom}`));
    assert.match(note, /### Fait\n\n- [0-9a-f]+ Tâche historique-complet/, 'les commits de la branche');
    assert.match(note, /Décision : un fichier par passe/, 'la dernière réponse de l’agent');
    assert.match(note, /Rien : ce dépôt est terminé/);

    const liste = await lancer(fichier, ['--list']).fin;
    assert.equal(liste.status, 0, liste.stderr);
    assert.match(liste.stdout, new RegExp(`${id}\\s+termine\\s+fini\\s+\\S*merge_requests/\\d+`));
    const vue = await lancer(fichier, ['--show', id.slice(0, 18)]).fin;
    assert.equal(vue.status, 0, vue.stderr);
    assert.match(vue.stdout, /termine/);
    assert.match(vue.stdout, /agent #0 {2}user {2}\[[0-9a-f]{8}\]/);
    assert.match(vue.stdout, / {3}Fait : AGENT_DONE\.md/);

    // Relancé sur un run terminé : rien n'est refait, l'agent n'est pas appelé.
    const avant = nAppels();
    const mrs = app.state.mrs['grp/local-script'].length;
    const encore = await lancer(fichier, ['--resume', id]).fin;
    assert.equal(encore.status, 0, encore.stderr);
    assert.match(encore.stderr, /déjà terminé : rien à refaire/);
    assert.equal(nAppels(), avant);
    assert.equal(app.state.mrs['grp/local-script'].length, mrs);
    assert.equal(journal(dir).length, j.length, 'le journal n’a pas bougé');
    git(depot.work, ['checkout', '-q', 'main']);
  });

  test('interrompu par Ctrl-C pendant l’agent, puis repris : la session de l’agent est reprise, le run va au bout', { skip: SANS_JQ }, async () => {
    const { fichier, racine } = await preparer('historique-repris', 'feature/runs-repris');
    rebloquer();
    const run = lancer(fichier, [], { BLOQUER: '1' });
    await attendre(path.join(appels, 'bloque'));
    process.kill(-run.p.pid, 'SIGINT');
    const r = await run.fin;
    assert.equal(r.status, 130, `signal ${r.signal}\n${r.stderr}`);
    const [id] = runs(racine);
    const dir = path.join(racine, id);
    let s = etat(dir);
    assert.equal(s.statut, 'interrompu');
    assert.equal(s.depots[0].etape, 'agent');
    assert.equal(s.depots[0].resultat, 'interrupted');
    const ouverte = s.depots[0].session_ouverte;
    assert.match(ouverte, UUID, 'la session de l’appel interrompu');
    assert.match(fs.readFileSync(path.join(dir, 'handoff.md'), 'utf8'), /Interrompu à l’étape « agent »/);
    assert.match(r.stderr, new RegExp(`--resume ${id}`), 'le bilan dit comment reprendre');

    debloquer();
    const repris = await lancer(fichier, ['--resume', id]).fin;
    assert.equal(repris.status, 0, repris.stderr);
    const args = dernierAppel();
    const appelAgent = fs.readFileSync(path.join(appels, `${nAppels() - 2}.args`), 'utf8').split('\n');
    assert.equal(appelAgent[appelAgent.indexOf('--resume') + 1], ouverte, 'la session native reprise');
    assert.match(appelAgent.join('\n'), /Reprends la tâche là où tu t’es arrêté/);
    assert.ok(args.includes('--session-id'), 'la relecture, une session neuve');
    s = etat(dir);
    assert.equal(s.statut, 'termine');
    assert.equal(s.depots[0].session_ouverte, '');
    assert.equal(s.depots[0].etape, 'fini');
    assert.match(s.depots[0].mr, /merge_requests\/\d+$/);
    assert.ok(journal(dir).some((e) => e.role === 'system' && e.etape === 'reprise'));
    assert.equal(git(depot.work, ['log', '-1', '--format=%s', 'feature/runs-repris']), 'Tâche historique-repris');
    git(depot.work, ['checkout', '-q', 'main']);
  });

  test('repris sur un autre poste, sans la session de l’agent : session neuve avec la note, les derniers échanges et le chemin du journal', { skip: SANS_JQ }, async () => {
    const { fichier, racine } = await preparer('historique-passe', 'feature/runs-passe');
    rebloquer();
    // L'agent a déjà écrit quand on l'interrompt : le dossier reste sur la branche, modifié.
    const run = lancer(fichier, [], { BLOQUER: '1', ECRIRE_AVANT: '1' });
    await attendre(path.join(appels, 'bloque'));
    process.kill(-run.p.pid, 'SIGINT');
    const r = await run.fin;
    assert.equal(r.status, 130, `signal ${r.signal}\n${r.stderr}`);
    assert.equal(git(depot.work, ['rev-parse', '--abbrev-ref', 'HEAD']), 'feature/runs-passe');
    const [id] = runs(racine);
    const ouverte = etat(path.join(racine, id)).depots[0].session_ouverte;

    // L'autre poste : le dossier des runs copié ailleurs, le script à côté, aucune session de l'agent.
    const poste = path.join(app.dataDir, 'autre-poste'); fs.mkdirSync(poste);
    fs.cpSync(racine, path.join(poste, 'runs-partages'), { recursive: true });
    fs.copyFileSync(fichier, path.join(poste, 'script.sh'));
    fs.rmSync(home, { recursive: true, force: true });
    debloquer();
    const repris = await lancer(path.join(poste, 'script.sh'), ['--runs-dir', 'runs-partages', '--resume', id]).fin;
    assert.equal(repris.status, 0, repris.stderr);
    assert.match(repris.stderr, /Modifications d’un run interrompu/, 'les modifications en cours sont reprises, pas refusées');
    const appelAgent = fs.readFileSync(path.join(appels, `${nAppels() - 2}.args`), 'utf8');
    const lignes = appelAgent.split('\n');
    const sid = lignes[lignes.indexOf('--session-id') + 1];
    assert.match(sid, UUID);
    assert.notEqual(sid, ouverte, 'une session neuve');
    assert.ok(!lignes.includes('--resume'));
    assert.match(appelAgent, /Tâche historique-passe/, 'la demande d’origine');
    assert.match(appelAgent, /Reprise d’un run interrompu/);
    assert.match(appelAgent, /### Note de passation\n\n# Passation/);
    assert.match(appelAgent, /### Derniers échanges\n\n\[[^\]]+\] user · agent #0/);
    const dir = path.join(poste, 'runs-partages', id);
    assert.ok(appelAgent.includes(path.join(dir, 'journal.jsonl')), 'le chemin du journal complet');
    assert.doesNotMatch(appelAgent, /"role":/, 'jamais le journal lui-même');
    const s = etat(dir);
    assert.equal(s.statut, 'termine');
    assert.deepEqual(s.depots[0].sessions.map((x) => x.etape), ['agent', 'agent', 'review']);
    assert.ok(git(depot.work, ['show', '--name-only', '--format=', 'feature/runs-passe']).split('\n').includes('AGENT_DONE.md'), 'le travail d’avant l’interruption et celui d’après, dans le même commit');
    assert.equal(runs(racine).length, 1, 'le run d’origine n’a pas été dupliqué');
    git(depot.work, ['checkout', '-q', 'main']);
  });

  /* Un dossier de runs se partage : son state.json n'est jamais exécuté. Un réglage piégé, un nom de
     dossier qui sort de WORKSPACE_DIR : la reprise refuse, rien ne tourne. */
  test('--resume sur un state.json piégé : refusé, sans rien exécuter', { skip: SANS_JQ }, async () => {
    const { fichier, racine } = await preparer('historique-piege', 'feature/runs-piege');
    assert.equal((await lancer(fichier).fin).status, 0);
    const [id] = runs(racine);
    const dir = path.join(racine, id);
    const temoin = path.join(app.dataDir, 'PIEGE');
    const pieger = (f) => { const s = etat(dir); s.statut = 'interrompu'; f(s); fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(s)); };
    const avant = nAppels();
    for (const f of [
      (s) => { s.config.commit = ['1', `$(touch ${temoin})`]; },
      (s) => { s.config.commit = `1; touch ${temoin}`; },
      (s) => { s.config.threshold = `$(touch ${temoin})`; },
      (s) => { s.depots[0].nom = '../../etc'; },
    ]) {
      pieger(f);
      const r = await lancer(fichier, ['--resume', id]).fin;
      assert.notEqual(r.status, 0, r.stderr);
      assert.match(r.stderr, /reprise refusée/);
      assert.ok(!fs.existsSync(temoin), 'rien d’exécuté');
      assert.equal(etat(dir).statut, 'interrompu', 'le run refusé reste tel quel');
      pieger((s) => { s.config.commit = 1; s.config.threshold = 8; s.depots[0].nom = path.basename(depot.work); });
    }
    // Un message de commit piégé reste du texte : il part tel quel dans le commit.
    pieger((s) => { s.config.commit_message = `Tâche $(touch ${temoin}) \`touch ${temoin}\``; });
    assert.equal(nAppels(), avant, 'l’agent n’a pas été lancé');
    assert.ok(!fs.existsSync(temoin));
    git(depot.work, ['checkout', '-q', 'main']);
  });

  /* Sans jq, un run ordinaire tourne et s'historise quand même ; seules les trois options le réclament. */
  test('sans jq : le run s’historise, --list le réclame clairement', async () => {
    const { fichier, racine } = await preparer('historique-sans-jq', 'feature/runs-sans-jq');
    const bin = path.join(app.dataDir, 'bin-sans-jq'); fs.mkdirSync(bin, { recursive: true });
    for (const outil of ['git', 'curl', 'sed', 'awk', 'tr', 'od', 'tee', 'cat', 'ls', 'mkdir', 'chmod', 'mktemp', 'date', 'rm', 'mv', 'cp', 'cut', 'head', 'tail', 'grep', 'find', 'wc', 'sort', 'basename', 'dirname', 'cmp', 'uuidgen', 'sleep', 'touch', 'env', 'sh', 'bash']) {
      const p = spawnSync('sh', ['-c', `command -v ${outil}`], { encoding: 'utf8' }).stdout.trim();
      if (p) fs.symlinkSync(p, path.join(bin, outil));
    }
    const env = { PATH: `${bin}:${path.dirname(process.execPath)}` };
    const r = await lancer(fichier, [], env).fin;
    assert.equal(r.status, 0, r.stderr);
    const [id] = runs(racine);
    assert.equal(etat(path.join(racine, id)).statut, 'termine');
    const liste = await lancer(fichier, ['--list'], env).fin;
    assert.notEqual(liste.status, 0);
    assert.match(liste.stderr, /jq est nécessaire pour --list, --show et --resume/);
    git(depot.work, ['checkout', '-q', 'main']);
  });

  test('--runs-readme décrit le dossier de run, le journal et la reprise ; --help liste les options', async () => {
    const { fichier } = await preparer('historique-aide', 'feature/runs-aide');
    const r = await lancer(fichier, ['--runs-readme']).fin;
    assert.equal(r.status, 0, r.stderr);
    for (const m of ['state.json', 'journal.jsonl', 'raw/', 'handoff.md', '--resume', 'MASK_PATTERNS']) assert.ok(r.stdout.includes(m), m);
    const aide = await lancer(fichier, ['--help']).fin;
    for (const m of ['--list', '--show RUN', '--resume RUN', '--runs-dir', 'RUNS_DIR']) assert.ok(aide.stdout.includes(m) || aide.stderr.includes(m), m);
  });
});
