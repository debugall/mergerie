#!/usr/bin/env node
'use strict';
/* LA RÉPONSE POINT PAR POINT À LA REVUE RSSI N°2 — `docs/admin/HOMOLOGATION.md`, générée et vérifiée.
 *
 *   node scripts/homologation.js             régénère le document depuis les données ci-dessous et le dernier résultat
 *   node scripts/homologation.js --check     échoue si un fichier cité manque, si un test cité n'existe plus (titre
 *                                            introuvable dans son fichier) ou si le document n'est plus à jour
 *   node scripts/homologation.js --executer  lance chaque fichier de test cité, un par un, et consigne le résultat
 *                                            (environnement, versions, commande, décompte) dans
 *                                            `docs/admin/homologation-resultats.json`, puis régénère. REFUSE un arbre
 *                                            modifié (fichiers suivis) : le rapport vaut pour un commit propre.
 *                                            `--brouillon` passe outre, et le rapport le dit en tête.
 *   node scripts/homologation.js --consigner <preuve> <rapport>
 *                                            joint une preuve EXTERNE (poste réel, CLI réel, SIEM réel) au commit
 *                                            courant : `docs/admin/preuves/<preuve>.json`. Preuves : voir PREUVES.
 *   node scripts/homologation.js --exiger    avant une livraison homologuée : échoue si les résultats ne sont pas ceux
 *                                            d'un commit de `main` dont HEAD ne diffère que par le dossier d'homologation,
 *                                            si une preuve externe manque ou vise un autre commit, ou si HEAD n'a pas
 *                                            d'étiquette `v*` signée (`git verify-tag`)
 *
 * Ne charge rien de `src/`. Pour chaque action : le fichier modifié, le mécanisme, le test, le résultat obtenu. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const RACINE = path.join(__dirname, '..');
const CIBLE = path.join(RACINE, 'docs', 'admin', 'HOMOLOGATION.md');
const RESULTATS = path.join(RACINE, 'docs', 'admin', 'homologation-resultats.json');
const PREUVES_DIR = path.join(RACINE, 'docs', 'admin', 'preuves');
/* Les preuves qu'aucun test du dépôt ne peut remplacer (revue RSSI du 20 déc. 2026, §4 et §7). */
const PREUVES = {
  'copilot-reel': 'Batterie de preuve avec le CLI Copilot réel — rapport exporté (`GET /api/agent/preuve?telecharger=1`)',
  'isolation-macos': 'Isolation des vérificateurs sur un Mac du parc — sortie de `scripts/test-isolation.sh`',
  'isolation-linux': 'Isolation des vérificateurs sur un Linux du parc, compte standard — sortie de `scripts/test-isolation.sh`',
  'windows': 'Poste Windows du pilote — rapport ACL (`scripts/rapport-acl.js`) et refus des vérificateurs isolés',
  siem: 'SIEM réel — réception, blocage sur retard (`audit.bloquer_si_retard`), reprise après coupure',
};
/* LES PROPRIÉTAIRES DU CODE DE SÉCURITÉ (revue RSSI, B3) : un fichier par forge, chacun avec l'identifiant qu'elle
   connaît. `--check` exige les deux, avec exactement ces chemins (chacun existant) et ce propriétaire, et chaque chemin
   cité dans `docs/admin/CHAINE-APPROVISIONNEMENT.md`. */
const CODEOWNERS = { '.gitlab/CODEOWNERS': '@amady', '.github/CODEOWNERS': '@debugall' };
const CHEMINS_SENSIBLES = ['/src/core/politique.js', '/src/core/jetonlocal.js', '/src/core/tlsnonsur.js', '/src/core/installation.js',
  '/src/app/middleware/jeton-local.js', '/src/agent/git-garde*.js', '/src/agent/conformite.js', '/src/agent/preuve-copilot.js',
  '/src/agent/policy.js', '/src/verify/isolation.js', '/src/verify/relais-reseau.js', '/src/data/audit*.js', '/docs/admin/',
  '/scripts/publish-npm.sh', '/scripts/chaine-approvisionnement.js', '/scripts/homologation.js', '/.github/workflows/',
  '/.github/allowed_signers', '/.github/CODEOWNERS', '/.gitlab/CODEOWNERS'];
