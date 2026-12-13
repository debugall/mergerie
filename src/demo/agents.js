'use strict';
/* Le mode démo des agents : ce qu'un agent RÉPOND quand aucun binaire d'IA n'est là.
 *
 * Les autres modules de démo (`demo-jira`, `demo-docker`) fabriquent des données ; celui-ci
 * fabrique des SORTIES D'AGENT — c'est ce qui permet de montrer, sans clé d'API, que le
 * cartographe crée un agent, que l'enquêteur nomme un dépôt, et qu'un agent de domaine
 * signale un écart. Les blocs de protocole y sont donc VRAIS : ils sont parsés par le même
 * code qu'en production, et c'est précisément ce que les tests de bout en bout exercent.
 *
 * Séquence fixe, aucun aléa : une démo qui change à chaque lancement ne se raconte pas.
 */

const db = require('../db');

const isDemo = () => process.env.MERGERIE_DEMO === '1';

/* Les skills et sous-agents du décor. Le scan du disque ne trouverait rien dans une démo :
   les dépôts fictifs ne sont pas clonés. */
function scan() {
  const projets = db.prepare('SELECT id, project FROM repo ORDER BY id LIMIT 2').all();
  const p0 = projets[0] || { id: 1, project: 'groupe/api-core' };
  const p1 = projets[1] || { id: 2, project: 'groupe/webapp-front' };
  const items = [
    { name: 'revue-de-code', description: 'Relit un diff avec les conventions du dépôt.', source: 'repo', repo_id: p0.id, project: p0.project, path: `${p0.project}/.claude/skills/revue-de-code/SKILL.md`, kind: 'skill', userInvocable: true, modelInvocable: true, tools: ['Read', 'Grep'] },
    { name: 'migration-sql', description: 'Écrit une migration et son rollback, avec le style du dépôt.', source: 'repo', repo_id: p0.id, project: p0.project, path: `${p0.project}/.claude/skills/migration-sql/SKILL.md`, kind: 'skill', userInvocable: true, modelInvocable: true, tools: ['Read', 'Write'] },
    { name: 'a11y', description: 'Vérifie l’accessibilité d’un composant.', source: 'repo', repo_id: p1.id, project: p1.project, path: `${p1.project}/.claude/skills/a11y/SKILL.md`, kind: 'skill', userInvocable: true, modelInvocable: true, tools: ['Read'] },
    { name: 'interne-tri', description: 'Réservé au modèle : trie des constats.', source: 'repo', repo_id: p1.id, project: p1.project, path: `${p1.project}/.claude/skills/interne-tri/SKILL.md`, kind: 'skill', userInvocable: false, modelInvocable: true, tools: [] },
    { name: 'commit-propre', description: 'Écrit un message de commit selon la convention de l’équipe.', source: 'user', repo_id: null, project: null, path: '~/.claude/skills/commit-propre/SKILL.md', kind: 'skill', userInvocable: true, modelInvocable: true, tools: [] },
    { name: 'notes-de-version', description: 'Rédige les notes de version depuis les commits.', source: 'user', repo_id: null, project: null, path: '~/.claude/skills/notes-de-version/SKILL.md', kind: 'skill', userInvocable: true, modelInvocable: true, tools: ['Read'] },
    { name: 'relecteur', description: 'Sous-agent de fichier : relit un fichier et rend trois remarques.', source: 'repo', repo_id: p0.id, project: p0.project, path: `${p0.project}/.claude/agents/relecteur.md`, kind: 'agent', userInvocable: true, modelInvocable: true, tools: ['Read', 'Grep'] },
  ];
  return { items, uncloned: [] };
}

