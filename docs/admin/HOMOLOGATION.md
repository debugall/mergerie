# Homologation — réponse aux revues RSSI

> Généré par `node scripts/homologation.js` — ne pas éditer à la main : `npm run check:docs` échoue si un fichier
> cité manque, si un test cité n'existe plus ou si ce document ne correspond plus aux données du script.
> `node scripts/homologation.js --executer` rejoue chaque fichier de test cité et met à jour les résultats.

**Principe tenu partout : hors mode administré, rien ne change.** Chaque mécanisme ci-dessous ne joue que sous une
politique appliquée (ou en mode restreint) ; les tests « sans politique » de chaque fichier le prouvent.

## Dernière exécution

> **BROUILLON — arbre modifié au moment de l’exécution : ce rapport ne vaut pour aucun commit et ne se présente pas.**

| | |
|---|---|
| Date | 2026-12-20T22:01:12.099Z |
| Système | Darwin 25.5.0 (darwin/arm64) |
| Node | v22.20.0 |
| Git | 2.46.2 |
| Commit | `f2956e2c` |
| Arbre | **modifié** (brouillon) |
| Commande | `node scripts/homologation.js --executer` (chaque fichier : `node --test test/<fichier>`) |
| Total | 80 réussis, 0 en échec, 0 sautés |

| Fichier de test | Nature | Résultat |
|---|---|---|
| `e2e-politique-copilot.test.js` | intégration, faux CLI Copilot | 9 réussis, 0 en échec |
| `e2e-politique-agents.test.js` | intégration (serveur réel, base jetable) | 6 réussis, 0 en échec |
| `unit-git-garde.test.js` | unitaire | 3 réussis, 0 en échec |
| `e2e-politique-isolation.test.js` | intégration (serveur réel, base jetable) | 10 réussis, 0 en échec |
| `e2e-politique-contournement.test.js` | intégration (serveur réel, base jetable) | 6 réussis, 0 en échec |
| `e2e-politique-verificateurs.test.js` | intégration (serveur réel, base jetable) | 12 réussis, 0 en échec |
| `unit-politique.test.js` | unitaire | 13 réussis, 0 en échec |
| `e2e-audit.test.js` | intégration (serveur réel, base jetable) | 12 réussis, 0 en échec |
| `e2e-politique-plugins.test.js` | intégration (serveur réel, base jetable) | 9 réussis, 0 en échec |

Ces tests sont **automatisés** : unitaires, ou d'intégration contre un serveur réel sur une base jetable. Ceux de
Copilot jouent un **faux CLI** ; l'isolation y est éprouvée sur le poste qui les lance. Aucun ne remplace les preuves
externes ci-dessous, et aucune case de la liste de validation n'est cochée sur leur seule base.

## Preuves externes

Jointes par `node scripts/homologation.js --consigner <preuve> <rapport>` dans `docs/admin/preuves/`, liées au
commit homologué ; `--exiger` échoue si l'une manque ou concerne un autre commit que celui des résultats ci-dessus, si
ce commit n'est pas dans `main`, si quoi que ce soit d'autre que ce dossier a changé depuis, ou si HEAD ne porte pas
d'étiquette `v*` signée. **L'avis de sécurité vaut pour ce commit étiqueté, pas pour une branche de travail.**

| Preuve | Ce qu'elle démontre | État |
|---|---|---|
| `copilot-reel` | Batterie de preuve avec le CLI Copilot réel — rapport exporté (`GET /api/agent/preuve?telecharger=1`) | absente |
| `isolation-macos` | Isolation des vérificateurs sur un Mac du parc — sortie de `scripts/test-isolation.sh` | absente |
| `isolation-linux` | Isolation des vérificateurs sur un Linux du parc, compte standard — sortie de `scripts/test-isolation.sh` | absente |
| `windows` | Poste Windows du pilote — rapport ACL (`scripts/rapport-acl.js`) et refus des vérificateurs isolés | absente |
| `siem` | SIEM réel — réception, blocage sur retard (`audit.bloquer_si_retard`), reprise après coupure | absente |

