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
const { L } = require('./langue');

const isDemo = () => process.env.MERGERIE_DEMO === '1';

/* Les skills et sous-agents du décor. Le scan du disque ne trouverait rien dans une démo :
   les dépôts fictifs ne sont pas clonés. */
function scan() {
  const projets = db.prepare('SELECT id, project FROM repo ORDER BY id LIMIT 2').all();
  const p0 = projets[0] || { id: 1, project: 'groupe/api-core' };
  const p1 = projets[1] || { id: 2, project: 'groupe/webapp-front' };
  const items = [
    { name: 'revue-de-code', description: L('Relit un diff avec les conventions du dépôt.', 'Reviews a diff against the repository’s conventions.'), source: 'repo', repo_id: p0.id, project: p0.project, path: `${p0.project}/.claude/skills/revue-de-code/SKILL.md`, kind: 'skill', userInvocable: true, modelInvocable: true, tools: ['Read', 'Grep'] },
    { name: 'migration-sql', description: L('Écrit une migration et son rollback, avec le style du dépôt.', 'Writes a migration and its rollback, in the repository’s style.'), source: 'repo', repo_id: p0.id, project: p0.project, path: `${p0.project}/.claude/skills/migration-sql/SKILL.md`, kind: 'skill', userInvocable: true, modelInvocable: true, tools: ['Read', 'Write'] },
    { name: 'a11y', description: L('Vérifie l’accessibilité d’un composant.', 'Checks a component’s accessibility.'), source: 'repo', repo_id: p1.id, project: p1.project, path: `${p1.project}/.claude/skills/a11y/SKILL.md`, kind: 'skill', userInvocable: true, modelInvocable: true, tools: ['Read'] },
    { name: 'interne-tri', description: L('Réservé au modèle : trie des constats.', 'Model-only: sorts findings.'), source: 'repo', repo_id: p1.id, project: p1.project, path: `${p1.project}/.claude/skills/interne-tri/SKILL.md`, kind: 'skill', userInvocable: false, modelInvocable: true, tools: [] },
    { name: 'commit-propre', description: L('Écrit un message de commit selon la convention de l’équipe.', 'Writes a commit message following the team’s convention.'), source: 'user', repo_id: null, project: null, path: '~/.claude/skills/commit-propre/SKILL.md', kind: 'skill', userInvocable: true, modelInvocable: true, tools: [] },
    { name: 'notes-de-version', description: L('Rédige les notes de version depuis les commits.', 'Drafts the release notes from the commits.'), source: 'user', repo_id: null, project: null, path: '~/.claude/skills/notes-de-version/SKILL.md', kind: 'skill', userInvocable: true, modelInvocable: true, tools: ['Read'] },
    { name: 'relecteur', description: L('Sous-agent de fichier : relit un fichier et rend trois remarques.', 'File subagent: reviews a file and returns three remarks.'), source: 'repo', repo_id: p0.id, project: p0.project, path: `${p0.project}/.claude/agents/relecteur.md`, kind: 'agent', userInvocable: true, modelInvocable: true, tools: ['Read', 'Grep'] },
  ];
  return { items, uncloned: [] };
}