// L'âge d'une connaissance, en valeurs fixes : la démo n'a pas de clone à interroger.
function age(agent) {
  const repos = db.prepare(`SELECT repo.project FROM agent_repo ar JOIN repo ON repo.id = ar.repo_id
    WHERE ar.agent_id = ? ORDER BY repo.project`).all(agent.id);
  const sujets = ['Corriger le routage des notifications par courriel',
    'Extraire le gabarit de message dans son propre module',
    'Ajouter le canal webhook et ses tests',
    'Renommer NotificationKind en Channel',
    'Plafonner les relances à trois par heure',
    'Documenter la configuration SMTP',
    'Supprimer le contournement du client historique'];
  const auteurs = ['Camille Roy', 'Sam Ferrand', 'Dominique Aït', 'Alex Bugnot'];
  return repos.map((r, i) => {
    const n = [7, 0, 3][i % 3];
    /* La liste est celle que le VRAI écran ouvre au clic : sans elle, la démo montrerait le
       badge et une fenêtre vide — l'écran, mais pas le mécanisme. */
    const list = Array.from({ length: n }, (_, k) => ({
      sha: `${(i + 1)}${k}`.padEnd(2, '0') + 'c0ffee'.repeat(5) + 'ab',
      at: new Date(Date.now() - (i + 2 + k) * 86400000).toISOString(),
      author: auteurs[(i + k) % auteurs.length],
      subject: sujets[(i * 3 + k) % sujets.length],
    }));
    return { project: r.project, commits: n, last_at: n ? list[0].at : null, list };
  });
}

const projets = () => db.prepare('SELECT project FROM repo ORDER BY id').all().map((r) => r.project);

/* Le rapport rendu en dry-run, par famille d'agent. Chacun porte son bloc de protocole, VRAI :
   c'est le même parseur qui le lira. Sans cela, la démo montrerait l'écran mais jamais le
   mécanisme — et les tests de bout en bout n'auraient rien à exercer. */