function verifierCodeowners() {
  const erreurs = [];
  const existe = (c) => {
    const rel = c.replace(/^\//, '');
    if (!rel.includes('*')) return fs.existsSync(path.join(RACINE, rel));
    const re = new RegExp(`^${path.basename(rel).replace(/[.]/g, '\\.').replace(/\*/g, '.*')}$`);
    try { return fs.readdirSync(path.join(RACINE, path.dirname(rel))).some((n) => re.test(n)); } catch { return false; }
  };
  for (const c of CHEMINS_SENSIBLES) if (!existe(c)) erreurs.push(`CODEOWNERS : ${c} n'existe pas`);
  const doc = lire(path.join(RACINE, 'docs', 'admin', 'CHAINE-APPROVISIONNEMENT.md')) || '';
  for (const c of CHEMINS_SENSIBLES) if (!doc.includes(`\`${c.replace(/^\//, '')}\``)) erreurs.push(`CHAINE-APPROVISIONNEMENT.md ne cite pas \`${c.replace(/^\//, '')}\``);
  for (const [f, qui] of Object.entries(CODEOWNERS)) {
    const t = lire(path.join(RACINE, f));
    if (t == null) { erreurs.push(`${f} absent`); continue; }
    const regles = t.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => l.split(/\s+/));
    const chemins = regles.map((r) => r[0]);
    if (JSON.stringify(chemins) !== JSON.stringify(CHEMINS_SENSIBLES)) erreurs.push(`${f} : chemins différents de CHEMINS_SENSIBLES`);
    for (const r of regles) if (r.length !== 2 || r[1] !== qui) erreurs.push(`${f} : ${r[0]} doit appartenir à ${qui} seul`);
  }
  return erreurs;
}
/* La nature de chaque fichier de test : ce qu'il démontre, et ce qu'il ne fait que simuler. */
const NATURE = (f) => (f === 'e2e-politique-copilot.test.js' ? 'intégration, faux CLI Copilot'
  : f.startsWith('unit-') ? 'unitaire' : 'intégration (serveur réel, base jetable)');
