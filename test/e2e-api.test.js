'use strict';
/* Parcours de bout en bout de l'API : configuration, dépôts, découverte des MR,
   règles de review, contexte de ticket, Jira, commentaires GitLab, statistiques.
   Tout passe par HTTP sur le vrai serveur, avec le vrai schéma SQLite — seuls
   GitLab, Jira et l'agent IA sont remplacés par des doubles locaux. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, attendreServeur } = require('./helpers/app');

const PNG = 'data:image/png;base64,aGVsbG8td29ybGQ=';

describe('API de bout en bout', () => {
  let app;
  let repoId;
  let mrId;

  before(async () => {
    app = await startApp();
    // Un projet accessible côté GitLab, avec une MR ouverte et une MR filtrée.
    app.state.projects = [
      { id: 1, path_with_namespace: 'grp/app', name_with_namespace: 'Grp / App', http_url_to_repo: 'https://gitlab.test/grp/app.git', ssh_url_to_repo: 'git@gitlab.test:grp/app.git' },
      { id: 2, path_with_namespace: 'grp/lib', name_with_namespace: 'Grp / Lib', http_url_to_repo: 'https://gitlab.test/grp/lib.git', ssh_url_to_repo: 'git@gitlab.test:grp/lib.git' },
    ];
    app.state.mrs['grp/app'] = [
      {
        iid: 7, title: 'Ajout du calcul [PROJ-21977]', state: 'opened',
        source_branch: 'feature/PROJ-21977-calcul', target_branch: 'main',
        web_url: 'https://gitlab.test/grp/app/-/merge_requests/7',
        sha: 'sha7', created_at: new Date().toISOString(), author: { name: 'Alice' },
        diff_refs: { base_sha: 'b1', start_sha: 's1', head_sha: 'h1' },
      },
      {
        iid: 8, title: 'Chore divers', state: 'opened',
        source_branch: 'chore/menage', target_branch: 'main',
        web_url: 'https://gitlab.test/grp/app/-/merge_requests/8',
        sha: 'sha8', created_at: new Date().toISOString(), author: { name: 'Bob' },
      },
    ];
    app.state.changes['grp/app!7'] = [{ new_path: 'db/migration.sql' }, { new_path: 'src/calc.js' }];
    app.state.branches['grp/app'] = [
      { name: 'main', default: true, protected: true, merged: false, commit: { id: 'sha-main', committed_date: '2026-01-01T00:00:00Z', author_name: 'Alice' } },
      { name: 'feature/PROJ-21977-calcul', default: false, protected: false, merged: false, commit: { id: 'sha7', committed_date: '2026-02-01T00:00:00Z', author_name: 'Alice' } },
    ];
  });

  after(async () => { await app.stop(); });

  /* ---------- Statut & configuration ---------- */

  /* L'AGENT SE RÈGLE À L'ÉCRAN ET SE REDÉTECTE SANS REDÉMARRER. Le statut distingue le dry-run
     VOULU (COPILOT_DRY_RUN=1, ici) du binaire introuvable ; « redetect » refait la détection ;
     « test » fait un appel — simulé ici — et dit qu'il l'a été. */
  test('l’agent : réglé par /api/config, relu par /api/status, redétecté et testé sans redémarrage', async () => {
    const avant = (await app.api('GET', '/api/status')).body;
    assert.equal(avant.dryRunForced, true, 'les tests forcent le dry-run : ce n’est pas un binaire absent');
    assert.ok('lastDiscoveryAt' in avant);
    const r = await app.api('PUT', '/api/config', { agent_bin: '/nulle/part/claude-test', agent_args: '--model x', agent_timeout_ms: '120000' });
    assert.equal(r.status, 200);
    const apres = (await app.api('GET', '/api/status')).body;
    assert.equal(apres.copilotBin, '/nulle/part/claude-test', 'le binaire réglé à l’écran est celui que le statut montre, tout de suite');
    assert.ok(['prouve', 'declare', 'allege'].includes(apres.agentLevel), `un niveau de garantie nommé : ${apres.agentLevel}`);
    assert.equal(apres.agentBackendSetting, 'auto');
    /* Le backend se CHOISIT : un CLI inconnu dit « codex » est traité en codex, et le statut le montre. */
    await app.api('PUT', '/api/config', { agent_backend: 'codex' });
    const choisi = (await app.api('GET', '/api/status')).body;
    assert.equal(choisi.agentBackend, 'codex'); assert.equal(choisi.agentBackendLabel, 'OpenAI Codex CLI');
    assert.equal((await app.api('PUT', '/api/config', { agent_backend: 'plop' })).body.agent_backend, 'auto', 'une valeur inconnue retombe sur auto');
    /* Sécurisé ou yolo : le harnais force le sécurisé ; le statut le dit, et le niveau devient
       « yolo » dès qu'on repasse en yolo. */
    assert.equal((await app.api('GET', '/api/status')).body.agentMode, 'secure');
    await app.api('PUT', '/api/config', { agent_mode: 'yolo' });
    const yolo = (await app.api('GET', '/api/status')).body;
    assert.equal(yolo.agentMode, 'yolo'); assert.equal(yolo.agentLevel, 'yolo');
    await app.api('PUT', '/api/config', { agent_mode: 'secure' });
    assert.deepEqual(apres.copilotArgs, ['--model', 'x']);
    assert.equal(apres.agentTimeoutMs, 120000);
    assert.equal(apres.copilotAvailable, false, 'un chemin qui n’existe pas : introuvable');
    const red = await app.api('POST', '/api/agent/redetect');
    assert.equal(red.status, 200); assert.equal(red.body.ok, false); assert.equal(red.body.dryRunForced, true);
    const t = await app.api('POST', '/api/agent/test');
    assert.equal(t.status, 200);
    assert.equal(t.body.dryRun, true, 'en dry-run, l’appel est simulé et le dit');
    assert.equal(t.body.ok, true);
    // Un délai trop court est ramené au plancher, 0 rend le défaut.
    const c = (await app.api('PUT', '/api/config', { agent_timeout_ms: '5' })).body;
    assert.equal(c.agent_timeout_ms, 10000);
    /* LES VARIABLES DE L'AGENT : normalisées, validées, refusées si elles sont à Mergerie — et passées
       à l'agent par-dessus le shell, sans jamais atteindre le jeton d'accès. */
    const env = (await app.api('PUT', '/api/config', { agent_env: '  ANTHROPIC_BASE_URL = http://localhost:11434 \n\n# commentaire\nANTHROPIC_AUTH_TOKEN=ollama' })).body;
    assert.equal(env.agent_env, 'ANTHROPIC_BASE_URL=http://localhost:11434\nANTHROPIC_AUTH_TOKEN=ollama');
    assert.equal((await app.api('GET', '/api/config')).body.scopes.agent_env, 'poste');
    assert.equal((await app.api('PUT', '/api/config', { agent_env: 'pas-un-nom' })).status, 400);
    assert.equal((await app.api('PUT', '/api/config', { agent_env: 'MERGERIE_ACCESS_TOKEN=x' })).status, 400);
    const pol = require('../src/agent/policy');
    process.env.ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
    const e = pol.envAgent('claude');
    delete process.env.ANTHROPIC_BASE_URL;
    assert.equal(e.ANTHROPIC_BASE_URL, 'http://localhost:11434', 'le réglage prime sur le shell');
    assert.equal(e.ANTHROPIC_AUTH_TOKEN, 'ollama');
    assert.ok(!('MERGERIE_ACCESS_TOKEN' in e));
    await app.api('PUT', '/api/config', { agent_env: '' });
    const c0 = (await app.api('PUT', '/api/config', { agent_timeout_ms: '0', agent_bin: '', agent_args: '' })).body;
    assert.equal(c0.agent_timeout_ms, 0);
    /* Le défaut vient de l'environnement du serveur quand il en a un (le `.env` du clone, chargé
       en repli), sinon 15 minutes : on calcule l'attendu de la même source. */
    const defaut = Number(process.env.AGENT_TIMEOUT_MS || process.env.COPILOT_TIMEOUT_MS) || 900000;
    assert.equal((await app.api('GET', '/api/status')).body.agentTimeoutMs, defaut, 'sans réglage, le délai revient au défaut');
  });

  test('GET /api/status expose le mode dry-run et l’état des jobs', async () => {
    const { status, body } = await app.api('GET', '/api/status');
    assert.equal(status, 200);
    assert.equal(body.dryRun, true, 'les tests ne doivent jamais appeler le vrai copilot');
    assert.equal(body.running, false);
    assert.equal(body.jiraConfigured, false);
    assert.equal(typeof body.copilotCmdPreview, 'string');
  });

  test('POST /api/ai-sessions/test valide la reprise de session (simulée en dry-run)', async () => {
    const { status, body } = await app.api('POST', '/api/ai-sessions/test');
    assert.equal(status, 200);
    assert.equal(body.dryRun, true, 'en dry-run, le résultat est simulé (pas d’appel agent réel)');
    assert.ok(body.marker, 'un marqueur secret est généré');
    assert.equal(body.recalled, true, 'la reprise restitue le marqueur');
    assert.ok(String(body.output2).includes(body.marker), 'la 2e passe contient le marqueur mémorisé');
    assert.ok(Array.isArray(body.logs), 'les logs de progression sont renvoyés');
  });

  test('POST /api/agent/sandbox-test refuse un appel réel sans backend claude, et note le résultat', async () => {
    /* Le backend par défaut du harnais de test est « copilot » (COPILOT_BIN non posé) : le
       banc d'essai du sandbox s'arrête donc avant tout appel réel — le chemin sûr à éprouver
       ici, celui qui coûte de l'argent restant réservé à `test/manual/`. */
    const { status, body } = await app.api('POST', '/api/agent/sandbox-test');
    assert.equal(status, 200);
    assert.equal(body.ok, false);
    /* Deux refus possibles selon la machine : « pas claude » (CI, aucun `.env`) ou « dry-run »
       (un poste dont le `.env` désigne claude — les tests forcent COPILOT_DRY_RUN=1). Dans les
       deux cas, aucun appel réel n'est parti, et c'est ce qu'on éprouve. */
    assert.match(body.detail, /claude|dry-run/i);
    const apres = app.db.prepare('SELECT agent_sandbox_verified AS v, agent_sandbox_tested_at AS t, agent_sandbox_detail AS d FROM local_config WHERE id = 1').get();
    assert.equal(apres.v, 0);
    assert.ok(apres.t, 'la date du test est notée');
    assert.match(apres.d, /claude|dry-run/i);
  });


  test('PUT /api/config enregistre la configuration et masque les secrets', async () => {
    const { status, body } = await app.configure();
    assert.equal(status, 200);
    assert.equal(body.access_token, '***', 'le jeton ne doit jamais ressortir en clair');
    assert.equal(body.gitlab_url, app.gitlabUrl);

    const relu = await app.api('GET', '/api/config');
    assert.equal(relu.body.access_token, '***');
  });

  test('PUT /api/config ignore le masque et ne réécrit pas le vrai jeton', async () => {
    await app.api('PUT', '/api/config', { access_token: '***', jira_token: '***' });
    // Le jeton réel est toujours en base : un appel GitLab authentifié passe encore.
    const projets = await app.api('GET', '/api/gitlab/projects');
    assert.equal(projets.status, 200);
  });

  test('PUT /api/config normalise langue et intervalle de rafraîchissement', async () => {
    const bad = await app.api('PUT', '/api/config', { language: 'kl', auto_refresh_minutes: -5 });
    assert.equal(bad.body.language, 'fr', 'une langue inconnue retombe sur le français');
    assert.equal(bad.body.auto_refresh_minutes, 0, '0 = rafraîchissement automatique désactivé');

    const en = await app.api('PUT', '/api/config', { language: 'en' });
    assert.equal(en.body.language, 'en');
    // Les messages d'erreur du serveur suivent la langue choisie.
    const err = await app.api('POST', '/api/repos', {});
    assert.equal(err.status, 400);
    assert.match(err.body.error, /URL/i);
    await app.api('PUT', '/api/config', { language: 'fr' });
  });

  /* ---------- Dépôts ---------- */

  /* TESTER LA CONNEXION AVANT D'ENREGISTRER. Au premier lancement on saisit l'URL et le
     jeton, puis on clique « Tester la connexion » — le geste évident. La route lisait la
     configuration ENREGISTRÉE et répondait « Token GitLab non configuré » à quelqu'un qui
     venait de le taper. Elle accepte maintenant les valeurs du formulaire, comme le fait
     `/github/test` depuis toujours : deux boutons jumeaux, un seul comportement. */
  test('POST /api/gitlab/test valide ce qui est À L’ÉCRAN, pas ce qui est enregistré', async () => {
    const vraiUrl = app.gitlabUrl;
    const vraiToken = app.state.token;

    // Base vidée de sa connexion : c'est l'état d'une installation neuve.
    await app.api('PUT', '/api/config', { gitlab_url: '', access_token: '' });
    const rienDuTout = await app.api('POST', '/api/gitlab/test', {});
    assert.equal(rienDuTout.status, 400);
    assert.match(rienDuTout.body.error, /Renseigne/i,
      'le message dit quoi faire, il n’accuse pas l’utilisateur d’une case interne');

    // Les valeurs du formulaire suffisent : rien n'a été enregistré entre-temps.
    const duFormulaire = await app.api('POST', '/api/gitlab/test', { gitlab_url: vraiUrl, access_token: vraiToken });
    assert.equal(duFormulaire.status, 200, JSON.stringify(duFormulaire.body));
    assert.ok(duFormulaire.body.count >= 1, 'il rend le nombre de projets joignables');
    assert.equal((await app.api('GET', '/api/config')).body.gitlab_url, '',
      'tester n’enregistre rien : c’est « Enregistrer » qui enregistre');

    // Une URL fausse échoue, avec le détail — et non un « non configuré » trompeur.
    const mauvaise = await app.api('POST', '/api/gitlab/test', { gitlab_url: 'http://127.0.0.1:1', access_token: vraiToken });
    assert.equal(mauvaise.status, 400);
    assert.doesNotMatch(String(mauvaise.body.error), /non configuré/i);

    await app.configure();   // on remet la connexion pour la suite du fichier
  });

  test('GET /api/gitlab/projects marque les dépôts déjà ajoutés', async () => {
    const { body } = await app.api('GET', '/api/gitlab/projects');
    assert.equal(body.length, 2);
    assert.equal(body[0].project, 'grp/app');
    assert.equal(body[0].already, false);
  });

  test('POST /api/repos déduit le chemin du projet depuis l’URL', async () => {
    const { status, body } = await app.api('POST', '/api/repos', { url: 'https://gitlab.test/grp/app.git', branch_pattern: '' });
    assert.equal(status, 200);
    assert.equal(body.project, 'grp/app');
    assert.equal(body.enabled, 1);
    repoId = body.id;

    const sansUrl = await app.api('POST', '/api/repos', { branch_pattern: 'PROJ-' });
    assert.equal(sansUrl.status, 400);
  });

  test('POST /api/repos/bulk ajoute en masse et ignore les doublons', async () => {
    const { body } = await app.api('POST', '/api/repos/bulk', {
      projects: [{ project: 'grp/app', url: 'https://gitlab.test/grp/app.git' }, { project: 'grp/lib', url: 'https://gitlab.test/grp/lib.git' }],
      branch_pattern: '',
    });
    assert.deepEqual(body, { added: 1, skipped: 1 });

    const vide = await app.api('POST', '/api/repos/bulk', { projects: [] });
    assert.equal(vide.status, 400);
  });

  test('PUT /api/repos/:id modifie, DELETE supprime', async () => {
    const modif = await app.api('PUT', `/api/repos/${repoId}`, { branch_pattern: 'PROJ-', enabled: 0 });
    assert.equal(modif.body.branch_pattern, 'PROJ-');
    assert.equal(modif.body.enabled, 0);
    await app.api('PUT', `/api/repos/${repoId}`, { branch_pattern: '', enabled: 1 });

    assert.equal((await app.api('PUT', '/api/repos/99999', {})).status, 400);

    const liste = await app.api('GET', '/api/repos');
    const lib = liste.body.find((r) => r.project === 'grp/lib');
    assert.equal((await app.api('DELETE', `/api/repos/${lib.id}`)).status, 200);
    assert.equal((await app.api('GET', '/api/repos')).body.length, 1);
  });

  test('GET /api/gitlab/branches liste les branches et la branche par défaut', async () => {
    const { body } = await app.api('GET', `/api/gitlab/branches?repo_id=${repoId}`);
    assert.equal(body.default, 'main');
    assert.ok(body.branches.includes('feature/PROJ-21977-calcul'));
    assert.equal((await app.api('GET', '/api/gitlab/branches?repo_id=99999')).status, 400);
  });

  /* ---------- Règles de review ---------- */

  test('CRUD des règles de review, avec validation du déclencheur', async () => {
    const sansDeclencheur = await app.api('POST', '/api/rules', { content: 'vérifie tout' });
    assert.equal(sansDeclencheur.status, 400, 'une règle sans branche ni chemin est refusée');

    const regle = await app.api('POST', '/api/rules', {
      path_match: '*.sql', label: 'SQL', content: 'Vérifie la réversibilité des migrations.',
    });
    assert.equal(regle.status, 200);
    const id = regle.body.id;

    const maj = await app.api('PUT', `/api/rules/${id}`, { label: 'Migration SQL', enabled: 1 });
    assert.equal(maj.body.label, 'Migration SQL');
    assert.equal((await app.api('PUT', '/api/rules/99999', {})).status, 400);

    const branche = await app.api('POST', '/api/rules', { branch_match: 'PROJ-', content: 'Cite le ticket.' });
    assert.equal(branche.status, 200);

    const liste = await app.api('GET', '/api/rules');
    assert.equal(liste.body.length, 2);
    await app.api('DELETE', `/api/rules/${branche.body.id}`);
    assert.equal((await app.api('GET', '/api/rules')).body.length, 1);
  });

  /* ---------- Découverte des MR ---------- */

  test('POST /api/discover crée les MR ouvertes et applique le filtre de branche', async () => {
    const { body } = await app.api('POST', '/api/discover');
    assert.equal(body.found, 2);
    assert.equal(body.created, 2);
    assert.deepEqual(body.errors, []);

    const relance = await app.api('POST', '/api/discover');
    assert.equal(relance.body.created, 0, 'une 2e découverte ne duplique rien');
    assert.equal(relance.body.updated, 2);

    /* En mode démo, la forge n'existe pas : la découverte ne doit PAS partir sur le réseau
       ni rendre une erreur par dépôt — elle rend simplement ce qui est déjà connu. */
    process.env.MERGERIE_DEMO = '1';
    try {
      const demo = await app.api('POST', '/api/discover');
      assert.deepEqual(demo.body.errors, [], 'aucune erreur de token en démo');
      assert.equal(demo.body.created, 0);
      assert.equal(demo.body.updated, 0);
      assert.equal(demo.body.found, 2, 'la démo rend les MR déjà présentes');
    } finally {
      delete process.env.MERGERIE_DEMO;
    }

    // Avec un filtre de branche, seule la MR correspondante est vue comme ouverte.
    await app.api('PUT', `/api/repos/${repoId}`, { branch_pattern: 'PROJ-' });
    const filtree = await app.api('POST', '/api/discover');
    assert.equal(filtree.body.found, 1);
    await app.api('PUT', `/api/repos/${repoId}`, { branch_pattern: '' });
    await app.api('POST', '/api/discover');
  });

  test('un dépôt dont la récupération des MR est coupée est ignoré, sans perdre les MR déjà là', async () => {
    await app.api('POST', '/api/discover');
    const avant = (await app.api('GET', '/api/mrs')).body.length;
    assert.ok(avant > 0, 'il faut des MR déjà récupérées pour que le test ait un sens');

    const off = await app.api('PUT', `/api/repos/${repoId}`, { fetch_mrs: false });
    assert.equal(off.body.fetch_mrs, 0);

    const scan = await app.api('POST', '/api/discover');
    assert.equal(scan.body.repos, 0, 'le dépôt n’est plus interrogé du tout');
    assert.equal(scan.body.found, 0);

    /* Le point important : couper la récupération ne PURGE pas. Les merge requests déjà
       dans la file — et leurs rapports — doivent survivre, sinon décocher devient destructif. */
    assert.equal((await app.api('GET', '/api/mrs')).body.length, avant);

    // Et le dépôt reste actif par ailleurs : `enabled` n'a pas bougé.
    assert.equal(off.body.enabled, 1);

    const on = await app.api('PUT', `/api/repos/${repoId}`, { fetch_mrs: true });
    assert.equal(on.body.fetch_mrs, 1);
    assert.equal((await app.api('POST', '/api/discover')).body.repos, 1);
  });

  test('les autres modifications d’un dépôt ne remettent pas la récupération à zéro', async () => {
    await app.api('PUT', `/api/repos/${repoId}`, { fetch_mrs: false });
    // Un PUT qui ne parle pas de fetch_mrs (renommage, pattern…) doit le laisser tel quel.
    const apres = await app.api('PUT', `/api/repos/${repoId}`, { branch_pattern: 'PROJ-' });
    assert.equal(apres.body.fetch_mrs, 0, 'un champ absent du corps reste inchangé');
    await app.api('PUT', `/api/repos/${repoId}`, { fetch_mrs: true, branch_pattern: '' });
    await app.api('POST', '/api/discover');
  });

  test('GET /api/mrs enrichit chaque MR (ticket, risque, statut)', async () => {
    const { body } = await app.api('GET', '/api/mrs');
    assert.equal(body.length, 2);
    const mr = body.find((m) => m.iid === 7);
    mrId = mr.id;
    assert.equal(mr.project, 'grp/app');
    assert.equal(mr.status, 'to_review');
    assert.equal(mr.has_review, false);
    assert.equal(mr.ticket_key, 'PROJ-21977', 'la clé est extraite du titre entre crochets');
    assert.deepEqual(mr.risk.map((r) => r.label), ['Migration SQL'], 'db/migration.sql déclenche la règle *.sql');

    const filtre = await app.api('GET', '/api/mrs?status=to_review');
    assert.equal(filtre.body.length, 2);
    const autre = body.find((m) => m.iid === 8);
    assert.equal(autre.ticket_key, null, 'pas de ticket déductible pour chore/menage');
  });

  test('GET /api/mrs/:id renvoie le détail, 400 si inconnue', async () => {
    const { body } = await app.api('GET', `/api/mrs/${mrId}`);
    assert.equal(body.mr.iid, 7);
    assert.equal(body.review, null);
    assert.deepEqual(body.comments, []);
    assert.equal(body.ticket.jira_key, 'PROJ-21977');
    assert.equal(body.ticket.jira_configured, false);
    assert.equal((await app.api('GET', '/api/mrs/99999')).status, 400);
  });

  test('GET /api/notifications rejoue les événements après un curseur', async () => {
    const tout = await app.api('GET', '/api/notifications');
    assert.ok(tout.body.events.length >= 2, 'chaque MR découverte émet un événement');
    assert.ok(tout.body.events.some((e) => e.type === 'mr_new'));
    const apres = await app.api('GET', `/api/notifications?after=${tout.body.latest}`);
    assert.deepEqual(apres.body.events, [], 'rien de neuf après le dernier id vu');
  });

  /* ---------- Contexte de ticket ---------- */

  test('Contexte de ticket : texte, capture, puis suppression de la capture', async () => {
    const ok = await app.api('POST', `/api/mrs/${mrId}/ticket`, { text: '  Spécification métier  ', image: PNG });
    assert.deepEqual(ok.body, { ok: true, has_text: true, has_image: true });

    const detail = await app.api('GET', `/api/mrs/${mrId}`);
    assert.equal(detail.body.ticket.text, 'Spécification métier');
    assert.equal(detail.body.ticket.has_image, true);

    const image = await app.api('GET', `/api/mrs/${mrId}/ticket-image`);
    assert.equal(image.status, 200);

    const sansImage = await app.api('POST', `/api/mrs/${mrId}/ticket`, { text: 'x', removeImage: true });
    assert.equal(sansImage.body.has_image, false);
    assert.equal((await app.api('GET', `/api/mrs/${mrId}/ticket-image`)).status, 404);

    const mauvaise = await app.api('POST', `/api/mrs/${mrId}/ticket`, { image: 'pas-une-data-url' });
    assert.equal(mauvaise.status, 400);
  });

  /* ---------- Vérificateurs (plan_add_verify.md §3) ---------- */

  test('Vérificateurs : création, couverture déclarée, garde-fous de configuration', async () => {
    /* La famille « script » n'existe plus : un vieux client qui la demande est REFUSÉ, pas
       corrigé en silence — accepter en changeant la nature de la demande ferait croire que son
       contrat JSON est toujours honoré. */
    const ancien = await app.api('POST', '/api/verifiers', {
      name: 'integ', kind: 'script', command: '/usr/local/bin/verify.sh',
    });
    assert.equal(ancien.status, 400);
    assert.match(ancien.body.error, /script/i);
    // Sans commande, il n'y a rien à lancer : on refuse au lieu d'enregistrer une coquille.
    assert.equal((await app.api('POST', '/api/verifiers', { name: 'vide', commands: [] })).status, 400);
    assert.equal((await app.api('POST', '/api/verifiers', { name: '  ', commands: ['/bin/true'] })).status, 400);

    const cree = await app.api('POST', '/api/verifiers', {
      name: 'integ', commands: ['/usr/local/bin/verify.sh --ci'], timeout_s: 120,
      repos: [{ repo_id: repoId, mode: 'worktree' }],
    });
    assert.equal(cree.status, 200);
    assert.equal(cree.body.timeout_s, 120);
    assert.equal(cree.body.run_base, 1, 'le double run causal est actif par défaut');
    assert.equal(cree.body.comment_on_forge, 0, 'commenter la forge reste un choix explicite');
    assert.deepEqual(cree.body.repos.map((r) => [r.repo_id, r.mode]), [[repoId, 'worktree']]);

    // Le nom identifie le vérificateur dans l'UI et les rapports : pas de doublon.
    const dup = await app.api('POST', '/api/verifiers', { name: 'integ', commands: ['/bin/true'] });
    assert.equal(dup.status, 400);
    assert.match(dup.body.error, /existe déjà/);

    /* Mode « in place » : chemin absolu ET consentement. Sans les deux, on ferait un checkout
       dans un répertoire de travail sans que personne l'ait autorisé. */
    const sansDir = await app.api('PUT', `/api/verifiers/${cree.body.id}`, {
      repos: [{ repo_id: repoId, mode: 'in_place', checkout_allowed: true }],
    });
    assert.equal(sansDir.status, 400);
    assert.match(sansDir.body.error, /absolu/);
    const sansAccord = await app.api('PUT', `/api/verifiers/${cree.body.id}`, {
      repos: [{ repo_id: repoId, mode: 'in_place', workdir: '/tmp/wd' }],
    });
    assert.equal(sansAccord.status, 400);
    assert.match(sansAccord.body.error, /autorisation|permission/i);

    const ok = await app.api('PUT', `/api/verifiers/${cree.body.id}`, {
      timeout_s: 300, run_base: false,
      repos: [{ repo_id: repoId, mode: 'in_place', workdir: '/tmp/wd', checkout_allowed: true }],
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.timeout_s, 300);
    assert.equal(ok.body.run_base, 0);
    assert.equal(ok.body.repos[0].workdir, '/tmp/wd');

    // Un timeout absurde est ramené dans les bornes plutôt que refusé.
    const borne = await app.api('PUT', `/api/verifiers/${cree.body.id}`, { timeout_s: 999999 });
    assert.equal(borne.body.timeout_s, 7200);
    assert.equal(borne.body.repos.length, 1, 'une couverture absente du corps reste inchangée');

    /* « Quel vérificateur couvre ces dépôts » : c'est ce qui décide si le bouton Vérifier est
       actif. Un dépôt non couvert ne doit remonter aucun vérificateur, jamais un partiel. */
    const pour = await app.api('GET', `/api/verifiers/for?repos=${repoId}`);
    assert.deepEqual(pour.body.verifiers.map((x) => x.name), ['integ']);
    const autreRepo = (await app.api('POST', '/api/repos', { project: 'grp/lib', url: 'https://gitlab.test/grp/lib.git' })).body;
    assert.deepEqual((await app.api('GET', `/api/verifiers/for?repos=${repoId},${autreRepo.id}`)).body.verifiers, [],
      'couvrir un dépôt sur deux ne suffit pas');
    assert.deepEqual((await app.api('GET', '/api/verifiers/for?repos=')).body.verifiers, []);

    await app.api('DELETE', `/api/repos/${autreRepo.id}`);
    await app.api('DELETE', `/api/verifiers/${cree.body.id}`);
    assert.deepEqual((await app.api('GET', '/api/verifiers')).body, []);
  });

  /* ---------- Jira ---------- */

  test('Jira : test de connexion, récupération et enrichissement d’une MR', async () => {
    app.state.jiraIssues['PROJ-21977'] = {
      key: 'PROJ-21977',
      fields: {
        summary: 'Calculer le total',
        description: {
          type: 'doc',
          content: [
            { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Besoin' }] },
            { type: 'paragraph', content: [{ type: 'text', text: 'Total ', marks: [{ type: 'strong' }] }, { type: 'text', text: 'TTC' }] },
          ],
        },
      },
      /* Trois commentaires : un bavardage, le « #tech » (l'éditeur de Jira en fait un titre « # tech »),
         et un « #dev » — SEUL celui du marqueur configuré rejoint le contexte. */
      comments: [
        { id: '1', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Reproduit en préprod.' }] }] } },
        { id: '2', body: { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'tech' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'Arrondir au centime sur la dernière ligne.' }] }] } },
        { id: '3', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '#dev Passer par le service de taxes.' }] }] } },
      ],
    };

    const nonConfig = await app.api('POST', '/api/jira/test', { key: 'PROJ-21977' });
    assert.equal(nonConfig.status, 400, 'sans identifiants Jira, on refuse tout de suite');

    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'a@b.c', jira_token: 'jt' });
    assert.equal((await app.api('GET', '/api/status')).body.jiraConfigured, true);

    const sansCle = await app.api('POST', '/api/jira/test', {});
    assert.equal(sansCle.status, 400);

    const test = await app.api('POST', '/api/jira/test', { key: 'PROJ-21977' });
    assert.deepEqual(test.body, { ok: true, key: 'PROJ-21977', summary: 'Calculer le total' });

    /* LE JETON ENREGISTRÉ NE PART PAS VERS UNE AUTRE ADRESSE : l'URL changée avec le masque
       `***` faisait envoyer le jeton en base à l'hôte choisi par la requête. */
    const detourne = await app.api('POST', '/api/jira/test', { key: 'PROJ-21977', jira_url: 'https://ailleurs.example', jira_token: '***' });
    assert.equal(detourne.status, 400, detourne.text);
    assert.match(detourne.body.error, /retapez le jeton|type the token again/);
    const ghDetourne = await app.api('POST', '/api/gitlab/test', { gitlab_url: 'https://ailleurs.example', access_token: '***' });
    assert.equal(ghDetourne.status, 400, 'même règle pour la forge');
    const inconnu = await app.api('POST', '/api/jira/test', { key: 'PROJ-0' });
    assert.equal(inconnu.status, 400);
    assert.match(inconnu.body.error, /404/);

    const fetch = await app.api('POST', '/api/jira/fetch', { key: 'proj-21977' });
    assert.equal(fetch.body.key, 'PROJ-21977');
    assert.match(fetch.body.context, /^# Calculer le total/);
    assert.match(fetch.body.context, /## Besoin/);
    assert.match(fetch.body.context, /\*\*Total \*\*TTC/);
    // Le commentaire « #tech », et lui seul, sous son titre ; le marqueur n'y est plus.
    assert.match(fetch.body.context, /## Précision technique \(commentaire #tech\)\n\nArrondir au centime sur la dernière ligne\./);
    assert.doesNotMatch(fetch.body.context, /Reproduit en préprod|Passer par le service|# tech/);

    const refresh = await app.api('POST', `/api/mrs/${mrId}/jira-refresh`);
    assert.equal(refresh.body.ok, true);
    const detail = await app.api('GET', `/api/mrs/${mrId}`);
    assert.match(detail.body.ticket.jira_text, /Calculer le total/);
    assert.match(detail.body.ticket.jira_text, /Arrondir au centime/, 'le contexte rangé sur la MR porte le commentaire technique');

    // Le marqueur se règle (Réglages → Jira) : « #dev » retient l'autre commentaire ; vidé, « #tech » revient.
    await app.configure({ jira_tech_marker: '#dev' });
    const dev = await app.api('POST', '/api/jira/fetch', { key: 'PROJ-21977' });
    assert.match(dev.body.context, /## Précision technique \(commentaire #dev\)\n\nPasser par le service de taxes\./);
    assert.doesNotMatch(dev.body.context, /Arrondir au centime/);
    await app.configure({ jira_tech_marker: '' });
    assert.equal((await app.api('GET', '/api/config')).body.jira_tech_marker, '#tech');
  });

  test('Jira (onglet) : liste des tickets affectés + détail avec métadonnées et commentaires', async () => {
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'a@b.c', jira_token: 'jt' });
    app.state.jiraIssues['PROJ-500'] = {
      key: 'PROJ-500',
      comments: [{ author: { displayName: 'PO' }, created: '2026-07-20T10:00:00.000+0000', body: { type: 'doc', content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Premier commentaire.' }] },
        { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'm-1', type: 'file', alt: 'capture.png' } }] },
      ] } }],
      fields: {
        summary: 'Ticket affecté', status: { name: 'En cours', statusCategory: { key: 'indeterminate' } },
        priority: { name: 'Haute' }, issuetype: { name: 'Bug' },
        assignee: { displayName: 'Moi' }, reporter: { displayName: 'PO' }, labels: ['urgent'],
        description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Le contenu du ticket.' }] }] },
        attachment: [{ id: '7001', filename: 'capture.png', size: 2048, mimeType: 'image/png', created: '2026-07-20T09:00:00.000+0000', author: { displayName: 'PO' } }],
      },
    };

    // Filtre par assigné : « moi » + les personnes ayant des tickets.
    const asg = await app.api('GET', '/api/jira/assignees');
    assert.equal(asg.status, 200);
    assert.equal(asg.body.configured, true);
    assert.equal(asg.body.me.name, 'Testeur courant');
    assert.ok(asg.body.people.length >= 1, 'au moins une personne candidate');

    // Tickets (par défaut = mes tickets) : la liste renvoie le ticket avec ses métadonnées.
    const tickets = await app.api('GET', '/api/jira/tickets');
    assert.equal(tickets.status, 200);
    assert.equal(tickets.body.configured, true);
    const it = tickets.body.issues.find((i) => i.key === 'PROJ-500');
    assert.ok(it, 'le ticket est listé');
    assert.equal(it.status, 'En cours');
    assert.equal(it.statusCategory, 'indeterminate');
    assert.equal(it.priority, 'Haute');
    assert.equal(it.assignee.name, 'Moi');

    const dd = await app.api('GET', '/api/jira/issue/PROJ-500');
    assert.equal(dd.status, 200);
    assert.match(dd.body.issue.descriptionMd, /Le contenu du ticket/);
    assert.equal(dd.body.issue.comments.length, 1);
    assert.equal(dd.body.issue.comments[0].author, 'PO');
    assert.match(dd.body.issue.comments[0].bodyMd, /Premier commentaire/);
    // Image EMBARQUÉE dans un commentaire → résolue vers le proxy (affichage inline).
    assert.match(dd.body.issue.comments[0].bodyMd, /!\[capture\.png\]\(\/api\/jira\/attachment\/7001\)/);
    // Changement d'état : les transitions possibles sont dans le détail, et on peut en appliquer une.
    assert.ok(dd.body.issue.transitions.some((tr) => tr.name === 'Terminé'), 'transition disponible');
    const trOk = await app.api('POST', '/api/jira/issue/PROJ-500/transition', { transitionId: '31' });
    assert.equal(trOk.status, 200);
    assert.equal(trOk.body.ok, true);
    assert.equal((await app.api('POST', '/api/jira/issue/PROJ-500/transition', { transitionId: 'pas-num' })).status, 400, 'transition non numérique refusée');
    // Poster un commentaire : renvoie le commentaire créé (auteur + corps convertis).
    const cAdd = await app.api('POST', '/api/jira/issue/PROJ-500/comment', { text: 'Mon retour\nsur deux lignes' });
    assert.equal(cAdd.status, 200);
    assert.equal(cAdd.body.comment.author, 'Testeur');
    // Le faux Jira rend le commentaire POSTÉ, comme le vrai : le corps relu est celui envoyé, sauts de ligne compris.
    assert.match(cAdd.body.comment.bodyMd, /Mon retour\nsur deux lignes/);
    assert.equal((await app.api('POST', '/api/jira/issue/PROJ-500/comment', { text: '   ' })).status, 400, 'commentaire vide refusé');
    // Pièces jointes : métadonnées dans le détail, contenu via le proxy (auth côté serveur).
    assert.equal(dd.body.issue.attachments.length, 1);
    assert.equal(dd.body.issue.attachments[0].filename, 'capture.png');
    const dl = await app.api('GET', '/api/jira/attachment/7001');
    assert.equal(dl.status, 200);
    assert.match(dl.text, /contenu-7001/, 'le contenu binaire est bien proxifié');
    // Sécurité : un type non-raster (ici text/plain) n'est JAMAIS servi inline, + en-têtes durcis.
    assert.match(dl.headers.get('content-disposition') || '', /^attachment; filename=/);
    assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
    assert.match(dl.headers.get('content-security-policy') || '', /sandbox/);
    assert.equal((await app.api('GET', '/api/jira/attachment/pas-un-id')).status, 400, 'id non numérique refusé');
    delete app.state.jiraIssues['PROJ-500'];
  });

  /* LES TICKETS LIÉS. Jira décrit le lien depuis les DEUX bouts dans le même objet : le
     libellé `outward` va avec `outwardIssue`, `inward` avec `inwardIssue`. Se tromper de moitié
     inverse le sens — « bloque » au lieu de « est bloqué par » — et un lien inversé est pire
     qu'un lien absent : c'est ce croisement-là que l'épreuve garde. */
  test('Jira : les tickets liés arrivent avec le bon sens de relation', async () => {
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'a@b.c', jira_token: 'jt' });
    const etat = (nom, cat) => ({ name: nom, statusCategory: { key: cat } });
    const lie = (cle, resume, cat = 'new') => ({ key: cle, fields: { summary: resume, status: etat('À faire', cat), issuetype: { name: 'Tâche', iconUrl: 'https://jira/icone.png' }, priority: { name: 'Basse' } } });
    app.state.jiraIssues['LINK-1'] = {
      key: 'LINK-1',
      fields: {
        summary: 'Ticket avec des liens', status: etat('En cours', 'indeterminate'),
        issuetype: { name: 'Bug' },
        issuelinks: [
          { id: '1', type: { name: 'Blocks', inward: 'est bloqué par', outward: 'bloque' }, inwardIssue: lie('LINK-2', 'Le ticket bloquant') },
          { id: '2', type: { name: 'Blocks', inward: 'est bloqué par', outward: 'bloque' }, outwardIssue: lie('LINK-3', 'Le ticket bloqué') },
          { id: '3', type: { name: 'Duplicate', inward: 'est dupliqué par', outward: 'duplique' }, outwardIssue: lie('LINK-4', 'Le doublon', 'done') },
        ],
        subtasks: [lie('LINK-5', 'La sous-tâche')],
        // Un parent qui n'est PAS un epic : il a sa place ici, l'epic a la sienne dans les détails.
        parent: { key: 'LINK-9', fields: { summary: 'La story parente', issuetype: { name: 'Story', hierarchyLevel: 0 } } },
      },
    };
    const d = (await app.api('GET', '/api/jira/issue/LINK-1')).body.issue;
    const par = Object.fromEntries((d.related || []).map((r) => [r.key, r]));
    assert.equal(d.related.length, 5, 'liens, sous-tâche et parent, tous présents');
    assert.equal(par['LINK-2'].relation, 'est bloqué par', 'le libellé ENTRANT va avec inwardIssue');
    assert.equal(par['LINK-3'].relation, 'bloque', '…et le SORTANT avec outwardIssue');
    assert.equal(par['LINK-2'].summary, 'Le ticket bloquant');
    assert.equal(par['LINK-2'].status, 'À faire');
    assert.equal(par['LINK-2'].typeIcon, 'https://jira/icone.png');
    assert.match(par['LINK-2'].url, /\/browse\/LINK-2$/, 'chaque lien porte son adresse Jira');
    assert.equal(par['LINK-4'].statusCategory, 'done', 'une dépendance levée se voit');
    assert.equal(par['LINK-5'].direction, 'subtask');
    assert.equal(par['LINK-9'].direction, 'parent');

    // Un ticket sans le moindre lien renvoie une liste vide, pas une absence de champ.
    app.state.jiraIssues['LINK-0'] = { key: 'LINK-0', fields: { summary: 'Ticket seul', status: etat('À faire', 'new') } };
    assert.deepEqual((await app.api('GET', '/api/jira/issue/LINK-0')).body.issue.related, []);

    /* Un parent QUI EST un epic reste dans les détails et ne se dédouble pas dans les liés :
       la même information à deux endroits ferait croire à deux rattachements. */
    app.state.jiraIssues['LINK-6'] = {
      key: 'LINK-6',
      fields: {
        summary: 'Ticket d’un epic', status: etat('À faire', 'new'),
        parent: { key: 'LINK-7', fields: { summary: 'L’epic', issuetype: { name: 'Epic', hierarchyLevel: 1 } } },
      },
    };
    const e = (await app.api('GET', '/api/jira/issue/LINK-6')).body.issue;
    assert.equal(e.epic.key, 'LINK-7');
    assert.deepEqual(e.related, []);
    for (const k of ['LINK-0', 'LINK-1', 'LINK-6']) delete app.state.jiraIssues[k];
  });

  test('Jira : surveiller un ticket notifie son changement d’état, et seulement lui', async () => {
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'a@b.c', jira_token: 'jt' });
    const etat = (nom, cat) => ({ name: nom, statusCategory: { key: cat } });
    app.state.jiraIssues['WATCH-1'] = { key: 'WATCH-1', fields: { summary: 'Ticket suivi', status: etat('À faire', 'new') } };
    app.state.jiraIssues['WATCH-2'] = { key: 'WATCH-2', fields: { summary: 'Ticket témoin', status: etat('À faire', 'new') } };

    assert.equal((await app.api('POST', '/api/jira/watch', { key: 'pas une clé' })).status, 400, 'clé invalide refusée');

    // L'ajout mémorise l'état COURANT : c'est ce qui évite une fausse notification au 1er passage.
    const add = await app.api('POST', '/api/jira/watch', { key: 'watch-1', note: 'bloque la migration facturation' });
    assert.equal(add.status, 200);
    assert.equal(add.body.key, 'WATCH-1', 'la clé est normalisée en majuscules');
    assert.equal(add.body.status, 'À faire');
    assert.equal(add.body.note, 'bloque la migration facturation', 'la raison de surveiller est conservée');
    assert.equal((await app.api('POST', '/api/jira/watch', { key: 'WATCH-1' })).status, 400, 'doublon refusé');
    await app.api('POST', '/api/jira/watch', { key: 'WATCH-2' });

    const vu = (await app.api('GET', '/api/notifications')).body.latest;
    const rien = await app.api('POST', '/api/jira/watch/check');
    assert.equal(rien.body.changed, 0, 'aucun changement tant que Jira ne bouge pas');
    assert.deepEqual((await app.api('GET', `/api/notifications?after=${vu}`)).body.events.filter((e) => e.type === 'jira_status'), [],
      'une vérification sans changement ne notifie rien');

    // Jira bouge sur UN seul des deux tickets.
    app.state.jiraIssues['WATCH-1'].fields.status = etat('En cours', 'indeterminate');
    const bouge = await app.api('POST', '/api/jira/watch/check');
    assert.equal(bouge.body.changed, 1);

    const evts = (await app.api('GET', `/api/notifications?after=${vu}`)).body.events.filter((e) => e.type === 'jira_status');
    assert.equal(evts.length, 1, 'un seul ticket a bougé, une seule notification');
    assert.equal(evts[0].key, 'WATCH-1');
    assert.equal(evts[0].from, 'À faire');
    assert.equal(evts[0].to, 'En cours');

    // Le nouvel état devient la référence : re-vérifier ne renotifie pas le même changement.
    assert.equal((await app.api('POST', '/api/jira/watch/check')).body.changed, 0);
    const liste = await app.api('GET', '/api/jira/watch');
    const suivi = liste.body.watched.find((w) => w.key === 'WATCH-1');
    assert.equal(suivi.status, 'En cours');
    assert.ok(suivi.changed_at, 'la date du changement est mémorisée');
    /* La raison survit aux vérifications : elles réécrivent le résumé et l'état, pas la note.
       C'est le genre de perte qu'on ne remarque que des semaines plus tard. */
    assert.equal(suivi.note, 'bloque la migration facturation');

    /* Elle se corrige sans retirer le ticket : le retirer perdrait sa date d'ajout et son
       dernier état connu, et le ré-ajouter notifierait un faux changement. */
    const modif = await app.api('PATCH', '/api/jira/watch/WATCH-1', { note: 'suivi pour la démo client' });
    assert.equal(modif.status, 200);
    assert.equal(modif.body.note, 'suivi pour la démo client');
    assert.equal(modif.body.added_at, suivi.added_at, 'la date d’ajout ne bouge pas');
    assert.equal(modif.body.status, 'En cours', '…ni l’état connu');
    // Vider la note est un choix valable : on ne force pas à garder un rappel périmé.
    assert.equal((await app.api('PATCH', '/api/jira/watch/WATCH-1', { note: '  ' })).body.note, '');
    await app.api('PATCH', '/api/jira/watch/WATCH-1', { note: 'suivi pour la démo client' });
    // Une note démesurée est tronquée, pas refusée : la liste doit rester lisible.
    const longue = await app.api('PATCH', '/api/jira/watch/WATCH-1', { note: 'x'.repeat(900) });
    assert.equal(longue.body.note.length, 500);
    await app.api('PATCH', '/api/jira/watch/WATCH-1', { note: 'suivi pour la démo client' });
    // Un ticket non surveillé n'a pas de note à modifier.
    assert.equal((await app.api('PATCH', '/api/jira/watch/INCONNU-9', { note: 'x' })).status, 400);

    // Compteur du menu : les tickets en cours qui me sont affectés.
    await app.api('POST', '/api/jira/watch/check');
    const badge = await app.api('GET', '/api/jira/badge');
    assert.equal(badge.status, 200);
    assert.equal(badge.body.configured, true);

    // Un ticket disparu de Jira est signalé sur sa ligne, sans faire échouer les autres.
    delete app.state.jiraIssues['WATCH-2'];
    const perdu = await app.api('POST', '/api/jira/watch/check');
    assert.equal(perdu.body.errors, 1);
    assert.ok((await app.api('GET', '/api/jira/watch')).body.watched.find((w) => w.key === 'WATCH-2').error);

    /* Deux vérifications SIMULTANÉES ne doivent notifier qu'une fois : sans sérialisation, les
       deux liraient le même ancien état et annonceraient deux fois le même changement. */
    app.state.jiraIssues['WATCH-1'].fields.status = etat('Terminé', 'done');
    const avant = (await app.api('GET', '/api/notifications')).body.latest;
    const [a, b] = await Promise.all([
      app.api('POST', '/api/jira/watch/check'),
      app.api('POST', '/api/jira/watch/check'),
    ]);
    /* On n'affirme PAS que les deux appels se recouvrent : selon le temps d'aller-retour HTTP, le
       second peut démarrer après la fin du premier. L'invariant qui compte ne dépend pas de ça. */
    assert.ok(a.body.changed + b.body.changed >= 1, 'le changement est bien constaté');
    const doubles = (await app.api('GET', `/api/notifications?after=${avant}`)).body.events
      .filter((e) => e.type === 'jira_status' && e.key === 'WATCH-1');
    assert.equal(doubles.length, 1, 'un changement ne produit qu’UNE notification, même vérifié deux fois');

    await app.api('DELETE', '/api/jira/watch/WATCH-1');
    await app.api('DELETE', '/api/jira/watch/WATCH-2');
    assert.deepEqual((await app.api('GET', '/api/jira/watch')).body.watched, []);
    delete app.state.jiraIssues['WATCH-1'];
  });

  test('Jira : sans assigné coché, on prend TOUT — y compris ce qui ne m’est pas affecté', async () => {
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'a@b.c', jira_token: 'jt' });
    const tk = (key, accountId) => ({
      key,
      fields: {
        summary: key, status: { name: 'À faire', statusCategory: { key: 'new' } },
        ...(accountId ? { assignee: { accountId, displayName: accountId } } : {}),
      },
    });
    app.state.jiraIssues['ASG-1'] = tk('ASG-1', 'me-test');    // à moi
    app.state.jiraIssues['ASG-2'] = tk('ASG-2', 'autre-001');  // à quelqu'un d'autre
    app.state.jiraIssues['ASG-3'] = tk('ASG-3', null);         // à personne

    const cles = (b) => b.issues.map((i) => i.key).filter((k) => k.startsWith('ASG-')).sort();

    // Une sélection explicite reste une sélection.
    const moi = await app.api('GET', '/api/jira/tickets?assignees=me-test');
    assert.deepEqual(cles(moi.body), ['ASG-1']);

    /* Vide = aucune contrainte d'assigné. Avant, le serveur retombait sur `currentUser()` :
       décocher tout le monde ramenait ses propres tickets, soit l'inverse de la demande. */
    const tout = await app.api('GET', '/api/jira/tickets?assignees=');
    assert.deepEqual(cles(tout.body), ['ASG-1', 'ASG-2', 'ASG-3'],
      'le non-assigné et celui d’autrui doivent remonter');

    /* Personne de coché ET les terminés inclus : sans contrainte, la JQL se réduirait à un
       ORDER BY, que Jira Cloud refuse en 400 (« unbounded »). On vérifie donc qu'une clause
       est bien présente — c'est la requête envoyée qui compte, pas la réponse du faux Jira. */
    app.state.calls.length = 0;
    await app.api('GET', '/api/jira/tickets?assignees=&includeDone=1');
    const rech = app.state.calls.filter((c) => c.path.includes('/search')).pop();
    const jql = decodeURIComponent(new URL(`http://x${rech.path}`).searchParams.get('jql'));
    assert.ok(!/^\s*ORDER BY/i.test(jql), `JQL sans contrainte : ${jql}`);
    assert.match(jql, /updated >= -365d/);

    for (const k of ['ASG-1', 'ASG-2', 'ASG-3']) delete app.state.jiraIssues[k];
  });

  test('Jira : le filtre par projet est appliqué PAR Jira, pas après coup', async () => {
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'a@b.c', jira_token: 'jt' });
    const tk = (key, projet) => ({
      key,
      fields: {
        summary: key, status: { name: 'À faire', statusCategory: { key: 'new' } },
        project: { key: projet, name: `Projet ${projet}` },
      },
    });
    app.state.jiraIssues['AAA-1'] = tk('AAA-1', 'AAA');
    app.state.jiraIssues['BBB-1'] = tk('BBB-1', 'BBB');

    const cles = (b) => b.issues.map((i) => i.key).filter((k) => /^(AAA|BBB)-/.test(k)).sort();
    assert.deepEqual(cles((await app.api('GET', '/api/jira/tickets?assignees=')).body), ['AAA-1', 'BBB-1']);

    /* Le nerf du problème : le résultat Jira est plafonné et trié par date de mise à jour.
       Filtrer côté navigateur ne filtrerait qu'un extrait — les tickets du projet voulu
       pouvant se trouver hors de cet extrait, ils disparaissaient de la liste. */
    const filtre = await app.api('GET', '/api/jira/tickets?assignees=&projects=AAA');
    assert.deepEqual(cles(filtre.body), ['AAA-1']);

    app.state.calls.length = 0;
    await app.api('GET', '/api/jira/tickets?assignees=&projects=AAA');
    const rech = app.state.calls.filter((c) => c.path.includes('/search')).pop();
    const jql = decodeURIComponent(new URL(`http://x${rech.path}`).searchParams.get('jql'));
    assert.match(jql, /project IN \("AAA"\)/, `la contrainte doit être dans la JQL : ${jql}`);

    // Une clé qui n'en est pas une n'atteint jamais la requête.
    app.state.calls.length = 0;
    await app.api('GET', '/api/jira/tickets?assignees=&projects=AAA%22%20OR%20x');
    const rech2 = app.state.calls.filter((c) => c.path.includes('/search')).pop();
    const jql2 = decodeURIComponent(new URL(`http://x${rech2.path}`).searchParams.get('jql'));
    assert.ok(!/ OR x/.test(jql2), `injection dans la JQL : ${jql2}`);

    for (const k of ['AAA-1', 'BBB-1']) delete app.state.jiraIssues[k];
  });

  test('Jira : le filtre par sprint est posé dans la JQL, comme le projet', async () => {
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'a@b.c', jira_token: 'jt' });
    app.state.jiraFields = [
      { id: 'customfield_10020', name: 'Itération', custom: true, schema: { custom: 'com.pyxis.greenhopper.jira:gh-sprint' } },
    ];
    const tk = (key, sprint) => ({
      key,
      fields: {
        summary: key, status: { name: 'À faire', statusCategory: { key: 'new' } },
        ...(sprint ? { customfield_10020: [{ id: sprint, name: `Sprint ${sprint}`, state: 'active' }] } : {}),
      },
    });
    app.state.jiraIssues['SP-1'] = tk('SP-1', 42);
    app.state.jiraIssues['SP-2'] = tk('SP-2', 43);
    app.state.jiraIssues['SP-3'] = tk('SP-3', null);
    const cles = (b) => b.issues.map((i) => i.key).filter((k) => k.startsWith('SP-')).sort();

    // Le champ est repéré tout seul : ses valeurs arrivent sur les tickets, normalisées.
    const tout = await app.api('GET', '/api/jira/tickets?assignees=');
    assert.deepEqual(cles(tout.body), ['SP-1', 'SP-2', 'SP-3']);
    assert.deepEqual(tout.body.issues.find((i) => i.key === 'SP-1').sprints, [{ v: '42', l: 'Sprint 42', d: '', etat: 'active' }]);
    assert.deepEqual(tout.body.issues.find((i) => i.key === 'SP-3').sprints, [], 'ticket hors sprint');

    // La contrainte part dans la requête, pas après coup — sinon elle trierait un extrait.
    assert.deepEqual(cles((await app.api('GET', '/api/jira/tickets?assignees=&sprints=42')).body), ['SP-1']);
    assert.deepEqual(cles((await app.api('GET', '/api/jira/tickets?assignees=&sprints=42,43')).body), ['SP-1', 'SP-2']);

    app.state.calls.length = 0;
    await app.api('GET', '/api/jira/tickets?assignees=&sprints=42');
    const rech = app.state.calls.filter((c) => c.path.includes('/search')).pop();
    const q = new URL(`http://x${rech.path}`).searchParams;
    assert.match(decodeURIComponent(q.get('jql')), /sprint IN \(42\)/);
    assert.match(decodeURIComponent(q.get('fields')), /customfield_10020/, 'le champ doit être réclamé');

    // Un identifiant non numérique n'atteint jamais la requête.
    app.state.calls.length = 0;
    await app.api('GET', '/api/jira/tickets?assignees=&sprints=42%29%20OR%20x');
    const jql2 = decodeURIComponent(new URL(`http://x${app.state.calls.filter((c) => c.path.includes('/search')).pop().path}`).searchParams.get('jql'));
    assert.ok(!/OR x/.test(jql2), `injection dans la JQL : ${jql2}`);

    for (const k of ['SP-1', 'SP-2', 'SP-3']) delete app.state.jiraIssues[k];
    app.state.jiraFields = [];
  });

  test('Jira : les statuts décochés sont exclus par Jira, noms personnalisés compris', async () => {
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'a@b.c', jira_token: 'jt' });
    const tk = (key, statut, cat) => ({
      key, fields: { summary: key, status: { name: statut, statusCategory: { key: cat } } },
    });
    /* Un workflow Jira définit ses PROPRES statuts : rien n'est codé en dur côté outil, ni ici
       ni dans le filtre — la liste vient des tickets, et l'exclusion part telle quelle. */
    app.state.jiraIssues['ST-1'] = tk('ST-1', 'En attente de recette', 'indeterminate');
    app.state.jiraIssues['ST-2'] = tk('ST-2', 'À faire', 'new');
    const cles = (b) => b.issues.map((i) => i.key).filter((k) => k.startsWith('ST-')).sort();

    assert.deepEqual(cles((await app.api('GET', '/api/jira/tickets?assignees=')).body), ['ST-1', 'ST-2']);

    const sans = await app.api('GET', '/api/jira/tickets?assignees=&hideStatuses=En%20attente%20de%20recette');
    assert.deepEqual(cles(sans.body), ['ST-2'], 'un statut maison s’exclut comme les autres');

    app.state.calls.length = 0;
    await app.api('GET', '/api/jira/tickets?assignees=&hideStatuses=En%20attente%20de%20recette');
    const jql = decodeURIComponent(new URL(`http://x${app.state.calls.filter((c) => c.path.includes('/search')).pop().path}`).searchParams.get('jql'));
    assert.match(jql, /status NOT IN \("En attente de recette"\)/);

    // Un nom porteur d'un guillemet fermerait la chaîne JQL : il est écarté, pas échappé au petit bonheur.
    app.state.calls.length = 0;
    await app.api('GET', '/api/jira/tickets?assignees=&hideStatuses=%22%29%20OR%20x');
    const jql2 = decodeURIComponent(new URL(`http://x${app.state.calls.filter((c) => c.path.includes('/search')).pop().path}`).searchParams.get('jql'));
    assert.ok(!/status NOT IN/.test(jql2), `nom refusé attendu, JQL obtenue : ${jql2}`);

    for (const k of ['ST-1', 'ST-2']) delete app.state.jiraIssues[k];
  });

  test('Jira : les statuts proposés viennent du WORKFLOW, pas des seuls tickets affichés', async () => {
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'a@b.c', jira_token: 'jt' });
    const st = (nom, cat) => ({ id: nom, name: nom, statusCategory: { key: cat } });
    /* Deux types de tickets partagent des statuts : la réponse Jira les répète, la nôtre non. */
    app.state.jiraProjectStatuses.AAA = [
      { id: '1', name: 'Bug', statuses: [st('À faire', 'new'), st('Bloqué', 'indeterminate'), st('Terminé', 'done')] },
      { id: '2', name: 'Story', statuses: [st('À faire', 'new'), st('En recette', 'indeterminate')] },
    ];

    const r = await app.api('GET', '/api/jira/statuses?projects=AAA');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.statuses.map((x) => x.name),
      ['À faire', 'Bloqué', 'Terminé', 'En recette'],
      'dédoublonnés par nom, tous types de tickets confondus');
    assert.equal(r.body.statuses.find((x) => x.name === 'Bloqué').cat, 'indeterminate',
      'la catégorie suit, c’est elle qui donne la couleur');

    // Un projet inaccessible ne prive pas le filtre des statuts des autres.
    const mixte = await app.api('GET', '/api/jira/statuses?projects=AAA,INCONNU');
    assert.deepEqual(mixte.body.statuses.map((x) => x.name).sort(),
      ['Bloqué', 'En recette', 'Terminé', 'À faire'].sort());

    assert.deepEqual((await app.api('GET', '/api/jira/statuses?projects=')).body.statuses, []);
    app.state.jiraProjectStatuses = {};
  });

  test('Jira : un refus de Jira remonte SON message, pas seulement le code', async () => {
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'a@b.c', jira_token: 'jt' });
    // Le faux Jira renvoie un 400 avec le corps que renvoie le vrai.
    app.state.jiraFail = { status: 400, body: { errorMessages: ['The JQL query is unbounded.'] } };
    const r = await app.api('GET', '/api/jira/tickets?assignees=');
    assert.equal(r.status, 400);
    assert.match(r.body.error, /The JQL query is unbounded/,
      'sans le corps, l’utilisateur ne lit que « Jira 400 Bad Request » et ne peut rien en faire');
    delete app.state.jiraFail;
  });

  test('Jira : l’epic d’un ticket est exposé, et un parent qui n’en est pas un ne l’est pas', async () => {
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'a@b.c', jira_token: 'jt' });
    const parent = (key, type, niveau) => ({
      key, fields: { summary: `Parent ${key}`, issuetype: { name: type, ...(niveau == null ? {} : { hierarchyLevel: niveau }) } },
    });
    app.state.jiraIssues['EPIC-1'] = {
      key: 'EPIC-1',
      fields: { summary: 'Rattaché à un epic', status: { name: 'À faire', statusCategory: { key: 'new' } }, parent: parent('EPIC-100', 'Epic', 1) },
    };
    /* Une SOUS-TÂCHE a elle aussi un `parent` — une story. L'annoncer comme epic serait un
       contresens : c'est le piège de ce champ, et la raison du filtre par niveau. */
    app.state.jiraIssues['EPIC-2'] = {
      key: 'EPIC-2',
      fields: { summary: 'Sous-tâche d’une story', status: { name: 'À faire', statusCategory: { key: 'new' } }, parent: parent('STORY-9', 'Story', 0) },
    };
    app.state.jiraIssues['EPIC-3'] = {
      key: 'EPIC-3',
      fields: { summary: 'Sans parent', status: { name: 'À faire', statusCategory: { key: 'new' } } },
    };

    const list = (await app.api('GET', '/api/jira/tickets')).body.issues;
    const par = (k) => list.find((i) => i.key === k);
    assert.deepEqual(par('EPIC-1').epic,
      { key: 'EPIC-100', summary: 'Parent EPIC-100', color: '', url: `${app.gitlabUrl}/browse/EPIC-100` },
      'l’epic porte sa propre URL : c’est ce qui le rend cliquable');
    assert.equal(par('EPIC-2').epic, null, 'le parent d’une sous-tâche n’est pas un epic');
    assert.equal(par('EPIC-3').epic, null);

    // Le détail porte la même information que la liste.
    assert.deepEqual((await app.api('GET', '/api/jira/issue/EPIC-1')).body.issue.epic,
      { key: 'EPIC-100', summary: 'Parent EPIC-100', color: '', url: `${app.gitlabUrl}/browse/EPIC-100` });

    // Instance sans `hierarchyLevel` : on retombe sur le nom du type.
    app.state.jiraIssues['EPIC-1'].fields.parent = parent('EPIC-101', 'Épique');
    assert.equal((await app.api('GET', '/api/jira/issue/EPIC-1')).body.issue.epic.key, 'EPIC-101');

    for (const k of ['EPIC-1', 'EPIC-2', 'EPIC-3']) delete app.state.jiraIssues[k];
  });

  test('Jira : passer un ticket « en cours » met le compteur du menu à jour tout de suite', async () => {
    await app.configure({ jira_url: app.gitlabUrl, jira_email: 'a@b.c', jira_token: 'jt' });
    app.state.jiraIssues['COUNT-1'] = {
      key: 'COUNT-1',
      fields: { summary: 'Pas encore commencé', status: { name: 'À faire', statusCategory: { key: 'new' } } },
    };
    const avant = (await app.api('GET', '/api/jira/badge')).body.inProgress;

    // Transition « En cours » (id 21 du faux Jira) : le compteur doit suivre SANS attendre le
    // timer de surveillance ni le sondage du navigateur — c'est tout l'objet de ce test.
    const tr = await app.api('POST', '/api/jira/issue/COUNT-1/transition', { transitionId: '21' });
    assert.equal(tr.status, 200);
    assert.equal((await app.api('GET', '/api/jira/badge')).body.inProgress, avant + 1,
      'le compteur est recalculé pendant la transition, pas au prochain tour de timer');

    // Et il redescend quand le ticket sort de « en cours ».
    await app.api('POST', '/api/jira/issue/COUNT-1/transition', { transitionId: '31' });
    assert.equal((await app.api('GET', '/api/jira/badge')).body.inProgress, avant);
    delete app.state.jiraIssues['COUNT-1'];
  });

  test('Jira : l’échec est mémorisé sur la MR pour être affiché', async () => {
    const autre = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 8);
    const sansCle = await app.api('POST', `/api/mrs/${autre.id}/jira-refresh`);
    assert.equal(sansCle.status, 400, 'pas de clé de ticket déductible → erreur explicite');

    delete app.state.jiraIssues['PROJ-21977'];
    const echec = await app.api('POST', `/api/mrs/${mrId}/jira-refresh`);
    assert.equal(echec.status, 400);
    const detail = await app.api('GET', `/api/mrs/${mrId}`);
    assert.match(detail.body.ticket.jira_error, /404/, 'la cause est stockée, pas seulement affichée une fois');
    /* UNE CLÉ EN ÉCHEC NE DOIT PLUS PROPOSER « passer le ticket à l'état suivant » À LA MERGE :
       la modale de merge se fiait à `ticket_key`, calculé sans regarder si le fetch avait déjà
       échoué — un titre/branche évoquant un ticket inexistant proposait quand même de le faire
       avancer. Le champ affiché dans « Contexte Jira » (`ticket.jira_key`), lui, garde la clé
       tentée : c'est elle qu'on montre à côté du message d'erreur. */
    assert.equal(detail.body.ticket_key, null, 'la modale de merge ne doit plus proposer un ticket dont le fetch a échoué');
    assert.equal(detail.body.ticket.jira_key, 'PROJ-21977', 'la section contexte garde la clé tentée, pour dire laquelle a échoué');
    const liste = (await app.api('GET', '/api/mrs')).body.find((m) => m.id === mrId);
    assert.equal(liste.ticket_key, null, 'même règle depuis la liste, d’où part aussi le bouton de merge');
  });

  /* ---------- Projets liés ---------- */

  test('Liens par défaut d’un dépôt et liens d’une MR', async () => {
    const lib = await app.api('POST', '/api/repos', { url: 'https://gitlab.test/grp/lib.git' });
    const libId = lib.body.id;

    const repoLinks = await app.api('POST', `/api/repos/${repoId}/links`, {
      links: [{ repo_id: libId, branch: 'main' }, { repo_id: repoId }, { repo_id: 99999 }],
    });
    assert.equal(repoLinks.body.count, 1, 'auto-lien et dépôt inconnu sont ignorés');

    const mrLinks = await app.api('POST', `/api/mrs/${mrId}/links`, { links: [{ repo_id: libId, branch: '' }] });
    assert.equal(mrLinks.body.count, 1);

    const detail = await app.api('GET', `/api/mrs/${mrId}`);
    assert.equal(detail.body.links[0].project, 'grp/lib');
    assert.equal(detail.body.repo_links[0].project, 'grp/lib');

    assert.equal((await app.api('POST', '/api/mrs/99999/links', { links: [] })).status, 400);
    assert.equal((await app.api('POST', '/api/repos/99999/links', { links: [] })).status, 400);

    await app.api('POST', `/api/mrs/${mrId}/links`, { links: [] });
    await app.api('DELETE', `/api/repos/${libId}`);
  });

  /* ---------- Commentaires GitLab ---------- */

  test('Commentaires : note simple, discussion inline et réponse', async () => {
    const vide = await app.api('POST', `/api/mrs/${mrId}/comment`, { body: '   ' });
    assert.equal(vide.status, 400);

    const note = await app.api('POST', `/api/mrs/${mrId}/comment`, { body: 'Merci !' });
    assert.equal(note.body.ok, true);
    const detail = await app.api('GET', `/api/mrs/${mrId}`);
    assert.equal(detail.body.comments.length, 1, 'le commentaire envoyé est journalisé localement');

    const inline = await app.api('POST', `/api/mrs/${mrId}/discussion`, {
      body: 'Ligne à revoir', new_path: 'src/calc.js', new_line: 12,
    });
    assert.equal(inline.body.ok, true);
    const position = app.state.discussions['grp/app!7'][0].notes[0].position;
    assert.equal(position.new_line, 12);
    assert.equal(position.head_sha, 'h1', 'la position reprend les diff_refs de la MR');

    const sansFichier = await app.api('POST', `/api/mrs/${mrId}/discussion`, { body: 'x' });
    assert.equal(sansFichier.status, 400);

    const discussions = await app.api('GET', `/api/mrs/${mrId}/discussions`);
    assert.equal(discussions.body.discussions.length, 1);
    const discId = discussions.body.discussions[0].id;

    const reponse = await app.api('POST', `/api/mrs/${mrId}/discussions/${discId}/reply`, { body: 'Corrigé' });
    assert.equal(reponse.body.ok, true);
    assert.equal((await app.api('POST', `/api/mrs/${mrId}/discussions/${discId}/reply`, { body: '' })).status, 400);
  });

  /* Modifier un commentaire déjà posté. Le point à protéger n'est pas l'appel — c'est
     `editable` : il décide de l'affichage du bouton, et il ne doit s'allumer que sur MES
     commentaires. Le mock répond « testeur » à GET /user, comme auteur des notes. */
  test('Commentaires : modifier une note, générale comme inline', async () => {
    const { body: avant } = await app.api('GET', `/api/mrs/${mrId}/discussions`);
    const inline = avant.discussions.find((d) => d.notes[0].position);
    const note = inline.notes[0];
    assert.ok(note.id != null, 'l’id de note est exposé — sans lui rien n’est modifiable');
    assert.equal(note.editable, true, 'une note écrite par le compte du jeton est modifiable');

    const maj = await app.api('PUT', `/api/mrs/${mrId}/notes/${note.id}`, { body: 'Ligne revue, finalement OK', inline: true });
    assert.equal(maj.status, 200);
    assert.equal(maj.body.body, 'Ligne revue, finalement OK');

    const { body: apres } = await app.api('GET', `/api/mrs/${mrId}/discussions`);
    const memeNote = apres.discussions.flatMap((d) => d.notes).find((n) => n.id === note.id);
    assert.equal(memeNote.body, 'Ligne revue, finalement OK', 'la modification est bien allée jusqu’à la forge');
    assert.equal(apres.discussions.flatMap((d) => d.notes).length,
      avant.discussions.flatMap((d) => d.notes).length, 'modifier n’ajoute pas une note');

    assert.equal((await app.api('PUT', `/api/mrs/${mrId}/notes/${note.id}`, { body: '   ' })).status, 400,
      'un commentaire vidé n’écrase pas l’original');
    assert.equal((await app.api('PUT', `/api/mrs/${mrId}/notes/999999`, { body: 'x' })).status, 400);
  });

  /* ---------- Cycle de vie d’une MR ---------- */

  test('Statuts : done, reopen, effacement d’erreur', async () => {
    assert.equal((await app.api('POST', `/api/mrs/${mrId}/done`)).body.ok, true);
    let mr = (await app.api('GET', '/api/mrs')).body.find((m) => m.id === mrId);
    assert.equal(mr.status, 'done');

    // Une MR classée « done » ne se re-review pas par accident.
    assert.equal((await app.api('POST', `/api/mrs/${mrId}/rereview`)).status, 400);

    await app.api('POST', `/api/mrs/${mrId}/reopen`);
    mr = (await app.api('GET', '/api/mrs')).body.find((m) => m.id === mrId);
    assert.equal(mr.status, 'to_review', 'sans rapport, une MR rouverte repart en « à reviewer »');

    assert.equal((await app.api('POST', `/api/mrs/${mrId}/clear-error`)).body.ok, true);
    assert.equal((await app.api('POST', '/api/mrs/99999/done')).status, 400);
  });

  /* L'ÉVÉNEMENT `mr.merged` (déclencheur « MR mergée » des pipelines) : un abonné au bus relève ce qui part. */
  const mergesEmis = [];
  test('POST /api/mrs/:id/merge marque la MR mergée et alimente le journal', async () => {
    require('../src/core/events').on('mr.merged', (p) => { mergesEmis.push(p); }, { proprietaire: 'test' });
    app.state.mergeRefuses = true;
    const refus = await app.api('POST', `/api/mrs/${mrId}/merge`);
    assert.equal(refus.body.merged, false, 'GitLab peut répondre 200 sans merger : on ne ment pas');

    app.state.mergeRefuses = false;
    const ok = await app.api('POST', `/api/mrs/${mrId}/merge`);
    assert.equal(ok.body.merged, true);
    const footer = await app.api('GET', '/api/footer');
    assert.ok(footer.body.feed.some((f) => f.type === 'mr_merged' && f.mr_iid === 7));
    /* TOP 14 — et l'ÉVÉNEMENT, pas seulement la ligne de journal. `closed_seen` vient d'être
       posé : la découverte ne signalera donc jamais ce merge-là, et sans cette émission le seul
       merge muet de l'outil serait celui qu'on a fait soi-même. */
    const evts = (await app.api('GET', '/api/notifications?after=0')).body.events;
    assert.ok(evts.some((n) => n.type === 'mr_merged' && n.iid === 7 && n.mine),
      `aucun événement mr_merged : ${evts.map((n) => n.type).join(', ')}`);
    // …et l'événement du bus, que la découverte ne verra jamais pour un merge fait d'ici.
    await attendreServeur(async () => mergesEmis.some((p) => p.iid === 7), 'mr.merged émis pour !7');
    assert.equal(mergesEmis.find((p) => p.iid === 7).project, 'grp/app');
  });

  test('Une MR disparue de GitLab est signalée mergée puis oubliée', async () => {
    /* La forge garde la MR, fermée : c'est elle qui sait QUAND elle a été mergée, et c'est cette
       date-là — la même pour toute l'équipe — que le délai de cycle doit mesurer. */
    /* ON NE LA SUPPRIME PAS DE LA FORGE : une MR mergée n'est pas une MR effacée — elle quitte
       la liste des OUVERTES et reste consultable. C'est ce qui permet d'aller lui demander sa
       date de merge. */
    const partie = app.state.mrs['grp/app'].find((m) => m.iid === 8);
    partie.state = 'merged';
    partie.merged_at = '2026-03-02T10:00:00Z';
    const r = await app.api('POST', '/api/discover');
    assert.equal(r.body.found, 0, 'plus aucune MR ouverte côté GitLab');
    const feed = (await app.api('GET', '/api/footer')).body.feed;
    assert.ok(feed.some((f) => f.type === 'mr_merged' && f.mr_iid === 8));
    // 2e passage : plus aucun nouvel événement pour cette MR.
    const avant = feed.filter((f) => f.mr_iid === 8).length;
    await app.api('POST', '/api/discover');
    const apres = (await app.api('GET', '/api/footer')).body.feed.filter((f) => f.mr_iid === 8).length;
    assert.equal(apres, avant, 'une MR déjà signalée close ne re-déclenche pas d’événement');
    /* L'INSTANT DU MERGE VIENT DE LA FORGE. Le journal d'activité ne disait que « quand CE poste
       s'en est aperçu » : inutilisable à plusieurs, et absent sur un poste qui vient de
       rejoindre — d'où un délai de cycle vide de tout son passé. */
    const mr8 = app.db.prepare("SELECT merged_at FROM mr WHERE iid = 8").get();
    assert.equal(mr8.merged_at, '2026-03-02T10:00:00Z');
    // Un merge de mars, vu des mois plus tard : la date est posée, mais aucun `mr.merged` ne part.
    assert.ok(!mergesEmis.some((p) => p.iid === 8), 'un vieux merge ne déclenche rien');
  });

  test('Une MR mergée à l’instant, vue au rafraîchissement, émet `mr.merged` une seule fois', async () => {
    app.state.mrs['grp/app'].push({
      iid: 10, title: 'Mergée sur la forge', state: 'opened', source_branch: 'feat/frais', target_branch: 'main',
      web_url: 'https://gitlab.test/grp/app/-/merge_requests/10', sha: 'sha10', created_at: new Date().toISOString(), author: { name: 'Dan' },
    });
    assert.equal((await app.api('POST', '/api/discover')).body.found, 1, 'vue ouverte une fois');
    const partie = app.state.mrs['grp/app'].find((m) => m.iid === 10);
    partie.state = 'merged';
    partie.merged_at = new Date().toISOString();
    await app.api('POST', '/api/discover');
    await attendreServeur(async () => mergesEmis.some((p) => p.iid === 10), 'mr.merged émis pour !10');
    await app.api('POST', '/api/discover');
    assert.equal(mergesEmis.filter((p) => p.iid === 10).length, 1, 'une seule fois');
    assert.equal(mergesEmis.find((p) => p.iid === 10).target_branch, 'main');
  });

  test('Une MR fermée SANS merge est signalée fermée, pas mergée — et sa branche n’est pas à supprimer', async () => {
    app.state.mrs['grp/app'].push({
      iid: 9, title: 'Essai abandonné', state: 'opened', source_branch: 'spike/essai', target_branch: 'main',
      web_url: 'https://gitlab.test/grp/app/-/merge_requests/9', sha: 'sha9', created_at: new Date().toISOString(), author: { name: 'Carol' },
    });
    assert.equal((await app.api('POST', '/api/discover')).body.found, 1, 'vue ouverte une fois');
    const partie = app.state.mrs['grp/app'].find((m) => m.iid === 9);
    partie.state = 'closed';
    partie.closed_at = '2026-03-03T10:00:00Z';
    await app.api('POST', '/api/discover');
    const mr9 = app.db.prepare('SELECT closed_seen, merged_at, closed_at FROM mr WHERE iid = 9').get();
    assert.equal(mr9.closed_seen, 1);
    assert.equal(mr9.merged_at, null, 'pas de date de merge : elle n’a pas été mergée');
    assert.equal(mr9.closed_at, '2026-03-03T10:00:00Z', 'la date de fermeture vient de la forge');
    const feed = (await app.api('GET', '/api/footer')).body.feed;
    assert.ok(feed.some((f) => f.type === 'mr_closed' && f.mr_iid === 9), 'le journal la dit fermée');
    assert.ok(!feed.some((f) => f.type === 'mr_merged' && f.mr_iid === 9), 'et jamais mergée');
    const lot = (await app.api('GET', '/api/git/merged-branches')).body;
    assert.ok(!lot.repos.some((r) => r.refs.some((b) => b.name === 'spike/essai')), 'sa branche porte un travail non mergé : pas dans le lot');
    assert.ok(lot.repos.some((r) => r.refs.some((b) => b.name === 'chore/menage')), 'celle de la MR mergée (!8) y est');
  });

  test('une MR fermée retrouve son titre, ses branches et son auteur — le rattrapage', async () => {
    /* LE CAS DU POSTE QUI REJOINT. Il reçoit du dépôt des reviews sur des merge requests fermées
       depuis longtemps ; la découverte, elle, ne liste que les OUVERTES. Sans rattrapage, l'en-
       tête de son rapport n'a qu'un numéro : ni titre, ni branches, ni auteur, ni lien. */
    const repoId = app.db.prepare("SELECT id FROM repo WHERE project = 'grp/app'").get().id;
    app.db.prepare(`INSERT INTO mr (repo_id, iid, status, closed_seen, updated_at)
      VALUES (?, 4242, 'done', 1, ?)`).run(repoId, new Date().toISOString());
    app.state.mrs['grp/app'].push({
      iid: 4242, state: 'merged', title: 'Le paiement en trois fois',
      source_branch: 'feat/pay', target_branch: 'main',
      web_url: 'https://gitlab.test/grp/app/-/merge_requests/4242',
      merged_at: '2026-04-05T08:30:00Z', created_at: '2026-04-01T08:00:00Z',
      author: { name: 'Camille' },
    });

    await app.api('POST', '/api/discover');
    const mr = app.db.prepare('SELECT * FROM mr WHERE iid = 4242').get();
    assert.equal(mr.title, 'Le paiement en trois fois', 'un rapport de review ne peut pas s’ouvrir sur un numéro seul');
    assert.equal(mr.source_branch, 'feat/pay');
    assert.equal(mr.target_branch, 'main');
    assert.equal(mr.author, 'Camille');
    assert.equal(mr.web_url, 'https://gitlab.test/grp/app/-/merge_requests/4242');
    assert.equal(mr.merged_at, '2026-04-05T08:30:00Z');
    assert.equal(mr.gitlab_created_at, '2026-04-01T08:00:00Z');
  });

  /* ---------- Tableaux de bord ---------- */

  test('GET /api/stats agrège le funnel, les projets et les coûts', async () => {
    const { status, body } = await app.api('GET', '/api/stats');
    assert.equal(status, 200);
    assert.equal(typeof body.funnel.to_review, 'number');
    assert.equal(body.notes.total, 0, 'aucune review pour l’instant');
    assert.ok(Array.isArray(body.projects));
    assert.equal(body.weekly.length, 8);
    assert.equal(body.scoreTrend.length, 8);
    assert.equal(body.tokens.isFloor, true);
    assert.equal(body.commentsPosted, 1);
    assert.equal(body.tasks.total, 0);
  });

  /* L'écran lit un sous-onglet à la fois : `section` ne calcule et ne renvoie que ce quart,
     l'entonnoir et `lowScores` toujours en plus. Une section inconnue rend tout, comme avant. */
  test('GET /api/stats?section= ne renvoie que la section demandée, le funnel toujours', async () => {
    const cout = (await app.api('GET', '/api/stats?section=cout')).body;
    assert.equal(cout.section, 'cout');
    assert.equal(typeof cout.funnel.to_review, 'number');
    assert.equal(typeof cout.lowScores, 'number');
    assert.equal(cout.tokens.isFloor, true);
    assert.ok(Array.isArray(cout.topTasks) && Array.isArray(cout.ratio) && Array.isArray(cout.agentCosts));
    assert.deepEqual(Object.keys(cout).filter((k) => ['projects', 'weekly', 'notes', 'cycle', 'tasks', 'recurrents'].includes(k)), []);
    const flux = (await app.api('GET', '/api/stats?section=flux')).body;
    assert.equal(flux.weekly.length, 8);
    assert.equal(flux.tasks.total, 0);
    assert.equal(flux.commentsPosted, 1);
    assert.equal('tokens' in flux, false);
    const qualite = (await app.api('GET', '/api/stats?section=qualite')).body;
    assert.equal(qualite.scoreTrend.length, 8);
    assert.equal(qualite.notes.total, 0);
    assert.equal('topTasks' in qualite, false);
    const apercu = (await app.api('GET', '/api/stats?section=apercu')).body;
    assert.deepEqual(Object.keys(apercu).sort(), ['fixLinks', 'funnel', 'lowScores', 'notes', 'section', 'tokens']);
    const inconnue = (await app.api('GET', '/api/stats?section=autre')).body;
    assert.equal('section' in inconnue, false);
    assert.equal(inconnue.weekly.length, 8);
  });

  /* Le badge orange du menu Reviews : les rapports FAIBLES qui attendent encore une décision.
     Ce que Mergerie badge, c'est du travail en attente — pas un total. Une merge request
     classée traitée ne demande plus rien, même mal notée : la compter donnerait un chiffre qui
     ne redescend jamais, donc qu'on cesse de regarder. */
  test('les rapports notés sous 7/10 et encore à traiter sont comptés à part', async () => {
    /* Trois merge requests à nous, insérées en base : dépendre de celles que les autres tests
       laissent derrière eux rendrait ce test tributaire de leur ordre. */
    const avant = (await app.api('GET', '/api/stats')).body.lowScores;
    const repoId = app.db.prepare('SELECT id FROM repo LIMIT 1').get().id;
    const ids = [901, 902, 903].map((iid) => app.db.prepare(
      "INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, status) VALUES (?,?,?,?,?,'to_review')",
    ).run(repoId, iid, `note ${iid}`, `f/${iid}`, 'main').lastInsertRowid);
    const mrs = ids.map((id) => ({ id }));
    const poser = (mrId, note, statut) => {
      app.db.prepare("INSERT OR REPLACE INTO review (mr_id, md_path, note_value, created_at, updated_at) VALUES (?,?,?,?,?)")
        .run(mrId, `/tmp/r-${mrId}.md`, note, new Date().toISOString(), new Date().toISOString());
      app.db.prepare('UPDATE mr SET status = ? WHERE id = ?').run(statut, mrId);
    };
    /* Le nettoyage passe par `finally` : sans lui, un échec en cours de route laisse nos
       reviews en base et fait tomber les tests suivants — on diagnostique alors deux pannes
       là où il n'y en a qu'une. */
    try {
      poser(mrs[0].id, 0.55, 'reviewed');   // 5,5/10 → compte
      poser(mrs[1].id, 0.82, 'reviewed');   // 8,2/10 → ne compte pas
      poser(mrs[2].id, 0.31, 'done');       // 3,1/10 mais déjà traitée → ne compte pas

      const compte = async () => (await app.api('GET', '/api/stats')).body.lowScores - avant;
      assert.equal(await compte(), 1);

      // Le seuil est bien 7/10, borne exclue : 7,0 n'est pas « faible ».
      app.db.prepare('UPDATE review SET note_value = 0.7 WHERE mr_id = ?').run(mrs[0].id);
      assert.equal(await compte(), 0, '7/10 pile n’est pas sous 7');

      // Un rapport sans note extraite ne compte pas non plus : on ne devine pas.
      app.db.prepare('UPDATE review SET note_value = NULL WHERE mr_id = ?').run(mrs[0].id);
      assert.equal(await compte(), 0);

      // Traiter la merge request fait redescendre le compteur : c'est ce qui le rend crédible.
      app.db.prepare('UPDATE review SET note_value = 0.4 WHERE mr_id = ?').run(mrs[0].id);
      assert.equal(await compte(), 1);
      await app.api('POST', `/api/mrs/${mrs[0].id}/done`, {});
      assert.equal(await compte(), 0);
    } finally {
      /* Reviews COMPRISES : compter sur la suppression en cascade rendrait ce nettoyage
         dépendant d'un pragma. */
      for (const m of mrs) {
        app.db.prepare('DELETE FROM review WHERE mr_id = ?').run(m.id);
        app.db.prepare('DELETE FROM mr WHERE id = ?').run(m.id);
      }
    }
  });

  test('GET /api/dashboard/commits renvoie le dernier commit par dépôt actif', async () => {
    const repos = (await app.api('GET', '/api/repos')).body.filter((r) => r.enabled);
    assert.ok(repos.length, 'au moins un dépôt actif');
    // Un dernier commit par projet (le plus récent d'abord côté mock).
    repos.forEach((r, i) => {
      app.state.commits[r.project] = [{
        id: `deadbeef${i}cafebabe`, short_id: `deadbee${i}`, title: `Commit démo ${i}`,
        author_name: `Dev ${i}`, committed_date: new Date(Date.now() - i * 3600000).toISOString(),
        web_url: `https://gitlab.test/${r.project}/-/commit/deadbeef${i}cafebabe`,
      }];
    });
    const { status, body } = await app.api('GET', '/api/dashboard/commits');
    assert.equal(status, 200);
    assert.equal(body.configured, true);
    assert.equal(body.commits.length, repos.length, 'un commit par dépôt actif');
    const c = body.commits[0];
    assert.ok(c.project && c.sha && c.author && c.date, 'champs mappés');
    assert.match(c.url, /\/-\/commit\//, 'lien GitLab vers le commit');

    /* Le classement porte sur l'activité RÉCENTE : il doit voir TOUTES les branches. Sans
       `all=true`, GitLab ne rend que la branche par défaut, et un dépôt où le travail vit sur
       des branches de feature paraît endormi depuis des mois. */
    const appels = app.state.calls.filter((x) => x.path.includes('/repository/commits'));
    assert.ok(appels.length, 'la route interroge bien les commits');
    assert.ok(appels.every((x) => x.path.includes('all=true')),
      `toutes branches confondues attendu, vu : ${appels.map((x) => x.path).join(' | ')}`);

    /* Un dépôt dont la récupération des MR est coupée n'est plus suivi : il ne peut donc pas
       trôner en tête de l'activité récente, et on ne dépense plus d'appel forge pour lui —
       c'est précisément ce qu'on cherchait en la décochant. */
    const cible = repos[0];
    await app.api('PUT', `/api/repos/${cible.id}`, { url: cible.url, enabled: 1, fetch_mrs: 0 });
    const avantSansMr = app.state.calls.length;
    const sansMr = (await app.api('GET', '/api/dashboard/commits')).body.commits;
    assert.ok(!sansMr.some((c) => c.project === cible.project), `${cible.project} ne devrait plus compter`);
    assert.equal(sansMr.length, repos.length - 1, 'les autres dépôts sont toujours là');
    assert.ok(!app.state.calls.slice(avantSansMr).some((x) => x.path.includes(encodeURIComponent(cible.project))),
      'aucun appel à la forge pour un dépôt qu’on ne suit plus');

    await app.api('PUT', `/api/repos/${cible.id}`, { url: cible.url, enabled: 1, fetch_mrs: 1 });
    assert.equal((await app.api('GET', '/api/dashboard/commits')).body.commits.length, repos.length,
      'et il revient dès qu’on le suit de nouveau');

    // Un dépôt sans commit est simplement omis (best-effort).
    app.state.commits = {};
    assert.equal((await app.api('GET', '/api/dashboard/commits')).body.commits.length, 0);
  });

  test('GET /api/footer renvoie la télémétrie et l’activité d’équipe', async () => {
    const { body } = await app.api('GET', '/api/footer');
    assert.equal(typeof body.now, 'string');
    assert.equal(body.reviews.total, 0);
    assert.equal(body.streak, 0);
    assert.ok(Array.isArray(body.toReviewList));
    assert.ok(Array.isArray(body.authors));
    assert.ok(Array.isArray(body.noteBuckets));
    assert.equal(body.noteBuckets.length, 5);
  });

  /* ---------- Jobs ---------- */

  test('Jobs : la file est vide et l’arrêt sans job renvoie un conflit', async () => {
    const courant = await app.api('GET', '/api/jobs/current');
    assert.equal(courant.body.running, false);
    const stop = await app.api('POST', '/api/jobs/stop');
    assert.equal(stop.status, 409, 'arrêter alors que rien ne tourne = 409, pas une erreur silencieuse');
    const log = await app.api('GET', '/api/jobs/current/log');
    assert.ok(Array.isArray(log.body.lines));
  });

  /* Voir la file, et en sortir un job pour le lancer à côté. Ce qui est vérifiable de façon
     déterministe en dry-run (où les jobs s'achèvent aussitôt), c'est le CONTRAT : la forme
     de la réponse, et les refus. Le parallélisme lui-même repose sur `keysClash`, testé à
     part sur la règle nue. */
  /* L'ANNEXE D'UNE LIGNE DE JOURNAL : la ligne reste courte et porte un drapeau ; le contenu
     entier (texte, diff d'un Edit) se lit par une route à part, jamais par le polling. */
  test('Jobs : une ligne de journal peut porter une annexe, lue à la demande', async () => {
    const { logLine } = require('../src/jobs/file');
    const job = { id: app.db.prepare("INSERT INTO job (kind, status, total, done_count, message, started_at, finished_at) VALUES ('docker', 'done', 0, 0, '', ?, ?)")
      .run(new Date().toISOString(), new Date().toISOString()).lastInsertRowid };
    const sans = logLine(job.id, null, 'ligne ordinaire');
    const avec = logLine(job.id, null, '» Edit src/a.js (+2 −1)', { kind: 'edit', file: 'src/a.js', edits: [{ old: 'a', new: 'b\nc' }] });
    const log = (await app.api('GET', `/api/jobs/${job.id}/log?after=${sans - 1}`)).body;
    const lignes = Object.fromEntries(log.lines.map((l) => [l.id, l]));
    assert.equal(lignes[sans].has_annexe, 0);
    assert.equal(lignes[avec].has_annexe, 1);
    assert.ok(!('annexe' in lignes[avec]), 'le polling ne transporte jamais le contenu');
    assert.equal((await app.api('GET', `/api/jobs/${job.id}/log/${sans}/annexe`)).status, 404);
    const a = await app.api('GET', `/api/jobs/${job.id}/log/${avec}/annexe`);
    assert.equal(a.status, 200);
    assert.deepEqual(a.body.annexe, { kind: 'edit', file: 'src/a.js', edits: [{ old: 'a', new: 'b\nc' }] });
    // Une annexe démesurée est tronquée, pas refusée.
    const gros = logLine(job.id, null, 'texte …', { kind: 'text', text: 'x'.repeat(300000) });
    const g = (await app.api('GET', `/api/jobs/${job.id}/log/${gros}/annexe`)).body.annexe;
    assert.equal(g.tronque, true);
    assert.ok(g.text.length <= 100000);
  });

  test('Jobs : la file s’inspecte, et « lancer en parallèle » refuse ce qui n’attend plus', async () => {
    const q = await app.api('GET', '/api/jobs/queue');
    assert.equal(q.status, 200);
    assert.ok(Array.isArray(q.body.running) && Array.isArray(q.body.queued));
    assert.equal(q.body.parallelBusy, false);
    assert.equal(q.body.maxRunning, 3, 'le plafond de jobs simultanés est exposé, pas deviné par le front');

    // Un job inexistant, ou terminé, n'est plus dans la file : on le dit au lieu de l'ignorer.
    assert.equal((await app.api('POST', '/api/jobs/999999/start-now')).status, 409);
    assert.equal((await app.api('POST', '/api/jobs/999999/stop')).status, 409);
    assert.equal((await app.api('GET', '/api/jobs/999999/log')).status, 400);

    /* Arrêter UN job ne doit pas être confondu avec le Stop global. Ici on vérifie ce qui
       est vérifiable sans jobs longs : les deux routes existent et sont distinctes, et
       l'arrêt ciblé refuse proprement un id inconnu au lieu de tout arrêter par défaut. */
    assert.equal((await app.api('POST', '/api/jobs/stop', { job_id: 999999 })).status, 409,
      'un job_id inconnu ne doit PAS retomber sur « tout arrêter »');
  });

  test('POST /api/reports/reset remet les MR à reviewer', async () => {
    const { body } = await app.api('POST', '/api/reports/reset');
    assert.equal(body.ok, true);
    const mrs = await app.api('GET', '/api/mrs');
    assert.ok(mrs.body.every((m) => m.status === 'to_review'));
  });

  test('Les fichiers statiques du front sont servis', async () => {
    const res = await fetch(`${app.base}/js/demarrage.js`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
  });

  /* LA PAGE EST ASSEMBLÉE PAR MORCEAUX : `index.html` est une coquille et des marqueurs
     `<!--@include html/…-->`, résolus par `src/core/page.js` pour `/` et `/index.html`. Servir
     le gabarit brut (ce que ferait `express.static` sans `index: false`) donnerait une page sans
     onglet ni modale, et aucun test d'écran ne nommerait la cause. */
  test('/ et /index.html rendent la page assemblée, pas le gabarit brut, en no-cache', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const brut = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.match(brut, /<!--@include html\/ecrans\/reviews\.html-->/, 'la coquille inclut l’onglet Reviews par un marqueur');
    assert.doesNotMatch(brut, /id="tab-review"/, 'le gabarit brut ne porte pas l’onglet lui-même');
    const pages = [];
    for (const chemin of ['/', '/index.html']) {
      const res = await fetch(`${app.base}${chemin}`);
      assert.equal(res.status, 200, chemin);
      assert.equal(res.headers.get('cache-control'), 'no-cache', chemin);
      assert.match(res.headers.get('content-type') || '', /text\/html/, chemin);
      pages.push(await res.text());
    }
    assert.equal(pages[0], pages[1], '/ et /index.html servent la même page');
    for (const id of ['tab-review', 'tab-admin', 'taskModal', 'confirmModal', 'footer']) {
      assert.ok(pages[0].includes(`id="${id}"`), `#${id} est dans la page servie`);
    }
  });
});