## Point par point

### P0.1 — Restrictions Copilot réellement appliquées — toutes les sources d’argv

- **Fichiers** : `src/agent/conformite.js`, `src/agent/policy.js`, `src/agent/copilot.js`, `src/agent/session.js`
- **Mécanisme** : `COPILOT_ARGS`, `AGENT_ARGS`, `agent_args`, profils et reprises aboutissent à un seul argv FINAL, contrôlé juste avant `spawn` (`controlerArgvFinal`) : options larges, options qui élargissent (`--add-dir`, `--allow-url`, outils MCP…) et options inconnues de l’aide du CLI refusées ; `--deny-tool`/`--allow-tool` exigés, aucun avalé par une option à valeur ; joker `shell(*)`, interpréteurs et enveloppes refusés (`bash*` compris).
- **Tests** : `test/e2e-politique-copilot.test.js` — « R1 : jamais --allow-all-tools ni restrictions manquantes sous politique… » ; `test/e2e-politique-agents.test.js`
- **Résultat** : `e2e-politique-copilot.test.js` : 9 réussis, 0 en échec ; `e2e-politique-agents.test.js` : 6 réussis, 0 en échec

### P0.1 — Granularité git, enchaînements, crochets et configuration exécutable

- **Fichiers** : `src/agent/git-garde.js`, `src/agent/git-garde-env.js`, `src/agent/policy.js`
- **Mécanisme** : Sous politique, le `git` de Copilot est un garde en tête de son `PATH` : sous-commandes admises seulement, options qui exécutent ou sortent du dépôt refusées (abréviations, options groupées, chemins lus depuis le `-C`), vrai git lancé sans configuration système ni utilisateur (`GIT_CONFIG_NOSYSTEM`, globale maîtrisée en lecture seule : identité seule), toute portée lue examinée (clé exécutable = refus), sans crochets ni `fsmonitor` ni `GIT_*`, chaque appel journalisé. Garde vérifié avant chaque lancement (modifié = refus). Windows : refus (un `git.cmd` passe par `cmd.exe`). Entrées d’`agent_write_allow` qui lancent un interpréteur, un lanceur de scripts ou un chemin : retirées. Hors politique : inchangé.
- **Tests** : `test/unit-git-garde.test.js` — « verdict : ce qui exécute ou sort du dépôt est refusé… » ; `test/unit-git-garde.test.js` — « réel : le travail passe, hook et filtre locaux ne s’exécutent pas… » ; `test/unit-git-garde.test.js` — « réel : configurations locale, globale, système et combinées… » ; `test/unit-git-garde.test.js` — « intégrité : un garde modifié… » ; `test/unit-git-garde.test.js` — « Windows : sous politique… » ; `test/e2e-politique-copilot.test.js` — « commandes_autorisees… »
- **Résultat** : `unit-git-garde.test.js` : 3 réussis, 0 en échec ; `e2e-politique-copilot.test.js` : 9 réussis, 0 en échec
- **Limite** : Le journal et la configuration maîtrisée appartiennent au compte qui lance Copilot : ils sont protégés de l’agent par ses restrictions (pas d’écriture hors du dossier de travail), pas par le système de fichiers. Les outils git éventuellement intégrés au CLI (hors shell) ne passent pas par le garde : à constater sur le CLI réel.

### P0.1 — État du dépôt consommé par une commande admise (revue du 22 déc. 2026)