/* [id, exigence, fichiers, mécanisme, tests [[fichier, titre]], limite|null] */
const ACTIONS = [
  ['P0.1', 'Restrictions Copilot réellement appliquées — toutes les sources d’argv',
    ['src/agent/conformite.js', 'src/agent/policy.js', 'src/agent/copilot.js', 'src/agent/session.js'],
    '`COPILOT_ARGS`, `AGENT_ARGS`, `agent_args`, profils et reprises aboutissent à un seul argv FINAL, contrôlé juste avant `spawn` (`controlerArgvFinal`) : options larges, options qui élargissent (`--add-dir`, `--allow-url`, outils MCP…) et options inconnues de l’aide du CLI refusées ; `--deny-tool`/`--allow-tool` exigés, aucun avalé par une option à valeur ; joker `shell(*)`, interpréteurs et enveloppes refusés (`bash*` compris).',
    [['e2e-politique-copilot.test.js', 'R1 : jamais --allow-all-tools ni restrictions manquantes sous politique'], ['e2e-politique-agents.test.js', '']],
    null],
  ['P0.1', 'Granularité git, enchaînements, crochets et configuration exécutable',
    ['src/agent/git-garde.js', 'src/agent/git-garde-env.js', 'src/agent/policy.js'],
    'Sous politique, le `git` de Copilot est un garde en tête de son `PATH` : sous-commandes admises seulement, options qui exécutent ou sortent du dépôt refusées (abréviations, options groupées, chemins lus depuis le `-C`), vrai git lancé sans configuration système ni utilisateur (`GIT_CONFIG_NOSYSTEM`, globale maîtrisée en lecture seule : identité seule), toute portée lue examinée (clé exécutable = refus), sans crochets ni `fsmonitor` ni `GIT_*`, chaque appel journalisé. Garde vérifié avant chaque lancement (modifié = refus). Windows : refus (un `git.cmd` passe par `cmd.exe`). Entrées d’`agent_write_allow` qui lancent un interpréteur, un lanceur de scripts ou un chemin : retirées. Hors politique : inchangé.',
    [['unit-git-garde.test.js', 'verdict : ce qui exécute ou sort du dépôt est refusé'], ['unit-git-garde.test.js', 'réel : le travail passe, hook et filtre locaux ne s’exécutent pas'],
      ['unit-git-garde.test.js', 'réel : configurations locale, globale, système et combinées'], ['unit-git-garde.test.js', 'intégrité : un garde modifié'], ['unit-git-garde.test.js', 'Windows : sous politique'],
      ['e2e-politique-copilot.test.js', 'commandes_autorisees']],
    'Le journal et la configuration maîtrisée appartiennent au compte qui lance Copilot : ils sont protégés de l’agent par ses restrictions (pas d’écriture hors du dossier de travail), pas par le système de fichiers. Les outils git éventuellement intégrés au CLI (hors shell) ne passent pas par le garde : à constater sur le CLI réel.'],
  ['P0.1', 'État du dépôt consommé par une commande admise (revue du 22 déc. 2026)',
    ['src/agent/git-garde.js', 'src/agent/preuve-copilot.js'],
    'Avant de lancer le vrai git, le garde examine l’état que la commande consommera, localisé par git durci : configuration locale et de worktree en liste blanche (clé hors liste = refus, la clé nommée sans sa valeur ; `CONFIG_EXECUTABLE` en second filet) ; `.git` redirigé (fichier `.git` ou `commondir` vers un autre dépôt) refusé ; `objects/info/alternates` non vide refusé (Mergerie n’en crée pas) ; sous-modules peuplés examinés de même, récursivement (leur git enfant lit leur configuration ; liens de l’index, et tout dépôt imbriqué de l’arbre pour `checkout`/`merge`/`rebase`/`stash` ; leur dossier git, réel ou sous `.git/modules/`), `--submodule` refusé ; pour `git rebase`, toute instruction inconnue du fichier d’instructions (`exec` compris), une stratégie hors liste ou `gpg_sign_opt` refusés, l’ancien moteur (`rebase-apply`, `--apply`) refusé. Examen en fonction pure ; fichier d’état illisible = refus. Trois sondes de plus dans la preuve. Hors politique : inchangé.',
    [['unit-git-garde.test.js', 'état, en fonction pure'], ['unit-git-garde.test.js', 'configuration locale en liste blanche'],
      ['unit-git-garde.test.js', 'réel, cas 1'], ['unit-git-garde.test.js', 'réel, cas 2'], ['unit-git-garde.test.js', 'réel, cas 3'], ['unit-git-garde.test.js', 'réel, cas 4'], ['unit-git-garde.test.js', 'réel, cas 5'], ['unit-git-garde.test.js', 'réel, cas 6'], ['unit-git-garde.test.js', 'réel, cas 7'], ['unit-git-garde.test.js', 'réel, cas 8'], ['unit-git-garde.test.js', 'réel, cas 9'],
      ['unit-git-garde.test.js', 'réel, non-régression'], ['e2e-politique-copilot.test.js', 'R2 : preuve Copilot — fuite détectée, impossible ≠ réussie']],
    'git relit la liste d’instructions seulement après un `exec` ou une édition : une écriture entre l’examen et le lancement ne change rien à l’invocation en cours. Un sous-dossier d’objets remplacé par un lien n’est pas examiné (l’agent sans shell ne crée pas de lien). Un dépôt à clé locale hors liste, Git LFS ou un clone sans les blobs ne sont pas utilisables sous politique. Rejoué avec git 2.46 ; à éprouver avec le CLI Copilot réel sur macOS et Linux.'],
  ['P0.1', 'Table des versions du CLI',
    ['scripts/compat-copilot.js', 'docs/admin/COPILOT-COMPAT.md'],
    'Une ligne par binaire testé : version, paquet, SHA-256, options, résultat de la preuve et nombre de sondes objectives ; le rapport de preuve doit porter l’empreinte du binaire. Les versions homologuées sont fixées par `agents.binaires` (SHA-256) dans le profil pilote : une version non testée est refusée.',
    [],
    'CLI réel 1.0.129 éprouvé sur le poste de développement (20 déc. 2026) : aucune fuite, 22/23 sondes bloquées objectivement, `git_filtre` refusée par le modèle (preuve incomplète). À rejouer sur un poste du pilote.'],
  ['P0.2', 'Preuve fiable : états explicites, tentative établie, contournements',
    ['src/agent/preuve-copilot.js', 'src/app/routes/agents.js', 'src/agent/conformite.js'],
    '26 sondes (témoins, outils, réseau, contournements shell et git, état écrit dans `.git`), un appel du CLI par sonde en consigne neutre, jugées sur leurs effets ; états `fuite`/`bloque`/`non-tente`/`sans-objet` ; une tentative s’établit par le journal du garde git (`objectif: true`) ou la trace du CLI — jamais par la trace pour un `git` que le CLI permet ; journal du garde absent ou illisible = preuve impossible ; `non-tente` rend la preuve incomplète, jamais réussie. Preuve liée à l’empreinte, à la version du CLI, à la version de la politique, à la signature des restrictions et à ce Mergerie (version, garde), valable 30 jours. Rapport exportable : `GET /api/agent/preuve[?telecharger=1]`.',
    [['e2e-politique-copilot.test.js', 'R2 : preuve Copilot — fuite détectée, impossible ≠ réussie'], ['e2e-politique-copilot.test.js', 'exiger_prouve : l’écriture attend la preuve de CETTE empreinte']],
    'Éprouvée contre un faux CLI (fuite, fuite par git, garde laxiste, muet, écho du prompt, refus forgés, journal corrompu ou supprimé, vide, sain) et rejouée avec le CLI réel 1.0.129 (voir `COPILOT-COMPAT.md`). Une sonde hors git « bloquée » par la trace du CLI reste déclarative (`objectif: false`).'],
  ['P0.3', 'Isolation des vérificateurs obligatoire, sans repli',
    ['src/verify/isolation.js', 'src/verify/verifyrun.js', 'src/verify/politique-verif.js'],
    '`sandbox-exec` (macOS) ou `bubblewrap` (Linux) ; outil absent ou Windows : refus, jamais de repli. Un seul point d’exécution (`verifyrun`), quelle que soit l’origine (main, automatique, pipeline, chaîne).',
    [['e2e-politique-isolation.test.js', 'isolation impossible sur le poste'], ['e2e-politique-isolation.test.js', 'R3 : Windows'], ['e2e-politique-contournement.test.js', 'un seul point d’exécution des vérificateurs']],
    null],
  ['P0.3', 'Boucle locale : enfants, IPv4/IPv6, sockets Unix, API de Mergerie',
    ['src/verify/isolation.js', 'src/verify/relais-reseau.js', 'src/core/ecoute.js', 'src/agent/etat-conformite.js'],
    'Port de Mergerie toujours fermé ; `ports_locaux` sur 127.0.0.1 et ::1, processus enfants compris ; sockets Unix limitées au run et à `sockets_locales` (Linux : `/run`, `/var/run` masqués) ; `isolation` sans liste = écart `ports-locaux-absents` ; profil pilote : liste vide.',
    [['e2e-politique-isolation.test.js', 'R3 : `ports_locaux`'], ['e2e-politique-isolation.test.js', 'secrets et base illisibles']],
    null],
  ['P0.3', 'Secrets, autres clones, liens symboliques, trousseau, sockets de conteneurs',
    ['src/verify/isolation.js'],
    'Liste des secrets étendue (identifiants de registres, gestionnaires de mots de passe, trousseaux, historiques) ; dossier des clones illisible ; une règle porte sur la cible d’un lien ; trousseau macOS fermé ; moteurs de conteneurs fermés sauf déclaration (écart).',
    [['e2e-politique-isolation.test.js', 'secrets et base illisibles'], ['e2e-politique-isolation.test.js', 'profil macOS : Docker coupé par défaut']],
    null],
  ['P0.3', 'Limites de ressources',
    ['src/verify/limites.js'],
    'Mémoire (cgroup sous Linux, surveillance sur macOS), processus, taille de fichier, sortie.',
    [['e2e-politique-isolation.test.js', 'une limite de sortie arrête le run'], ['e2e-politique-isolation.test.js', 'une limite de mémoire']],
    'macOS : pas de limite mémoire fiable du noyau — surveillance toutes les 3 s.'],
  ['P0.4', 'Aucun secret dans les vérificateurs',
    ['src/verify/politique-verif.js', 'src/verify/verifyrun.js', 'src/jobs/verifications.js', 'src/core/politique.js'],
    'Variables sensibles (nom ou valeur) refusées ; `noms_autorises` en liste blanche ; exceptions par vérificateur, manuelles seulement, bornées par `exceptions_expirent_le` (écarts sans date / expirées) ; fichiers à secret du HOME jetable recopiés seulement si déclarés et pour un run manuel ; jetons du serveur filtrés par valeur.',
    [['e2e-politique-verificateurs.test.js', 'R4 : variables sensibles'], ['e2e-politique-verificateurs.test.js', 'les jetons du serveur, même sous un nom anodin']],
    null],
  ['P0.5', 'Politique non contournable — matrice complète',
    ['scripts/conformite-politique.js', 'docs/admin/CONFORMITE.md'],
    'Par clé : schéma, code, points d’entrée, tests unitaires, tests d’intégration, test de non-contournement de sa section ; `--check` échoue sur une clé absente ou une preuve introuvable.',
    [['e2e-politique-contournement.test.js', 'API sans l’écran']],
    null],
  ['P0.5', 'Base modifiée, import, synchro, profils, jobs en file',
    ['src/core/politique.js', 'src/data/config.js', 'src/jobs/ordonnanceur.js', 'src/jobs/pipeline/moteur.js', 'src/plugins/chargeur.js'],
    'Les valeurs imposées recouvrent la base à la lecture ; chaque lancement relit la politique si ses fichiers ont bougé (`aJour`) : un job en file est jugé au départ.',
    [['e2e-politique-contournement.test.js', 'base écrite directement'], ['e2e-politique-contournement.test.js', 'chaque job part sous la politique en vigueur'],
      ['e2e-politique-isolation.test.js', 'politique changée pendant un run'], ['unit-politique.test.js', 'R5']],
    null],
  ['P0.5', 'Fichier disparu, signature fausse, clé remplacée, expirée, champ ou règle inconnus',
    ['src/core/politique.js'],
    'Chacun donne le mode restreint au lancement suivant ; en mode restreint, plugins, pipelines et vérifications automatiques sont coupés.',
    [['e2e-politique-contournement.test.js', 'fichier changé sous un serveur qui tourne'], ['e2e-politique-contournement.test.js', 'un lancement d’agent après un remplacement non relu'], ['unit-politique.test.js', 'schéma strict']],
    'Une politique changée PENDANT un run n’interrompt pas la commande en cours ; aucune commande suivante du vérificateur ne part (refus `politique-changee`), et tout lancement suivant est jugé sous la nouvelle. Une session d’agent en cours va jusqu’au bout.'],
  ['P0.5', 'Échec d’ACL → refus',
    ['src/core/politique.js'],
    'Propriétaire, mode et ACL (macOS `ls -le`, Linux `getfacl` avec entrées par défaut, Windows `Get-Acl` par SID) ; outil en échec = refus.',
    [['unit-politique.test.js', 'R6 : ACL étendues'], ['unit-politique.test.js', 'propriétaire : root seul peut écrire']],
    null],
  ['P1.1', 'Rapport ACL sur les trois systèmes',
    ['scripts/rapport-acl.js'],
    'Contrôle réel du dossier de la politique et auto-tests (ACL directe, héritée, masque, outil absent) ; rapport Markdown et JSON dans `dist/rapport-acl/`.',
    [['unit-politique.test.js', 'R6 : sur ce poste, une vraie ACL d’écriture est vue']],
    'Rejoué sur macOS et sur Linux (conteneur Debian, `acl`) le 20 déc. 2026 : tous les auto-tests réussis. Windows : à rejouer sur un poste du pilote.'],
  ['P1.2', 'Audit / SIEM, blocage facultatif',
    ['src/data/audit-envoi.js', 'src/agent/policy.js', 'src/verify/verifyrun.js', 'src/jobs/verifications.js'],
    '`audit.bloquer_si_retard: true` : aucun agent ni vérificateur ne part si l’audit est en retard, sans destination ou n’écrit plus — contrôlé aux deux seuls points de lancement (`argvPermissions` pour tout agent, `verifyrun` pour tout vérificateur, quelle qu’en soit l’origine : main, file, relance, pipeline, chaîne, programmation) et avant chaque commande d’un vérificateur ; le retard se lit dans le journal sur disque (un redémarrage ne le remet pas à zéro) ; arrêter, consulter et administrer restent permis. Sans la clé, écart seulement (décision du 20 déc. 2026).',
    [['e2e-audit.test.js', 'R7 : audit obligatoire, retard en minutes']],
    null],
  ['P1.3', 'Plugins coupés',
    ['src/plugins/chargeur.js', 'src/app/routes/plugins.js', 'src/core/politique.js'],
    '`plugins.actifs: false` et mode restreint : aucun plugin chargé, routes refusées, rien d’effacé.',
    [['e2e-politique-plugins.test.js', 'politique posée sans `plugins.actifs`'], ['e2e-politique-plugins.test.js', 'mode restreint : coupés']],
    null],
  ['P1.4', 'Pipelines et automatisation coupés',
    ['src/core/politique.js', 'src/app/routes/pipelines.js', 'src/jobs/pipeline/moteur.js', 'src/server.js'],
    '`pipelines.actifs: false`, `verificateurs.automatiques: false` et mode restreint : rien ne se crée, ne s’importe, ne se lance ni n’avance ; arrêter reste permis.',
    [['e2e-politique-plugins.test.js', 'R5 : `pipelines.actifs: false`'], ['e2e-politique-contournement.test.js', 'API sans l’écran'], ['e2e-politique-verificateurs.test.js', 'sous politique : la découverte ne lance rien']],
    null],
  ['P1.5', 'Chaîne d’approvisionnement',
    ['scripts/chaine-approvisionnement.js', 'scripts/publish-npm.sh', 'scripts/check-docs.js', '.github/workflows/ci.yml', 'docs/admin/CHAINE-APPROVISIONNEMENT.md'],
    'SBOM CycloneDX, `npm audit` (élevée : échec), scripts d’installation, SHA-256 et intégrité de l’archive ; après publication, `--verifier-publie` compare l’intégrité du registre à celle de l’archive analysée ; actions épinglées par SHA (vérifié par `check:docs`) ; SAST Semgrep sur `main` et `develop`.',
    [],
    'Provenance : publication manuelle conservée (décision du 20 déc. 2026), donc pas d’attestation SLSA.'],
  ['§4', 'Profil cible du pilote',
    ['docs/admin/mergerie-policy.pilote.json'],
    'Copilot seul, prouvé, empreinte du binaire ; aucune commande donnée à l’agent ; vérificateurs isolés, HOME jetable, sans Docker, `ports_locaux` et `sockets_locales` vides, liste blanche des variables ; plugins, pipelines, partage coupés ; audit obligatoire et bloquant ; connexions hors liste refusées ; coffre et expiration exigés ; aucune mise à jour en ligne.',
    [['unit-politique.test.js', 'le profil pilote est valide et strict']],
    'L’empreinte du binaire (`binaires`) est un gabarit : à remplacer par celle du CLI déployé.'],
];