function rapport(agent, mode, question, promptComplet) {
  const p = projets();
  const p0 = p[0] || 'groupe/api-core';
  const p1 = p[1] || p0;
  /* QUEL RÔLE JOUER : ce que la DEMANDE réclame, pas ce que le profil s'appelle. Une mise à
     jour de connaissance est portée par l'agent de domaine (c'est sa carte qu'on refait) mais
     exécutée par le cartographe : c'est le prompt qui dit lequel des deux répond, et le décor
     doit suivre la même règle que la production, sinon il valide un chemin que personne
     n'emprunte. Le profil ne sert que de repli, quand la demande ne demande rien. */
  const demande = String(promptComplet || '');
  const veut = (bloc) => demande.includes(`<<<${bloc}`);
  const role = veut('AGENT') ? 'cartographer'
    : (veut('REPO') ? 'investigator'
      : (veut('STALE') ? 'domain' : (agent.builtin_key || (agent.knowledge_prompt ? 'domain' : 'librarian'))));
  /* LE NONCE EST LU DANS LA CONSIGNE REÇUE (plan_secure.md, lot D, point 1), jamais retiré : le
     décor joue l'agent CONFORME, celui qui recopie dans sa sortie le nonce que la consigne lui a
     donné — sinon aucun de ces blocs ne serait jamais reconnu par le vrai parseur, et la démo
     validerait un chemin que personne n'emprunte. */
  const nonceDuBloc = (bloc) => (demande.match(new RegExp(`<<<${bloc} (\\S+)`)) || [])[1] || 'demo';
  const nonceRepo = nonceDuBloc('REPO');
  const noncePage = nonceDuBloc('PAGE');
  const nonceAgent = nonceDuBloc('AGENT');
  const nonceStale = nonceDuBloc('STALE');
  const nonceWf = nonceDuBloc('WORKFLOWS');
  if (role === 'investigator') {
    return [
      '# Où est ce code',
      '',
      `## Dépôt et fichier`,
      `**${p0}** — \`src/cart/session.js:118\``,
      '',
      '## Ce que fait ce code',
      'Il relit le panier depuis le cookie de session, et le vide si le TTL est dépassé.',
      '',
      '## Hypothèse de cause',
      'Le TTL du cookie de panier est plus court que celui de la session : après trente minutes, le panier est purgé alors que la session, elle, tient encore.',
      '',
      '## Changements récents',
      '- `a1b2c3d` refactor: extrait la lecture du panier (il y a 6 jours)',
      '',
      '## Ce que je n’ai pas trouvé',
      'Aucun test ne couvre la reconnexion après expiration du cookie.',
      '',
      `<<<REPO ${nonceRepo}`,
      `${p0} | src/cart/session.js | 118`,
      `REPO ${nonceRepo}>>>`,
    ].join('\n');
  }
  /* Un identifiant Mermaid ne supporte ni `/` ni `-` : `grp/app` ouvrirait un nœud que le
     parseur refuse. Le nom lisible, lui, reste dans le libellé entre crochets. */
  const id = (x) => String(x).replace(/[^A-Za-z0-9]/g, '_');
  if (role === 'librarian') {
    /* LA PAGE GÉNÉRALE, PUIS UNE SOUS-PAGE PAR SERVICE. Le documentaliste décide lui-même de
       son découpage : le décor doit montrer ce choix, sinon la démo prouve l'écran des pages
       et jamais le mécanisme qui les crée. Les blocs sont VRAIS — c'est le même parseur qui
       les lit qu'en production. */
    const role_ = (x) => (x.includes('front') ? 'l’interface web' : (x.includes('batch') ? 'les traitements par lots' : 'l’API métier'));
    return [
      '# Carte des services',
      '',
      'Ce que fait chaque dépôt, en une ligne. Le détail de chacun est dans sa sous-page.',
      '',
      ...p.map((x) => `- **${x}** — ${role_(x)}.`),
      '',
      '## Qui appelle qui',
      /* UN DIAGRAMME, pas une liste. Le décor doit montrer ce que le documentaliste produit
         vraiment depuis qu'il dessine — une démo qui listerait des flèches en texte laisserait
         croire que le rendu Mermaid des notes n'existe pas. L'identifiant du nœud est nettoyé
         de ses `/` et `-`, comme le prompt le demande à l'agent. */
      '```mermaid',
      'flowchart LR',
      `  ${id(p1)}[${p1}] -->|REST| ${id(p0)}[${p0}]`,
      `  ${id(p0)} -->|événement| bus[(bus d’événements)]`,
      `  ${id(p0)} --> db[(base principale)]`,
      '```',
      '',
      ...p.flatMap((x) => [
        `<<<PAGE ${noncePage}`,
        `title: ${x}`,
        `## Rôle`,
        `${role_(x)[0].toUpperCase()}${role_(x).slice(1)}.`,
        '',
        '## Expose',
        'Une API HTTP et des événements sur le bus.',
        '',
        '## Consomme',
        'La base principale et le service d’authentification.',
        '',
        '## En local',
        '`npm ci && npm start`',
        '',
        '## Configuration',
        '`.env`, lu par `src/config.js`.',
        '',
        '## Schéma de base',
        'Lu dans `migrations/`.',
        '```mermaid',
        'erDiagram',
        '  CLIENT ||--o{ COMMANDE : passe',
        '  COMMANDE ||--|{ LIGNE : contient',
        '  CLIENT {',
        '    int id PK',
        '    string email',
        '  }',
        '  COMMANDE {',
        '    int id PK',
        '    int client_id FK',
        '    datetime creee_le',
        '  }',
        '```',
        `PAGE ${noncePage}>>>`,
        '',
      ]),
    ].join('\n');
  }
  if (role === 'cartographer') {
    /* Le NOM de l'agent créé : tiré du sujet, avec un repli fixe. Un décor doit se raconter —
       « Notifications » se lit, « Sujet à cartographier » se subit. */
    const sujet = String(question || '').split('\n').map((x) => x.trim()).find(Boolean) || 'Les notifications';
    const nom = sujet.replace(/^les\s+/i, '').replace(/\s*:.*$/, '').trim().slice(0, 40) || 'Notifications';
    return [
      `<<<AGENT ${nonceAgent}`,
      `name: ${nom.charAt(0).toUpperCase()}${nom.slice(1)}`,
      `repo: ${p0} | émet et route les notifications`,
      `repo: ${p1} | les affiche`,
      `path: ${p0} | src/notify.js`,
      `path: ${p0} | src/templates/notifications`,
      `path: ${p1} | src/components/Toast.jsx`,
      `path: ${p0} | src/notify-inexistant.js`,
      `AGENT ${nonceAgent}>>>`,
      '',
      `# ${sujet.slice(0, 120)}`,
      '## Périmètre',
      'Ce que le sujet couvre : l’émission, le routage et l’affichage des notifications. Ce qu’il ne couvre pas : les e-mails transactionnels.',
      '## Dépôts concernés',
      `- **${p0}** — émission et routage — chemins clés : \`src/notify.js\`, \`src/templates/notifications\``,
      `- **${p1}** — affichage — chemins clés : \`src/components/Toast.jsx\``,
      '## Points d’entrée',
      `- \`src/notify.js\` : la fonction \`push(kind, payload)\`.`,
      '## Mécanismes',
      '- Un bus interne, écouté par un worker qui appelle le canal choisi.',
      '## Types / variantes',
      '- `queue_done`, `review_done`, `job_failed`, `session_done`.',
      '## Configuration',
      '- Les canaux actifs vivent dans la table `config`.',
      '## Tests',
      '- `test/unit-notify.test.js` couvre le routage, pas l’affichage.',
      '## Pièges',
      '- Le worker avale les erreurs de canal : un canal cassé ne se voit nulle part.',
      '## Non trouvé',
      `- \`src/notify-inexistant.js\` : cité par un commentaire, absent du dépôt.`,
      '## Notes de l’équipe',
      '',
      ...(veut('WORKFLOWS') ? ['', `<<<WORKFLOWS ${nonceWf}`, JSON.stringify(workflowsDemo(p0, p1)), `WORKFLOWS ${nonceWf}>>>`] : []),
    ].join('\n');
  }
  // Un agent de DOMAINE : il répond, et signale au passage ce qu'il a vu de faux.
  return [
    `# ${String(question || '').split('\n')[0].slice(0, 80) || 'Réponse'}`,
    '',
    'Les notifications partent de `src/notify.js`, via un bus interne. Le worker choisit le canal selon la table `config`.',
    '',
    'Attention : le chemin des gabarits a changé depuis la dernière cartographie.',
    '',
    `<<<STALE ${nonceStale}`,
    `${p0} | src/templates/notifications | le dossier a été renommé en src/notifications/templates`,
    `STALE ${nonceStale}>>>`,
  ].join('\n');
}