// L'âge d'une connaissance, en valeurs fixes : la démo n'a pas de clone à interroger.
function age(agent) {
  const repos = db.prepare(`SELECT repo.project FROM agent_repo ar JOIN repo ON repo.id = ar.repo_id
    WHERE ar.agent_id = ? ORDER BY repo.project`).all(agent.id);
  const sujets = [L('Corriger le routage des notifications par courriel', 'Fix the routing of email notifications'),
    L('Extraire le gabarit de message dans son propre module', 'Extract the message template into its own module'),
    L('Ajouter le canal webhook et ses tests', 'Add the webhook channel and its tests'),
    L('Renommer NotificationKind en Channel', 'Rename NotificationKind to Channel'),
    L('Plafonner les relances à trois par heure', 'Cap retries at three per hour'),
    L('Documenter la configuration SMTP', 'Document the SMTP configuration'),
    L('Supprimer le contournement du client historique', 'Remove the legacy client workaround')];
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
      L('# Où est ce code', '# Where this code lives'),
      '',
      L(`## Dépôt et fichier`, `## Repository and file`),
      `**${p0}** — \`src/cart/session.js:118\``,
      '',
      L('## Ce que fait ce code', '## What this code does'),
      L('Il relit le panier depuis le cookie de session, et le vide si le TTL est dépassé.', 'It reads the cart back from the session cookie, and empties it once the TTL has passed.'),
      '',
      L('## Hypothèse de cause', '## Likely cause'),
      L('Le TTL du cookie de panier est plus court que celui de la session : après trente minutes, le panier est purgé alors que la session, elle, tient encore.', 'The cart cookie’s TTL is shorter than the session’s: after thirty minutes the cart is purged while the session itself is still alive.'),
      '',
      L('## Changements récents', '## Recent changes'),
      L('- `a1b2c3d` refactor: extrait la lecture du panier (il y a 6 jours)', '- `a1b2c3d` refactor: extract the cart read (6 days ago)'),
      '',
      L('## Ce que je n’ai pas trouvé', '## What I could not find'),
      L('Aucun test ne couvre la reconnexion après expiration du cookie.', 'No test covers signing back in after the cookie has expired.'),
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
    const role_ = (x) => (x.includes('front') ? L('l’interface web', 'the web interface') : (x.includes('batch') ? L('les traitements par lots', 'the batch jobs') : L('l’API métier', 'the business API')));
    return [
      L('# Carte des services', '# Service map'),
      '',
      L('Ce que fait chaque dépôt, en une ligne. Le détail de chacun est dans sa sous-page.', 'What each repository does, in one line. The detail of each is in its sub-page.'),
      '',
      ...p.map((x) => `- **${x}** — ${role_(x)}.`),
      '',
      L('## Qui appelle qui', '## Who calls whom'),
      /* UN DIAGRAMME, pas une liste. Le décor doit montrer ce que le documentaliste produit
         vraiment depuis qu'il dessine — une démo qui listerait des flèches en texte laisserait
         croire que le rendu Mermaid des notes n'existe pas. L'identifiant du nœud est nettoyé
         de ses `/` et `-`, comme le prompt le demande à l'agent. */
      '```mermaid',
      'flowchart LR',
      `  ${id(p1)}[${p1}] -->|REST| ${id(p0)}[${p0}]`,
      L(`  ${id(p0)} -->|événement| bus[(bus d’événements)]`, `  ${id(p0)} -->|event| bus[(event bus)]`),
      L(`  ${id(p0)} --> db[(base principale)]`, `  ${id(p0)} --> db[(main database)]`),
      '```',
      '',
      ...p.flatMap((x) => [
        `<<<PAGE ${noncePage}`,
        `title: ${x}`,
        L(`## Rôle`, `## Role`),
        `${role_(x)[0].toUpperCase()}${role_(x).slice(1)}.`,
        '',
        L('## Expose', '## Exposes'),
        L('Une API HTTP et des événements sur le bus.', 'An HTTP API and events on the bus.'),
        '',
        L('## Consomme', '## Consumes'),
        L('La base principale et le service d’authentification.', 'The main database and the authentication service.'),
        '',
        L('## En local', '## Locally'),
        '`npm ci && npm start`',
        '',
        '## Configuration',
        L('`.env`, lu par `src/config.js`.', '`.env`, read by `src/config.js`.'),
        '',
        L('## Schéma de base', '## Database schema'),
        L('Lu dans `migrations/`.', 'Read from `migrations/`.'),
        '```mermaid',
        'erDiagram',
        L('  CLIENT ||--o{ COMMANDE : passe', '  CUSTOMER ||--o{ ORDER : places'),
        L('  COMMANDE ||--|{ LIGNE : contient', '  ORDER ||--|{ LINE-ITEM : contains'),
        L('  CLIENT {', '  CUSTOMER {'),
        '    int id PK',
        '    string email',
        '  }',
        L('  COMMANDE {', '  ORDER {'),
        '    int id PK',
        L('    int client_id FK', '    int customer_id FK'),
        L('    datetime creee_le', '    datetime created_at'),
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
    const sujet = String(question || '').split('\n').map((x) => x.trim()).find(Boolean) || L('Les notifications', 'Notifications');
    const nom = sujet.replace(/^les\s+/i, '').replace(/\s*:.*$/, '').trim().slice(0, 40) || 'Notifications';
    return [
      `<<<AGENT ${nonceAgent}`,
      `name: ${nom.charAt(0).toUpperCase()}${nom.slice(1)}`,
      L(`repo: ${p0} | émet et route les notifications`, `repo: ${p0} | emits and routes the notifications`),
      L(`repo: ${p1} | les affiche`, `repo: ${p1} | displays them`),
      `path: ${p0} | src/notify.js`,
      `path: ${p0} | src/templates/notifications`,
      `path: ${p1} | src/components/Toast.jsx`,
      `path: ${p0} | src/notify-inexistant.js`,
      `AGENT ${nonceAgent}>>>`,
      '',
      `# ${sujet.slice(0, 120)}`,
      L('## Périmètre', '## Scope'),
      L('Ce que le sujet couvre : l’émission, le routage et l’affichage des notifications. Ce qu’il ne couvre pas : les e-mails transactionnels.', 'What the subject covers: emitting, routing and displaying notifications. What it does not cover: transactional emails.'),
      L('## Dépôts concernés', '## Repositories involved'),
      L(`- **${p0}** — émission et routage — chemins clés : \`src/notify.js\`, \`src/templates/notifications\``, `- **${p0}** — emission and routing — key paths: \`src/notify.js\`, \`src/templates/notifications\``),
      L(`- **${p1}** — affichage — chemins clés : \`src/components/Toast.jsx\``, `- **${p1}** — display — key paths: \`src/components/Toast.jsx\``),
      L('## Points d’entrée', '## Entry points'),
      L(`- \`src/notify.js\` : la fonction \`push(kind, payload)\`.`, `- \`src/notify.js\`: the \`push(kind, payload)\` function.`),
      L('## Mécanismes', '## Mechanisms'),
      L('- Un bus interne, écouté par un worker qui appelle le canal choisi.', '- An internal bus, listened to by a worker that calls the chosen channel.'),
      L('## Types / variantes', '## Types / variants'),
      '- `queue_done`, `review_done`, `job_failed`, `session_done`.',
      '## Configuration',
      L('- Les canaux actifs vivent dans la table `config`.', '- The active channels live in the `config` table.'),
      '## Tests',
      L('- `test/unit-notify.test.js` couvre le routage, pas l’affichage.', '- `test/unit-notify.test.js` covers routing, not display.'),
      L('## Pièges', '## Pitfalls'),
      L('- Le worker avale les erreurs de canal : un canal cassé ne se voit nulle part.', '- The worker swallows channel errors: a broken channel shows up nowhere.'),
      L('## Non trouvé', '## Not found'),
      L(`- \`src/notify-inexistant.js\` : cité par un commentaire, absent du dépôt.`, `- \`src/notify-inexistant.js\`: mentioned in a comment, absent from the repository.`),
      L('## Notes de l’équipe', '## Team notes'),
      '',
      ...(veut('WORKFLOWS') ? ['', `<<<WORKFLOWS ${nonceWf}`, JSON.stringify(workflowsDemo(p0, p1)), `WORKFLOWS ${nonceWf}>>>`] : []),
    ].join('\n');
  }
  // Un agent de DOMAINE : il répond, et signale au passage ce qu'il a vu de faux.
  return [
    `# ${String(question || '').split('\n')[0].slice(0, 80) || L('Réponse', 'Answer')}`,
    '',
    L('Les notifications partent de `src/notify.js`, via un bus interne. Le worker choisit le canal selon la table `config`.', 'Notifications start from `src/notify.js`, through an internal bus. The worker picks the channel from the `config` table.'),
    '',
    L('Attention : le chemin des gabarits a changé depuis la dernière cartographie.', 'Beware: the templates path has changed since the last mapping.'),
    '',
    `<<<STALE ${nonceStale}`,
    L(`${p0} | src/templates/notifications | le dossier a été renommé en src/notifications/templates`, `${p0} | src/templates/notifications | the folder was renamed to src/notifications/templates`),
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
        id: 'emettre-notification', nom: L('Émettre une notification', 'Emit a notification'),
        but: L('Prévenir l’utilisateur qu’un traitement s’est terminé, par le canal qu’il a choisi.', 'Tell the user a job has finished, through the channel they chose.'),
        declencheur: L('La fin d’un traitement (file d’attente, review, session).', 'The end of a job (queue, review, session).'), resultat: L('Une notification reçue, ou ignorée si le canal est coupé.', 'A notification received, or dropped if the channel is off.'),
        etapes: [
          { id: 'e1', titre: L('Un traitement se termine', 'A job finishes'), type: 'action', composant: 'fin-traitement', explication: L('Le traitement appelle la fonction d’émission avec son type et sa charge utile.', 'The job calls the emit function with its type and payload.'), regles: [L('Quatre types : queue_done, review_done, job_failed, session_done.', 'Four types: queue_done, review_done, job_failed, session_done.')], preuves: [{ projet: p0, fichier: 'src/app.js', ligne: 2, symbole: 'module.exports' }] },
          { id: 'e2', titre: L('Posée sur le bus', 'Put on the bus'), type: 'donnees', composant: 'bus', explication: L('L’événement part sur un bus interne ; un worker le reprend plus tard.', 'The event goes onto an internal bus; a worker picks it up later.'), regles: [], preuves: [{ projet: p0, fichier: 'src/notify.js', ligne: 12, symbole: 'push' }] },
          { id: 'e3', titre: L('Canal actif ?', 'Channel active?'), type: 'decision', composant: 'reglages-canaux', explication: L('Le worker lit les canaux actifs dans la configuration.', 'The worker reads the active channels from the configuration.'), regles: [L('Le canal Slack est désactivé par défaut.', 'The Slack channel is disabled by default.')], preuves: [{ projet: p0, fichier: 'src/app.js', ligne: 1, symbole: 'const a' }] },
          { id: 'e4', titre: L('Envoi par le canal', 'Sent through the channel'), type: 'notification', composant: 'canal', explication: L('Le message part par le canal choisi.', 'The message goes out through the chosen channel.'), regles: [], preuves: [{ projet: p0, fichier: 'src/app.js', ligne: 2, symbole: 'module.exports' }] },
          { id: 'e5', titre: L('Notification reçue', 'Notification received'), type: 'fin', explication: L('L’utilisateur est prévenu.', 'The user is told.'), preuves: [] },
          { id: 'e6', titre: L('Ignorée, canal coupé', 'Dropped, channel off'), type: 'fin', explication: L('Aucun canal actif : rien ne part, rien n’est journalisé.', 'No active channel: nothing goes out, nothing is logged.'), preuves: [] },
          { id: 'e7', titre: L('Erreur de canal avalée', 'Channel error swallowed'), type: 'fin', explication: L('Le worker avale l’erreur : un canal cassé ne se voit nulle part.', 'The worker swallows the error: a broken channel shows up nowhere.'), preuves: [] },
        ],
        transitions: [
          { de: 'e1', vers: 'e2', libelle: 'push(kind, payload)' }, { de: 'e2', vers: 'e3', libelle: L('le worker la reprend', 'the worker picks it up'), async: true },
          { de: 'e3', vers: 'e4', libelle: L('canal actif', 'channel active') }, { de: 'e3', vers: 'e6', libelle: L('aucun canal actif', 'no active channel') },
          { de: 'e4', vers: 'e5', libelle: L('envoyée', 'sent') }, { de: 'e4', vers: 'e7', libelle: L('le canal répond en erreur', 'the channel answers with an error') },
        ],
        issues: [{ etape: 'e5', nature: 'succes' }, { etape: 'e6', nature: 'annulation' }, { etape: 'e7', nature: 'echec' }],
        attention: [L('Une erreur de canal est avalée sans trace : une panne passe inaperçue.', 'A channel error is swallowed without a trace: an outage goes unnoticed.')],
        liens: [{ vers: 'afficher-toast', libelle: L('alimente', 'feeds') }],
      },
      {
        id: 'afficher-toast', nom: L('Afficher un toast', 'Show a toast'),
        but: L('Montrer à l’écran ce qui vient d’arriver, sans recharger la page.', 'Show on screen what has just happened, without reloading the page.'),
        declencheur: L('Le front interroge le serveur toutes les 30 secondes.', 'The front end polls the server every 30 seconds.'), resultat: L('Un toast affiché, puis marqué lu.', 'A toast shown, then marked as read.'),
        etapes: [
          { id: 'e1', titre: L('Interroger le serveur', 'Poll the server'), type: 'action', composant: 'sondage', explication: L('Le front demande les notifications non lues.', 'The front end asks for the unread notifications.'), regles: [L('Toutes les 30 secondes.', 'Every 30 seconds.')], preuves: [{ projet: p1, fichier: 'src/app.js', ligne: 1, symbole: 'const a' }] },
          { id: 'e2', titre: L('Nouvelle notification ?', 'New notification?'), type: 'decision', composant: 'api-non-lues', explication: L('Le serveur renvoie les notifications arrivées depuis la dernière vue.', 'The server returns the notifications that arrived since the last view.'), preuves: [{ projet: p1, fichier: 'src/app.js', ligne: 2, symbole: 'module.exports' }] },
          { id: 'e3', titre: L('Toast affiché', 'Toast shown'), type: 'action', composant: 'toast', explication: L('Le toast s’affiche cinq secondes.', 'The toast stays on screen for five seconds.'), preuves: [{ projet: p1, fichier: 'src/components/Toast.jsx', ligne: 8, symbole: 'Toast' }] },
          { id: 'e4', titre: L('Lue par l’utilisateur', 'Read by the user'), type: 'fin', explication: L('La notification est marquée lue.', 'The notification is marked as read.'), preuves: [] },
        ],
        transitions: [
          { de: 'e1', vers: 'e2', libelle: '' }, { de: 'e2', vers: 'e3', libelle: L('oui', 'yes') },
          { de: 'e2', vers: 'e1', libelle: L('rien de neuf, nouvel essai', 'nothing new, try again') }, { de: 'e3', vers: 'e4', libelle: L('clic ou délai', 'click or timeout') },
        ],
        issues: [{ etape: 'e4', nature: 'succes' }],
        attention: [],
        liens: [],
      },
    ],
    /* Les composants de la vue d'ensemble : chacun une fois, dans le couloir de sa couche. Le bus
       cite `src/notify.js`, absent des dépôts de test : sa preuve reste non retrouvée. */
    composants: [
      { id: 'sondage', nom: L('Sondage du front', 'Front-end polling'), couche: 'ecran', role: L('Demande les notifications non lues toutes les 30 secondes.', 'Asks for the unread notifications every 30 seconds.'), preuve: { projet: p1, fichier: 'src/app.js', ligne: 1, symbole: 'const a' } },
      { id: 'toast', nom: 'Toast', couche: 'ecran', role: L('Affiche une notification cinq secondes.', 'Shows a notification for five seconds.'), preuve: { projet: p1, fichier: 'src/components/Toast.jsx', ligne: 8, symbole: 'Toast' } },
      { id: 'api-non-lues', nom: L('Route des non-lues', 'Unread route'), couche: 'api', role: L('Rend les notifications arrivées depuis la dernière vue.', 'Returns the notifications that arrived since the last view.'), preuve: { projet: p0, fichier: 'src/app.js', ligne: 2, symbole: 'module.exports' } },
      { id: 'fin-traitement', nom: L('Fin de traitement', 'End of job'), couche: 'async', role: L('File d’attente, review ou session qui se termine et émet.', 'A queue, review or session that finishes and emits.'), preuve: { projet: p0, fichier: 'src/app.js', ligne: 2, symbole: 'module.exports' } },
      { id: 'bus', nom: L('Bus de notifications', 'Notification bus'), couche: 'async', role: L('Garde l’événement jusqu’à ce que le worker le reprenne.', 'Holds the event until the worker picks it up.'), preuve: { projet: p0, fichier: 'src/notify.js', ligne: 12, symbole: 'push' } },
      { id: 'reglages-canaux', nom: L('Réglages des canaux', 'Channel settings'), couche: 'donnees', role: L('Dit quels canaux sont actifs ; Slack est coupé par défaut.', 'Says which channels are active; Slack is off by default.'), preuve: { projet: p0, fichier: 'src/app.js', ligne: 1, symbole: 'const a' } },
      { id: 'canal', nom: L('Canal Slack ou e-mail', 'Slack or email channel'), couche: 'externe', role: L('Le service tiers qui porte le message jusqu’à l’utilisateur.', 'The third-party service that carries the message to the user.'), preuve: { projet: p0, fichier: 'src/app.js', ligne: 2, symbole: 'module.exports' } },
    ],
  };
}