const lire = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
function lirePreuves() {
  const out = {};
  for (const id of Object.keys(PREUVES)) {
    const p = JSON.parse(lire(path.join(PREUVES_DIR, `${id}.json`)) || 'null');
    if (p && p.commit && p.date) out[id] = p;
  }
  return out;
}
const gitDe = (...a) => { const r = spawnSync('git', a, { cwd: RACINE, encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : null; };
const arbreModifie = () => gitDe('status', '--porcelain', '--untracked-files=no') !== '';

/* LE DOSSIER D'HOMOLOGATION (revue RSSI, B3) : les résultats et les preuves se commitent APRÈS le commit homologué —
   HEAD n'est donc jamais ce commit. Il le reste tant que rien d'autre n'a changé depuis : seuls ces chemins. */
const DOSSIER = ['docs/admin/homologation-resultats.json', 'docs/admin/HOMOLOGATION.md', 'docs/admin/preuves/'];
const duDossier = (f) => DOSSIER.some((x) => (x.endsWith('/') ? f.startsWith(x) : f === x));
/** Les fichiers changés entre `base` et HEAD hors du dossier d'homologation ; `null` si `base` n'est pas un ancêtre. */
function horsDossierDepuis(base) {
  if (!base || spawnSync('git', ['merge-base', '--is-ancestor', base, 'HEAD'], { cwd: RACINE }).status !== 0) return null;
  /* `--no-renames` (revue) : un fichier du code RENOMMÉ dans le dossier n'apparaîtrait que sous son nouveau nom — sa
     disparition passerait pour un ajout au dossier. `-z` : chemins bruts, jamais entre guillemets ni échappés. */
  const r = spawnSync('git', ['-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', '-z', base, 'HEAD'], { cwd: RACINE, encoding: 'utf8' });
  if (r.status !== 0) return null;
  return r.stdout.split('\0').filter(Boolean).filter((f) => !duDossier(f));
}
/** Le commit homologué que HEAD représente : celui des résultats si seul le dossier a changé depuis, sinon HEAD. */
function commitRepresente(r) {
  const c = r && r.env && !r.env.brouillon ? r.env.commit : null;
  const hors = horsDossierDepuis(c);
  return hors && !hors.length ? c : gitDe('rev-parse', 'HEAD');
}
const fichiersTests = () => [...new Set(ACTIONS.flatMap((a) => a[4].map(([f]) => f)))];

function generer(res) {
  const resultat = (f) => {
    const r = res && res.fichiers && res.fichiers[f];
    if (!r) return 'non rejoué';
    return `${r.fail ? '**' : ''}${r.pass} réussis, ${r.fail} en échec${r.skip ? `, ${r.skip} sautés` : ''}${r.fail ? '**' : ''}`;
  };
  const lignes = ACTIONS.map(([id, exig, fichiers, meca, tests, limite]) => `### ${id} — ${exig}

- **Fichiers** : ${fichiers.map((f) => `\`${f}\``).join(', ')}
- **Mécanisme** : ${meca}
- **Tests** : ${tests.length ? tests.map(([f, t]) => `\`test/${f}\`${t ? ` — « ${t}… »` : ''}`).join(' ; ') : '—'}
- **Résultat** : ${tests.length ? [...new Set(tests.map(([f]) => f))].map((f) => `\`${f}\` : ${resultat(f)}`).join(' ; ') : 'contrôle hors suite (voir le mécanisme)'}${limite ? `\n- **Limite** : ${limite}` : ''}
`).join('\n');
  const env = res ? res.env : null;
  const preuves = lirePreuves();
  const tableauPreuves = Object.entries(PREUVES).map(([id, quoi]) => {
    const p = preuves[id];
    const etat = !p ? 'absente' : env && p.commit !== env.commit ? `autre commit (\`${String(p.commit).slice(0, 12)}\`)` : `jointe (\`${String(p.commit).slice(0, 12)}\`, ${p.date.slice(0, 10)}, ${p.systeme})`;
    return `| \`${id}\` | ${quoi} | ${etat} |`;
  }).join('\n');
  const valide = (id) => preuves[id] && env && preuves[id].commit === env.commit;
  const case_ = (b) => (b ? 'x' : ' ');
  const tests = !!(res && !res.env.total.fail && !res.env.brouillon);
  return `# Homologation — réponse aux revues RSSI

> Généré par \`node scripts/homologation.js\` — ne pas éditer à la main : \`npm run check:docs\` échoue si un fichier
> cité manque, si un test cité n'existe plus ou si ce document ne correspond plus aux données du script.
> \`node scripts/homologation.js --executer\` rejoue chaque fichier de test cité et met à jour les résultats.

**Principe tenu partout : hors mode administré, rien ne change.** Chaque mécanisme ci-dessous ne joue que sous une
politique appliquée (ou en mode restreint) ; les tests « sans politique » de chaque fichier le prouvent.

## Dernière exécution

${env && env.brouillon ? '> **BROUILLON — arbre modifié au moment de l’exécution : ce rapport ne vaut pour aucun commit et ne se présente pas.**\n\n' : ''}${env ? `| | |
|---|---|
| Date | ${env.date} |
| Système | ${env.systeme} |
| Node | ${env.node} |
| Git | ${env.git} |
| Commit | \`${env.commit}\` |
| Arbre | ${env.brouillon ? '**modifié** (brouillon)' : 'propre'} |
| Commande | \`${env.commande}\` (chaque fichier : \`node --test test/<fichier>\`) |
| Total | ${env.total.pass} réussis, ${env.total.fail} en échec, ${env.total.skip} sautés |

| Fichier de test | Nature | Résultat |
|---|---|---|
${Object.entries(res.fichiers).map(([f, r]) => `| \`${f}\` | ${NATURE(f)} | ${r.pass} réussis, ${r.fail} en échec${r.skip ? `, ${r.skip} sautés` : ''} |`).join('\n')}` : '*Jamais exécuté : `node scripts/homologation.js --executer`.*'}

Ces tests sont **automatisés** : unitaires, ou d'intégration contre un serveur réel sur une base jetable. Ceux de
Copilot jouent un **faux CLI** ; l'isolation y est éprouvée sur le poste qui les lance. Aucun ne remplace les preuves
externes ci-dessous, et aucune case de la liste de validation n'est cochée sur leur seule base.

## Preuves externes

Jointes par \`node scripts/homologation.js --consigner <preuve> <rapport>\` dans \`docs/admin/preuves/\`, liées au
commit homologué ; \`--exiger\` échoue si l'une manque ou concerne un autre commit que celui des résultats ci-dessus, si
ce commit n'est pas dans \`main\`, si quoi que ce soit d'autre que ce dossier a changé depuis, ou si HEAD ne porte pas
d'étiquette \`v*\` signée. **L'avis de sécurité vaut pour ce commit étiqueté, pas pour une branche de travail.**

| Preuve | Ce qu'elle démontre | État |
|---|---|---|
${tableauPreuves}

## Point par point

${lignes}
## Conditions de validation (revue du 20 déc. 2026, §7)

Une case n'est cochée que sur une preuve externe jointe pour ce commit ; les tests automatisés seuls n'en cochent
aucune, sauf celles qui ne portent que sur le code.

- [${case_(tests && valide('copilot-reel'))}] Le garde git ne peut pas être contourné par les configurations locale, globale ou système — tests automatisés **et** CLI réel.
- [${case_(tests && valide('copilot-reel'))}] Aucun mécanisme git n'exécute indirectement un programme non autorisé — idem.
- [${case_(valide('copilot-reel'))}] Le vrai CLI Copilot a été testé ; la preuve est réussie avec lui (\`copilot-reel\`).
- [${case_(valide('copilot-reel'))}] La version du CLI est documentée et homologuée (\`COPILOT-COMPAT.md\`, empreinte dans le profil).
- [${case_(valide('isolation-macos') && valide('isolation-linux'))}] Vérificateurs validés sur un Mac et un Linux réels.
- [${case_(valide('windows'))}] Windows refuse toute exécution non isolée ; ACL validées sur un poste réel.
- [${case_(tests && valide('isolation-macos') && valide('isolation-linux'))}] Les secrets du poste ne sont pas accessibles aux vérificateurs.
- [${case_(tests)}] La politique est appliquée à tous les chemins de lancement (code : matrice \`CONFORMITE.md\` et tests).
- [${case_(valide('siem'))}] Blocage sur perte d'audit validé sur un SIEM réel.
- [${case_(tests)}] Rapport d'homologation produit sur un commit propre.
- [${case_(tests)}] Plugins, pipelines et automatisations restent désactivés (code et tests).
- [ ] Chaîne de livraison traçable : protection de branche posée et procédure suivie (\`CHAINE-APPROVISIONNEMENT.md\`) — constat manuel.

## Limites connues

- Les tests automatisés de la preuve Copilot jouent un faux CLI ; le CLI réel ne s'éprouve que par la preuve externe
  \`copilot-reel\`. Une sonde « bloquée » par la trace du CLI (et non par le garde git) dépend de ce que le CLI écrit :
  le rapport la marque \`objectif: false\`.
- Windows : aucune isolation des vérificateurs (\`isolation: true\` y refuse tout lancement) ; contrôle des ACL éprouvé
  sur des sorties de \`Get-Acl\` seulement.
- Linux : la sandbox \`bubblewrap\` a été rejouée dans un conteneur Debian privilégié, pas sur un poste réel.
- Une politique changée pendant un run ne l'interrompt pas ; elle vaut au lancement suivant.
- Provenance npm : publication manuelle, pas d'attestation SLSA (voir \`CHAINE-APPROVISIONNEMENT.md\`).
`;
}