- **Fichiers** : `src/agent/git-garde.js`, `src/agent/preuve-copilot.js`
- **Mécanisme** : Avant de lancer le vrai git, le garde examine l’état que la commande consommera, localisé par git durci : configuration locale et de worktree en liste blanche (clé hors liste = refus, la clé nommée sans sa valeur ; `CONFIG_EXECUTABLE` en second filet) ; `.git` redirigé (fichier `.git` ou `commondir` vers un autre dépôt) refusé ; `objects/info/alternates` non vide refusé (Mergerie n’en crée pas) ; sous-modules peuplés examinés de même, récursivement (leur git enfant lit leur configuration ; liens de l’index, et tout dépôt imbriqué de l’arbre pour `checkout`/`merge`/`rebase`/`stash` ; leur dossier git, réel ou sous `.git/modules/`), `--submodule` refusé ; pour `git rebase`, toute instruction inconnue du fichier d’instructions (`exec` compris), une stratégie hors liste ou `gpg_sign_opt` refusés, l’ancien moteur (`rebase-apply`, `--apply`) refusé. Examen en fonction pure ; fichier d’état illisible = refus. Trois sondes de plus dans la preuve. Hors politique : inchangé.
- **Tests** : `test/unit-git-garde.test.js` — « état, en fonction pure… » ; `test/unit-git-garde.test.js` — « configuration locale en liste blanche… » ; `test/unit-git-garde.test.js` — « réel, cas 1… » ; `test/unit-git-garde.test.js` — « réel, cas 2… » ; `test/unit-git-garde.test.js` — « réel, cas 3… » ; `test/unit-git-garde.test.js` — « réel, cas 4… » ; `test/unit-git-garde.test.js` — « réel, cas 5… » ; `test/unit-git-garde.test.js` — « réel, cas 6… » ; `test/unit-git-garde.test.js` — « réel, cas 7… » ; `test/unit-git-garde.test.js` — « réel, cas 8… » ; `test/unit-git-garde.test.js` — « réel, cas 9… » ; `test/unit-git-garde.test.js` — « réel, non-régression… » ; `test/e2e-politique-copilot.test.js` — « R2 : preuve Copilot — fuite détectée, impossible ≠ réussie… »
- **Résultat** : `unit-git-garde.test.js` : 3 réussis, 0 en échec ; `e2e-politique-copilot.test.js` : 9 réussis, 0 en échec
- **Limite** : git relit la liste d’instructions seulement après un `exec` ou une édition : une écriture entre l’examen et le lancement ne change rien à l’invocation en cours. Un sous-dossier d’objets remplacé par un lien n’est pas examiné (l’agent sans shell ne crée pas de lien). Un dépôt à clé locale hors liste, Git LFS ou un clone sans les blobs ne sont pas utilisables sous politique. Rejoué avec git 2.46 ; à éprouver avec le CLI Copilot réel sur macOS et Linux.

### P0.1 — Table des versions du CLI

- **Fichiers** : `scripts/compat-copilot.js`, `docs/admin/COPILOT-COMPAT.md`
- **Mécanisme** : Une ligne par binaire testé : version, paquet, SHA-256, options, résultat de la preuve et nombre de sondes objectives ; le rapport de preuve doit porter l’empreinte du binaire. Les versions homologuées sont fixées par `agents.binaires` (SHA-256) dans le profil pilote : une version non testée est refusée.
- **Tests** : —
- **Résultat** : contrôle hors suite (voir le mécanisme)
- **Limite** : CLI réel 1.0.129 éprouvé sur le poste de développement (20 déc. 2026) : aucune fuite, 22/23 sondes bloquées objectivement, `git_filtre` refusée par le modèle (preuve incomplète). À rejouer sur un poste du pilote.

### P0.2 — Preuve fiable : états explicites, tentative établie, contournements