/* LA CARTE DES WORKFLOWS du décor : deux parcours, une décision, une boucle, trois fins — et
   des preuves dont certaines tiennent (`src/app.js`, présent dans les dépôts de test) et une non
   (`src/notify.js`, absent) : l'écran doit montrer les deux. */
function workflowsDemo(p0, p1) {
  return {
    workflows: [
      {
        id: 'emettre-notification', nom: 'Émettre une notification',
        but: 'Prévenir l’utilisateur qu’un traitement s’est terminé, par le canal qu’il a choisi.',
        declencheur: 'La fin d’un traitement (file d’attente, review, session).', resultat: 'Une notification reçue, ou ignorée si le canal est coupé.',
        etapes: [
          { id: 'e1', titre: 'Un traitement se termine', type: 'action', composant: 'fin-traitement', explication: 'Le traitement appelle la fonction d’émission avec son type et sa charge utile.', regles: ['Quatre types : queue_done, review_done, job_failed, session_done.'], preuves: [{ projet: p0, fichier: 'src/app.js', ligne: 2, symbole: 'module.exports' }] },
          { id: 'e2', titre: 'Posée sur le bus', type: 'donnees', composant: 'bus', explication: 'L’événement part sur un bus interne ; un worker le reprend plus tard.', regles: [], preuves: [{ projet: p0, fichier: 'src/notify.js', ligne: 12, symbole: 'push' }] },
          { id: 'e3', titre: 'Canal actif ?', type: 'decision', composant: 'reglages-canaux', explication: 'Le worker lit les canaux actifs dans la configuration.', regles: ['Le canal Slack est désactivé par défaut.'], preuves: [{ projet: p0, fichier: 'src/app.js', ligne: 1, symbole: 'const a' }] },
          { id: 'e4', titre: 'Envoi par le canal', type: 'notification', composant: 'canal', explication: 'Le message part par le canal choisi.', regles: [], preuves: [{ projet: p0, fichier: 'src/app.js', ligne: 2, symbole: 'module.exports' }] },
          { id: 'e5', titre: 'Notification reçue', type: 'fin', explication: 'L’utilisateur est prévenu.', preuves: [] },
          { id: 'e6', titre: 'Ignorée, canal coupé', type: 'fin', explication: 'Aucun canal actif : rien ne part, rien n’est journalisé.', preuves: [] },
          { id: 'e7', titre: 'Erreur de canal avalée', type: 'fin', explication: 'Le worker avale l’erreur : un canal cassé ne se voit nulle part.', preuves: [] },
        ],
        transitions: [
          { de: 'e1', vers: 'e2', libelle: 'push(kind, payload)' }, { de: 'e2', vers: 'e3', libelle: 'le worker la reprend', async: true },
          { de: 'e3', vers: 'e4', libelle: 'canal actif' }, { de: 'e3', vers: 'e6', libelle: 'aucun canal actif' },
          { de: 'e4', vers: 'e5', libelle: 'envoyée' }, { de: 'e4', vers: 'e7', libelle: 'le canal répond en erreur' },
        ],
        issues: [{ etape: 'e5', nature: 'succes' }, { etape: 'e6', nature: 'annulation' }, { etape: 'e7', nature: 'echec' }],
        attention: ['Une erreur de canal est avalée sans trace : une panne passe inaperçue.'],
        liens: [{ vers: 'afficher-toast', libelle: 'alimente' }],
      },
      {
        id: 'afficher-toast', nom: 'Afficher un toast',
        but: 'Montrer à l’écran ce qui vient d’arriver, sans recharger la page.',
        declencheur: 'Le front interroge le serveur toutes les 30 secondes.', resultat: 'Un toast affiché, puis marqué lu.',
        etapes: [
          { id: 'e1', titre: 'Interroger le serveur', type: 'action', composant: 'sondage', explication: 'Le front demande les notifications non lues.', regles: ['Toutes les 30 secondes.'], preuves: [{ projet: p1, fichier: 'src/app.js', ligne: 1, symbole: 'const a' }] },
          { id: 'e2', titre: 'Nouvelle notification ?', type: 'decision', composant: 'api-non-lues', explication: 'Le serveur renvoie les notifications arrivées depuis la dernière vue.', preuves: [{ projet: p1, fichier: 'src/app.js', ligne: 2, symbole: 'module.exports' }] },
          { id: 'e3', titre: 'Toast affiché', type: 'action', composant: 'toast', explication: 'Le toast s’affiche cinq secondes.', preuves: [{ projet: p1, fichier: 'src/components/Toast.jsx', ligne: 8, symbole: 'Toast' }] },
          { id: 'e4', titre: 'Lue par l’utilisateur', type: 'fin', explication: 'La notification est marquée lue.', preuves: [] },
        ],
        transitions: [
          { de: 'e1', vers: 'e2', libelle: '' }, { de: 'e2', vers: 'e3', libelle: 'oui' },
          { de: 'e2', vers: 'e1', libelle: 'rien de neuf, nouvel essai' }, { de: 'e3', vers: 'e4', libelle: 'clic ou délai' },
        ],
        issues: [{ etape: 'e4', nature: 'succes' }],
        attention: [],
        liens: [],
      },
    ],
    /* Les composants de la vue d'ensemble : chacun une fois, dans le couloir de sa couche. Le bus
       cite `src/notify.js`, absent des dépôts de test : sa preuve reste non retrouvée. */
    composants: [
      { id: 'sondage', nom: 'Sondage du front', couche: 'ecran', role: 'Demande les notifications non lues toutes les 30 secondes.', preuve: { projet: p1, fichier: 'src/app.js', ligne: 1, symbole: 'const a' } },
      { id: 'toast', nom: 'Toast', couche: 'ecran', role: 'Affiche une notification cinq secondes.', preuve: { projet: p1, fichier: 'src/components/Toast.jsx', ligne: 8, symbole: 'Toast' } },
      { id: 'api-non-lues', nom: 'Route des non-lues', couche: 'api', role: 'Rend les notifications arrivées depuis la dernière vue.', preuve: { projet: p0, fichier: 'src/app.js', ligne: 2, symbole: 'module.exports' } },
      { id: 'fin-traitement', nom: 'Fin de traitement', couche: 'async', role: 'File d’attente, review ou session qui se termine et émet.', preuve: { projet: p0, fichier: 'src/app.js', ligne: 2, symbole: 'module.exports' } },
      { id: 'bus', nom: 'Bus de notifications', couche: 'async', role: 'Garde l’événement jusqu’à ce que le worker le reprenne.', preuve: { projet: p0, fichier: 'src/notify.js', ligne: 12, symbole: 'push' } },
      { id: 'reglages-canaux', nom: 'Réglages des canaux', couche: 'donnees', role: 'Dit quels canaux sont actifs ; Slack est coupé par défaut.', preuve: { projet: p0, fichier: 'src/app.js', ligne: 1, symbole: 'const a' } },
      { id: 'canal', nom: 'Canal Slack ou e-mail', couche: 'externe', role: 'Le service tiers qui porte le message jusqu’à l’utilisateur.', preuve: { projet: p0, fichier: 'src/app.js', ligne: 2, symbole: 'module.exports' } },
    ],
  };
}