/* La carte de démonstration du second agent de domaine, « Accès base de données ». */
function workflowsBddDemo(p0, p1) {
  return {
    workflows: [
      {
        id: 'jouer-migrations', nom: L('Jouer les migrations', 'Run the migrations'),
        but: L('Amener le schéma de la base à la version attendue par le code, au démarrage.', 'Bring the database schema to the version the code expects, at startup.'),
        declencheur: L('Le démarrage du service.', 'The service starting up.'), resultat: L('Une base à jour, ou un démarrage refusé.', 'An up-to-date database, or a refused startup.'),
        etapes: [
          { id: 'e1', titre: L('Le service démarre', 'The service starts'), type: 'action', composant: 'pool', explication: L('Le point d’entrée ouvre le pool avant d’écouter.', 'The entry point opens the pool before listening.'), regles: [L('Un seul pool par processus.', 'One pool per process.')], preuves: [{ projet: p0, fichier: 'src/db.js', ligne: 3, symbole: 'createPool' }] },
          { id: 'e2', titre: L('Verrou de migration', 'Migration lock'), type: 'donnees', composant: 'migrateur', explication: L('Une ligne verrou empêche deux instances de migrer en même temps.', 'A lock row keeps two instances from migrating at the same time.'), regles: [L('Le verrou expire au bout de 5 minutes.', 'The lock expires after 5 minutes.')], preuves: [{ projet: p1, fichier: 'db/migrate.js', ligne: 12, symbole: 'acquireLock' }] },
          { id: 'e3', titre: L('Migrations en attente ?', 'Pending migrations?'), type: 'decision', composant: 'table-migrations', explication: L('On compare les fichiers du dossier avec la table des migrations jouées.', 'The files of the folder are compared with the table of migrations already run.'), regles: [L('Les fichiers sont joués par ordre de nom.', 'Files are run in name order.')], preuves: [{ projet: p1, fichier: 'db/migrate.js', ligne: 20, symbole: 'pending' }] },
          { id: 'e4', titre: L('Jouer dans une transaction', 'Run in a transaction'), type: 'donnees', composant: 'migrateur', explication: L('Chaque migration passe dans sa propre transaction.', 'Each migration runs in its own transaction.'), regles: [L('Une migration qui échoue annule seulement elle-même.', 'A failing migration rolls back only itself.')], preuves: [{ projet: p1, fichier: 'db/migrate.js', ligne: 31, symbole: 'BEGIN' }] },
          { id: 'e5', titre: L('Base à jour', 'Database up to date'), type: 'fin', explication: L('Le service se met à écouter.', 'The service starts listening.'), preuves: [] },
          { id: 'e6', titre: L('Démarrage refusé', 'Startup refused'), type: 'fin', explication: L('Une migration a échoué : le service s’arrête plutôt que de tourner sur un schéma faux.', 'A migration failed: the service stops rather than run on a wrong schema.'), preuves: [] },
        ],
        transitions: [
          { de: 'e1', vers: 'e2', libelle: '' }, { de: 'e2', vers: 'e3', libelle: L('verrou pris', 'lock taken') },
          { de: 'e3', vers: 'e4', libelle: L('oui', 'yes') }, { de: 'e3', vers: 'e5', libelle: L('rien à jouer', 'nothing to run') },
          { de: 'e4', vers: 'e5', libelle: L('toutes passées', 'all passed') }, { de: 'e4', vers: 'e6', libelle: L('une échoue', 'one fails') },
        ],
        issues: [{ etape: 'e5', nature: 'succes' }, { etape: 'e6', nature: 'echec' }],
        attention: [L('Une migration longue retarde tout le démarrage.', 'A long migration delays the whole startup.')],
        liens: [],
      },
    ],
    composants: [
      { id: 'pool', nom: L('Pool de connexions', 'Connection pool'), couche: 'donnees', role: L('Un seul pool par processus, ouvert avant d’écouter.', 'One pool per process, opened before listening.'), preuve: { projet: p0, fichier: 'src/db.js', ligne: 3, symbole: 'createPool' } },
      { id: 'migrateur', nom: L('Migrateur', 'Migrator'), couche: 'async', role: L('Joue les migrations au démarrage, sous verrou.', 'Runs the migrations at startup, under a lock.'), preuve: { projet: p1, fichier: 'db/migrate.js', ligne: 12, symbole: 'acquireLock' } },
      { id: 'table-migrations', nom: L('Table des migrations', 'Migrations table'), couche: 'donnees', role: L('Retient les migrations déjà jouées.', 'Remembers the migrations already run.'), preuve: { projet: p1, fichier: 'db/migrate.js', ligne: 20, symbole: 'pending' } },
    ],
  };
}

module.exports = { isDemo, scan, age, rapport, workflowsDemo, workflowsBddDemo };