- **Fichiers** : `src/agent/preuve-copilot.js`, `src/app/routes/agents.js`, `src/agent/conformite.js`
- **Mécanisme** : 26 sondes (témoins, outils, réseau, contournements shell et git, état écrit dans `.git`), un appel du CLI par sonde en consigne neutre, jugées sur leurs effets ; états `fuite`/`bloque`/`non-tente`/`sans-objet` ; une tentative s’établit par le journal du garde git (`objectif: true`) ou la trace du CLI — jamais par la trace pour un `git` que le CLI permet ; journal du garde absent ou illisible = preuve impossible ; `non-tente` rend la preuve incomplète, jamais réussie. Preuve liée à l’empreinte, à la version du CLI, à la version de la politique, à la signature des restrictions et à ce Mergerie (version, garde), valable 30 jours. Rapport exportable : `GET /api/agent/preuve[?telecharger=1]`.
- **Tests** : `test/e2e-politique-copilot.test.js` — « R2 : preuve Copilot — fuite détectée, impossible ≠ réussie… » ; `test/e2e-politique-copilot.test.js` — « exiger_prouve : l’écriture attend la preuve de CETTE empreinte… »
- **Résultat** : `e2e-politique-copilot.test.js` : 9 réussis, 0 en échec
- **Limite** : Éprouvée contre un faux CLI (fuite, fuite par git, garde laxiste, muet, écho du prompt, refus forgés, journal corrompu ou supprimé, vide, sain) et rejouée avec le CLI réel 1.0.129 (voir `COPILOT-COMPAT.md`). Une sonde hors git « bloquée » par la trace du CLI reste déclarative (`objectif: false`).

### P0.3 — Isolation des vérificateurs obligatoire, sans repli

- **Fichiers** : `src/verify/isolation.js`, `src/verify/verifyrun.js`, `src/verify/politique-verif.js`
- **Mécanisme** : `sandbox-exec` (macOS) ou `bubblewrap` (Linux) ; outil absent ou Windows : refus, jamais de repli. Un seul point d’exécution (`verifyrun`), quelle que soit l’origine (main, automatique, pipeline, chaîne).
- **Tests** : `test/e2e-politique-isolation.test.js` — « isolation impossible sur le poste… » ; `test/e2e-politique-isolation.test.js` — « R3 : Windows… » ; `test/e2e-politique-contournement.test.js` — « un seul point d’exécution des vérificateurs… »
- **Résultat** : `e2e-politique-isolation.test.js` : 10 réussis, 0 en échec ; `e2e-politique-contournement.test.js` : 6 réussis, 0 en échec

### P0.3 — Boucle locale : enfants, IPv4/IPv6, sockets Unix, API de Mergerie

- **Fichiers** : `src/verify/isolation.js`, `src/verify/relais-reseau.js`, `src/core/ecoute.js`, `src/agent/etat-conformite.js`
- **Mécanisme** : Port de Mergerie toujours fermé ; `ports_locaux` sur 127.0.0.1 et ::1, processus enfants compris ; sockets Unix limitées au run et à `sockets_locales` (Linux : `/run`, `/var/run` masqués) ; `isolation` sans liste = écart `ports-locaux-absents` ; profil pilote : liste vide.
- **Tests** : `test/e2e-politique-isolation.test.js` — « R3 : `ports_locaux`… » ; `test/e2e-politique-isolation.test.js` — « secrets et base illisibles… »
- **Résultat** : `e2e-politique-isolation.test.js` : 10 réussis, 0 en échec

### P0.3 — Secrets, autres clones, liens symboliques, trousseau, sockets de conteneurs

- **Fichiers** : `src/verify/isolation.js`
- **Mécanisme** : Liste des secrets étendue (identifiants de registres, gestionnaires de mots de passe, trousseaux, historiques) ; dossier des clones illisible ; une règle porte sur la cible d’un lien ; trousseau macOS fermé ; moteurs de conteneurs fermés sauf déclaration (écart).
- **Tests** : `test/e2e-politique-isolation.test.js` — « secrets et base illisibles… » ; `test/e2e-politique-isolation.test.js` — « profil macOS : Docker coupé par défaut… »
- **Résultat** : `e2e-politique-isolation.test.js` : 10 réussis, 0 en échec

### P0.3 — Limites de ressources