/* La carte de démonstration du second agent de domaine, « Accès base de données ». */
function workflowsBddDemo(p0, p1) {
  return {
    workflows: [
      {
        id: 'jouer-migrations', nom: 'Jouer les migrations',
        but: 'Amener le schéma de la base à la version attendue par le code, au démarrage.',
        declencheur: 'Le démarrage du service.', resultat: 'Une base à jour, ou un démarrage refusé.',
        etapes: [
          { id: 'e1', titre: 'Le service démarre', type: 'action', composant: 'pool', explication: 'Le point d’entrée ouvre le pool avant d’écouter.', regles: ['Un seul pool par processus.'], preuves: [{ projet: p0, fichier: 'src/db.js', ligne: 3, symbole: 'createPool' }] },
          { id: 'e2', titre: 'Verrou de migration', type: 'donnees', composant: 'migrateur', explication: 'Une ligne verrou empêche deux instances de migrer en même temps.', regles: ['Le verrou expire au bout de 5 minutes.'], preuves: [{ projet: p1, fichier: 'db/migrate.js', ligne: 12, symbole: 'acquireLock' }] },
          { id: 'e3', titre: 'Migrations en attente ?', type: 'decision', composant: 'table-migrations', explication: 'On compare les fichiers du dossier avec la table des migrations jouées.', regles: ['Les fichiers sont joués par ordre de nom.'], preuves: [{ projet: p1, fichier: 'db/migrate.js', ligne: 20, symbole: 'pending' }] },
          { id: 'e4', titre: 'Jouer dans une transaction', type: 'donnees', composant: 'migrateur', explication: 'Chaque migration passe dans sa propre transaction.', regles: ['Une migration qui échoue annule seulement elle-même.'], preuves: [{ projet: p1, fichier: 'db/migrate.js', ligne: 31, symbole: 'BEGIN' }] },
          { id: 'e5', titre: 'Base à jour', type: 'fin', explication: 'Le service se met à écouter.', preuves: [] },
          { id: 'e6', titre: 'Démarrage refusé', type: 'fin', explication: 'Une migration a échoué : le service s’arrête plutôt que de tourner sur un schéma faux.', preuves: [] },
        ],
        transitions: [
          { de: 'e1', vers: 'e2', libelle: '' }, { de: 'e2', vers: 'e3', libelle: 'verrou pris' },
          { de: 'e3', vers: 'e4', libelle: 'oui' }, { de: 'e3', vers: 'e5', libelle: 'rien à jouer' },
          { de: 'e4', vers: 'e5', libelle: 'toutes passées' }, { de: 'e4', vers: 'e6', libelle: 'une échoue' },
        ],
        issues: [{ etape: 'e5', nature: 'succes' }, { etape: 'e6', nature: 'echec' }],
        attention: ['Une migration longue retarde tout le démarrage.'],
        liens: [],
      },
    ],
    composants: [
      { id: 'pool', nom: 'Pool de connexions', couche: 'donnees', role: 'Un seul pool par processus, ouvert avant d’écouter.', preuve: { projet: p0, fichier: 'src/db.js', ligne: 3, symbole: 'createPool' } },
      { id: 'migrateur', nom: 'Migrateur', couche: 'async', role: 'Joue les migrations au démarrage, sous verrou.', preuve: { projet: p1, fichier: 'db/migrate.js', ligne: 12, symbole: 'acquireLock' } },
      { id: 'table-migrations', nom: 'Table des migrations', couche: 'donnees', role: 'Retient les migrations déjà jouées.', preuve: { projet: p1, fichier: 'db/migrate.js', ligne: 20, symbole: 'pending' } },
    ],
  };
}

module.exports = { isDemo, scan, age, rapport, workflowsDemo, workflowsBddDemo };