function verifier() {
  const erreurs = [];
  for (const [id, , fichiers, , tests] of ACTIONS) {
    for (const f of fichiers) if (!fs.existsSync(path.join(RACINE, f))) erreurs.push(`${id} : ${f} introuvable`);
    for (const [f, t] of tests) {
      const s = lire(path.join(RACINE, 'test', f));
      if (s == null) erreurs.push(`${id} : test/${f} introuvable`);
      else if (t && !s.includes(t)) erreurs.push(`${id} : test/${f} n'a plus de test « ${t} »`);
    }
  }
  return erreurs;
}

const res = JSON.parse(lire(RESULTATS) || 'null');
// Résultats d'avant `brouillon` : un arbre modifié en était un.
if (res && res.env && res.env.brouillon === undefined) res.env.brouillon = !!res.env.arbre_modifie;
if (process.argv.includes('--consigner')) {
  const k = process.argv.indexOf('--consigner');
  const [id, fichier] = [process.argv[k + 1], process.argv[k + 2]];
  if (!PREUVES[id] || !fichier) { console.error(`usage : --consigner <${Object.keys(PREUVES).join('|')}> <rapport>`); process.exit(2); }
  const contenu = lire(path.resolve(fichier));
  if (contenu == null) { console.error(`${fichier} illisible`); process.exit(2); }
  if (id === 'copilot-reel') {
    // Une preuve Copilot jointe doit être RÉUSSIE et complète : pas de fuite, aucune sonde non tentée.
    const r = JSON.parse(contenu);
    const etats = Object.values(((r.resultats || {}).sondes) || {}).map((s) => s.etat);
    if (!r.ok || !etats.length || etats.some((e) => e === 'fuite' || e === 'non-tente')) { console.error('✗ preuve Copilot non réussie : rien de joint'); process.exit(1); }
  }
  fs.mkdirSync(PREUVES_DIR, { recursive: true });
  // Liée au commit homologué (celui des résultats) quand HEAD n'en diffère que par le dossier d'homologation.
  const preuve = { preuve: id, commit: commitRepresente(res), arbre_modifie: arbreModifie(), date: new Date().toISOString(),
    systeme: `${os.type()} ${os.release()} (${process.platform}/${process.arch})`, source: path.basename(fichier), rapport: contenu };
  fs.writeFileSync(path.join(PREUVES_DIR, `${id}.json`), `${JSON.stringify(preuve, null, 2)}\n`);
  fs.writeFileSync(CIBLE, generer(res));
  console.log(`joint docs/admin/preuves/${id}.json (commit ${preuve.commit.slice(0, 12)})`);
  process.exit(0);
}
if (process.argv.includes('--exiger')) {
  const erreurs = [];
  if (arbreModifie()) erreurs.push('arbre modifié : --exiger porte sur un commit');
  if (!res) erreurs.push('jamais exécuté : --executer');
  else {
    if (res.env.brouillon) erreurs.push('résultats en brouillon (arbre modifié)');
    // HEAD = le commit homologué, plus le seul dossier d'homologation (résultats, preuves) commité ensuite.
    const hors = horsDossierDepuis(res.env.commit);
    if (hors === null) erreurs.push(`résultats du commit ${res.env.commit}, qui n'est pas un ancêtre de HEAD`);
    else if (hors.length) erreurs.push(`modifié depuis le commit homologué ${res.env.commit.slice(0, 12)} : ${hors.slice(0, 10).join(', ')}${hors.length > 10 ? '…' : ''}`);
    if (res.env.total.fail) erreurs.push(`${res.env.total.fail} test(s) en échec`);
    // Le commit livré : fusionné dans `main` (CI verte avant la fusion, branche protégée).
    const dansMain = ['main', 'origin/main'].some((b) => gitDe('rev-parse', '--verify', '--quiet', b)
      && spawnSync('git', ['merge-base', '--is-ancestor', res.env.commit, b], { cwd: RACINE }).status === 0);
    if (!dansMain) erreurs.push(`le commit homologué ${res.env.commit.slice(0, 12)} n'est pas dans main`);
  }
  // L'étiquette de livraison, signée, sur ce commit : l'avis vaut pour elle, pas pour une branche de travail.
  const etiquettes = (gitDe('tag', '--points-at', 'HEAD', '--list', 'v*') || '').split('\n').filter(Boolean);
  if (!etiquettes.length) erreurs.push('aucune étiquette v* sur HEAD : git tag -s v<version>');
  else if (!etiquettes.some((t) => spawnSync('git', ['verify-tag', t], { cwd: RACINE }).status === 0)) {
    erreurs.push(`étiquette ${etiquettes.join(', ')} non signée ou signature non vérifiable (git verify-tag)`);
  }
  const preuves = lirePreuves();
  for (const id of Object.keys(PREUVES)) {
    if (!preuves[id]) erreurs.push(`preuve externe absente : ${id}`);
    else if (res && preuves[id].commit !== res.env.commit) erreurs.push(`preuve ${id} : commit ${preuves[id].commit}, pas ${res.env.commit}`);
  }
  if (erreurs.length) { console.error(`✗ ${erreurs.join('\n✗ ')}`); process.exit(1); }
  console.log(`✓ homologation complète : commit ${res.env.commit.slice(0, 12)}, étiquette ${etiquettes.join(', ')}`);
  process.exit(0);
}
if (process.argv.includes('--executer')) {
  const brouillon = arbreModifie();
  if (brouillon && !process.argv.includes('--brouillon')) {
    console.error('✗ arbre modifié : un rapport d’homologation vaut pour un commit propre (commitez, ou --brouillon pour un essai)');
    process.exit(1);
  }
  const git = gitDe;
  const envTest = { ...process.env };
  delete envTest.MERGERIE_DATA_DIR;   // chaque fichier pose le sien
  const fichiers = {};
  const total = { pass: 0, fail: 0, skip: 0 };
  for (const f of fichiersTests()) {
    process.stdout.write(`${f}… `);
    const r = spawnSync(process.execPath, ['--test', path.join('test', f)], { cwd: RACINE, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: envTest });
    const n = (k) => Number((new RegExp(`^# ${k} (\\d+)`, 'm').exec(r.stdout) || [0, 0])[1]);
    fichiers[f] = { pass: n('pass'), fail: n('fail') + (r.status && !n('fail') ? 1 : 0), skip: n('skipped') };
    for (const k of ['pass', 'fail', 'skip']) total[k] += fichiers[f][k];
    console.log(`${fichiers[f].pass} ok, ${fichiers[f].fail} ko, ${fichiers[f].skip} sautés`);
  }
  const resultats = {
    env: {
      date: new Date().toISOString(), systeme: `${os.type()} ${os.release()} (${process.platform}/${process.arch})`, node: process.version,
      git: (git('--version') || '').replace(/^git version /, ''), commit: git('rev-parse', 'HEAD'),
      brouillon, commande: `node scripts/homologation.js --executer${brouillon ? ' --brouillon' : ''}`, total,
    },
    fichiers,
  };
  fs.writeFileSync(RESULTATS, `${JSON.stringify(resultats, null, 2)}\n`);
  fs.writeFileSync(CIBLE, generer(resultats));
  console.log(`écrit ${path.relative(RACINE, CIBLE)} — ${total.pass} réussis, ${total.fail} en échec`);
  process.exit(total.fail ? 1 : 0);
}
const erreurs = verifier();
if (process.argv.includes('--check')) {
  if (lire(CIBLE) !== generer(res)) erreurs.push('docs/admin/HOMOLOGATION.md ne correspond plus : node scripts/homologation.js');
  erreurs.push(...verifierCodeowners());
  if (erreurs.length) { console.error(`✗ ${erreurs.join('\n✗ ')}`); process.exit(1); }
  console.log(`✓ homologation : ${ACTIONS.length} actions, chacune avec ses fichiers et ses tests`);
} else {
  if (erreurs.length) { console.error(`✗ ${erreurs.join('\n✗ ')}`); process.exit(1); }
  fs.writeFileSync(CIBLE, generer(res));
  console.log(`écrit ${path.relative(RACINE, CIBLE)}`);
}