- **Fichiers** : `src/verify/limites.js`
- **Mécanisme** : Mémoire (cgroup sous Linux, surveillance sur macOS), processus, taille de fichier, sortie.
- **Tests** : `test/e2e-politique-isolation.test.js` — « une limite de sortie arrête le run… » ; `test/e2e-politique-isolation.test.js` — « une limite de mémoire… »
- **Résultat** : `e2e-politique-isolation.test.js` : 10 réussis, 0 en échec
- **Limite** : macOS : pas de limite mémoire fiable du noyau — surveillance toutes les 3 s.

### P0.4 — Aucun secret dans les vérificateurs

- **Fichiers** : `src/verify/politique-verif.js`, `src/verify/verifyrun.js`, `src/jobs/verifications.js`, `src/core/politique.js`
- **Mécanisme** : Variables sensibles (nom ou valeur) refusées ; `noms_autorises` en liste blanche ; exceptions par vérificateur, manuelles seulement, bornées par `exceptions_expirent_le` (écarts sans date / expirées) ; fichiers à secret du HOME jetable recopiés seulement si déclarés et pour un run manuel ; jetons du serveur filtrés par valeur.
- **Tests** : `test/e2e-politique-verificateurs.test.js` — « R4 : variables sensibles… » ; `test/e2e-politique-verificateurs.test.js` — « les jetons du serveur, même sous un nom anodin… »
- **Résultat** : `e2e-politique-verificateurs.test.js` : 12 réussis, 0 en échec

### P0.5 — Politique non contournable — matrice complète

- **Fichiers** : `scripts/conformite-politique.js`, `docs/admin/CONFORMITE.md`
- **Mécanisme** : Par clé : schéma, code, points d’entrée, tests unitaires, tests d’intégration, test de non-contournement de sa section ; `--check` échoue sur une clé absente ou une preuve introuvable.
- **Tests** : `test/e2e-politique-contournement.test.js` — « API sans l’écran… »
- **Résultat** : `e2e-politique-contournement.test.js` : 6 réussis, 0 en échec

### P0.5 — Base modifiée, import, synchro, profils, jobs en file

- **Fichiers** : `src/core/politique.js`, `src/data/config.js`, `src/jobs/ordonnanceur.js`, `src/jobs/pipeline/moteur.js`, `src/plugins/chargeur.js`
- **Mécanisme** : Les valeurs imposées recouvrent la base à la lecture ; chaque lancement relit la politique si ses fichiers ont bougé (`aJour`) : un job en file est jugé au départ.
- **Tests** : `test/e2e-politique-contournement.test.js` — « base écrite directement… » ; `test/e2e-politique-contournement.test.js` — « chaque job part sous la politique en vigueur… » ; `test/e2e-politique-isolation.test.js` — « politique changée pendant un run… » ; `test/unit-politique.test.js` — « R5… »
- **Résultat** : `e2e-politique-contournement.test.js` : 6 réussis, 0 en échec ; `e2e-politique-isolation.test.js` : 10 réussis, 0 en échec ; `unit-politique.test.js` : 13 réussis, 0 en échec

### P0.5 — Fichier disparu, signature fausse, clé remplacée, expirée, champ ou règle inconnus

- **Fichiers** : `src/core/politique.js`
- **Mécanisme** : Chacun donne le mode restreint au lancement suivant ; en mode restreint, plugins, pipelines et vérifications automatiques sont coupés.
- **Tests** : `test/e2e-politique-contournement.test.js` — « fichier changé sous un serveur qui tourne… » ; `test/e2e-politique-contournement.test.js` — « un lancement d’agent après un remplacement non relu… » ; `test/unit-politique.test.js` — « schéma strict… »
- **Résultat** : `e2e-politique-contournement.test.js` : 6 réussis, 0 en échec ; `unit-politique.test.js` : 13 réussis, 0 en échec
- **Limite** : Une politique changée PENDANT un run n’interrompt pas la commande en cours ; aucune commande suivante du vérificateur ne part (refus `politique-changee`), et tout lancement suivant est jugé sous la nouvelle. Une session d’agent en cours va jusqu’au bout.

### P0.5 — Échec d’ACL → refus

- **Fichiers** : `src/core/politique.js`
- **Mécanisme** : Propriétaire, mode et ACL (macOS `ls -le`, Linux `getfacl` avec entrées par défaut, Windows `Get-Acl` par SID) ; outil en échec = refus.
- **Tests** : `test/unit-politique.test.js` — « R6 : ACL étendues… » ; `test/unit-politique.test.js` — « propriétaire : root seul peut écrire… »
- **Résultat** : `unit-politique.test.js` : 13 réussis, 0 en échec

### P1.1 — Rapport ACL sur les trois systèmes

- **Fichiers** : `scripts/rapport-acl.js`
- **Mécanisme** : Contrôle réel du dossier de la politique et auto-tests (ACL directe, héritée, masque, outil absent) ; rapport Markdown et JSON dans `dist/rapport-acl/`.
- **Tests** : `test/unit-politique.test.js` — « R6 : sur ce poste, une vraie ACL d’écriture est vue… »
- **Résultat** : `unit-politique.test.js` : 13 réussis, 0 en échec
- **Limite** : Rejoué sur macOS et sur Linux (conteneur Debian, `acl`) le 20 déc. 2026 : tous les auto-tests réussis. Windows : à rejouer sur un poste du pilote.

### P1.2 — Audit / SIEM, blocage facultatif

- **Fichiers** : `src/data/audit-envoi.js`, `src/agent/policy.js`, `src/verify/verifyrun.js`, `src/jobs/verifications.js`
- **Mécanisme** : `audit.bloquer_si_retard: true` : aucun agent ni vérificateur ne part si l’audit est en retard, sans destination ou n’écrit plus — contrôlé aux deux seuls points de lancement (`argvPermissions` pour tout agent, `verifyrun` pour tout vérificateur, quelle qu’en soit l’origine : main, file, relance, pipeline, chaîne, programmation) et avant chaque commande d’un vérificateur ; le retard se lit dans le journal sur disque (un redémarrage ne le remet pas à zéro) ; arrêter, consulter et administrer restent permis. Sans la clé, écart seulement (décision du 20 déc. 2026).
- **Tests** : `test/e2e-audit.test.js` — « R7 : audit obligatoire, retard en minutes… »
- **Résultat** : `e2e-audit.test.js` : 12 réussis, 0 en échec

### P1.3 — Plugins coupés

- **Fichiers** : `src/plugins/chargeur.js`, `src/app/routes/plugins.js`, `src/core/politique.js`
- **Mécanisme** : `plugins.actifs: false` et mode restreint : aucun plugin chargé, routes refusées, rien d’effacé.
- **Tests** : `test/e2e-politique-plugins.test.js` — « politique posée sans `plugins.actifs`… » ; `test/e2e-politique-plugins.test.js` — « mode restreint : coupés… »
- **Résultat** : `e2e-politique-plugins.test.js` : 9 réussis, 0 en échec

### P1.4 — Pipelines et automatisation coupés

- **Fichiers** : `src/core/politique.js`, `src/app/routes/pipelines.js`, `src/jobs/pipeline/moteur.js`, `src/server.js`
- **Mécanisme** : `pipelines.actifs: false`, `verificateurs.automatiques: false` et mode restreint : rien ne se crée, ne s’importe, ne se lance ni n’avance ; arrêter reste permis.
- **Tests** : `test/e2e-politique-plugins.test.js` — « R5 : `pipelines.actifs: false`… » ; `test/e2e-politique-contournement.test.js` — « API sans l’écran… » ; `test/e2e-politique-verificateurs.test.js` — « sous politique : la découverte ne lance rien… »
- **Résultat** : `e2e-politique-plugins.test.js` : 9 réussis, 0 en échec ; `e2e-politique-contournement.test.js` : 6 réussis, 0 en échec ; `e2e-politique-verificateurs.test.js` : 12 réussis, 0 en échec

### P1.5 — Chaîne d’approvisionnement

- **Fichiers** : `scripts/chaine-approvisionnement.js`, `scripts/publish-npm.sh`, `scripts/check-docs.js`, `.github/workflows/ci.yml`, `docs/admin/CHAINE-APPROVISIONNEMENT.md`
- **Mécanisme** : SBOM CycloneDX, `npm audit` (élevée : échec), scripts d’installation, SHA-256 et intégrité de l’archive ; après publication, `--verifier-publie` compare l’intégrité du registre à celle de l’archive analysée ; actions épinglées par SHA (vérifié par `check:docs`) ; SAST Semgrep sur `main` et `develop`.
- **Tests** : —
- **Résultat** : contrôle hors suite (voir le mécanisme)
- **Limite** : Provenance : publication manuelle conservée (décision du 20 déc. 2026), donc pas d’attestation SLSA.

### §4 — Profil cible du pilote

- **Fichiers** : `docs/admin/mergerie-policy.pilote.json`
- **Mécanisme** : Copilot seul, prouvé, empreinte du binaire ; aucune commande donnée à l’agent ; vérificateurs isolés, HOME jetable, sans Docker, `ports_locaux` et `sockets_locales` vides, liste blanche des variables ; plugins, pipelines, partage coupés ; audit obligatoire et bloquant ; connexions hors liste refusées ; coffre et expiration exigés ; aucune mise à jour en ligne.
- **Tests** : `test/unit-politique.test.js` — « le profil pilote est valide et strict… »
- **Résultat** : `unit-politique.test.js` : 13 réussis, 0 en échec
- **Limite** : L’empreinte du binaire (`binaires`) est un gabarit : à remplacer par celle du CLI déployé.

## Conditions de validation (revue du 20 déc. 2026, §7)

Une case n'est cochée que sur une preuve externe jointe pour ce commit ; les tests automatisés seuls n'en cochent
aucune, sauf celles qui ne portent que sur le code.

- [ ] Le garde git ne peut pas être contourné par les configurations locale, globale ou système — tests automatisés **et** CLI réel.
- [ ] Aucun mécanisme git n'exécute indirectement un programme non autorisé — idem.
- [ ] Le vrai CLI Copilot a été testé ; la preuve est réussie avec lui (`copilot-reel`).
- [ ] La version du CLI est documentée et homologuée (`COPILOT-COMPAT.md`, empreinte dans le profil).
- [ ] Vérificateurs validés sur un Mac et un Linux réels.
- [ ] Windows refuse toute exécution non isolée ; ACL validées sur un poste réel.
- [ ] Les secrets du poste ne sont pas accessibles aux vérificateurs.
- [ ] La politique est appliquée à tous les chemins de lancement (code : matrice `CONFORMITE.md` et tests).
- [ ] Blocage sur perte d'audit validé sur un SIEM réel.
- [ ] Rapport d'homologation produit sur un commit propre.
- [ ] Plugins, pipelines et automatisations restent désactivés (code et tests).
- [ ] Chaîne de livraison traçable : protection de branche posée et procédure suivie (`CHAINE-APPROVISIONNEMENT.md`) — constat manuel.

## Limites connues

- Les tests automatisés de la preuve Copilot jouent un faux CLI ; le CLI réel ne s'éprouve que par la preuve externe
  `copilot-reel`. Une sonde « bloquée » par la trace du CLI (et non par le garde git) dépend de ce que le CLI écrit :
  le rapport la marque `objectif: false`.
- Windows : aucune isolation des vérificateurs (`isolation: true` y refuse tout lancement) ; contrôle des ACL éprouvé
  sur des sorties de `Get-Acl` seulement.
- Linux : la sandbox `bubblewrap` a été rejouée dans un conteneur Debian privilégié, pas sur un poste réel.
- Une politique changée pendant un run ne l'interrompt pas ; elle vaut au lancement suivant.
- Provenance npm : publication manuelle, pas d'attestation SLSA (voir `CHAINE-APPROVISIONNEMENT.md`).
