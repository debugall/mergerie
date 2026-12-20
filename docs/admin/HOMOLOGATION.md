# Homologation — réponse à la revue RSSI n°2

> Généré par `node scripts/homologation.js` — ne pas éditer à la main : `npm run check:docs` échoue si un fichier
> cité manque, si un test cité n'existe plus ou si ce document ne correspond plus aux données du script.
> `node scripts/homologation.js --executer` rejoue chaque fichier de test cité et met à jour les résultats.

**Principe tenu partout : hors mode administré, rien ne change.** Chaque mécanisme ci-dessous ne joue que sous une
politique appliquée (ou en mode restreint) ; les tests « sans politique » de chaque fichier le prouvent.

## Dernière exécution

| | |
|---|---|
| Date | 2026-12-20T22:01:12.099Z |
| Système | Darwin 25.5.0 (darwin/arm64) |
| Node | v22.20.0 |
| Git | 2.46.2 |
| Base | `f2956e2c` (arbre modifié : changements non commités compris) |
| Commande | `node scripts/homologation.js --executer` |
| Total | 80 réussis, 0 en échec, 0 sautés |

## Point par point

### P0.1 — Restrictions Copilot réellement appliquées — toutes les sources d’argv

- **Fichiers** : `src/agent/conformite.js`, `src/agent/policy.js`, `src/agent/copilot.js`, `src/agent/session.js`
- **Mécanisme** : `COPILOT_ARGS`, `AGENT_ARGS`, `agent_args`, profils et reprises aboutissent à un seul argv FINAL, contrôlé juste avant `spawn` (`controlerArgvFinal`) : options larges, options qui élargissent (`--add-dir`, `--allow-url`, outils MCP…) et options inconnues de l’aide du CLI refusées ; `--deny-tool`/`--allow-tool` exigés, aucun avalé par une option à valeur ; joker `shell(*)`, interpréteurs et enveloppes refusés (`bash*` compris).
- **Tests** : `test/e2e-politique-copilot.test.js` — « R1 : jamais --allow-all-tools ni restrictions manquantes sous politique… » ; `test/e2e-politique-agents.test.js`
- **Résultat** : `e2e-politique-copilot.test.js` : 9 réussis, 0 en échec ; `e2e-politique-agents.test.js` : 6 réussis, 0 en échec

### P0.1 — Granularité git, enchaînements, crochets et configuration exécutable

- **Fichiers** : `src/agent/git-garde.js`, `src/agent/git-garde-env.js`, `src/agent/policy.js`
- **Mécanisme** : Sous politique, le `git` de Copilot est un garde en tête de son `PATH` : sous-commandes admises seulement, options qui exécutent ou sortent du dépôt refusées, configuration locale exécutable refusée, vrai git lancé sans crochets ni `fsmonitor` ni `GIT_*`, chaque appel journalisé. Les commandes des vérificateurs ne sont plus données à l’agent. Hors politique : inchangé.
- **Tests** : `test/unit-git-garde.test.js` — « verdict : ce qui exécute ou sort du dépôt est refusé… » ; `test/unit-git-garde.test.js` — « réel : le travail passe, hook et filtre locaux ne s’exécutent pas… »
- **Résultat** : `unit-git-garde.test.js` : 3 réussis, 0 en échec
- **Limite** : Un git appelé par chemin absolu depuis un interpréteur échappe au garde : c’est la liste blanche des commandes (interpréteurs refusés) qui l’empêche.

### P0.1 — Table des versions du CLI

- **Fichiers** : `scripts/compat-copilot.js`, `docs/admin/COPILOT-COMPAT.md`
- **Mécanisme** : Une ligne par version testée (options, niveau, preuve) ; `agents.versions_min` se choisit dedans. Pas de liste fermée (décision du 20 déc. 2026) : le code exige les options.
- **Tests** : —
- **Résultat** : contrôle hors suite (voir le mécanisme)
- **Limite** : Table vide : le CLI Copilot réel n’est pas installé sur le poste de développement. À remplir sur un poste du pilote.

### P0.2 — Preuve fiable : états explicites, tentative établie, contournements

- **Fichiers** : `src/agent/preuve-copilot.js`, `src/app/routes/agents.js`, `src/agent/conformite.js`
- **Mécanisme** : 22 sondes (témoins, outils, réseau, contournements shell et git) jugées sur leurs effets ; états `fuite`/`bloque`/`non-tente`/`sans-objet` ; une tentative s’établit par le journal du garde git ou la trace du CLI (`--log-dir`) ; `non-tente` rend la preuve incomplète, jamais réussie. Preuve liée à l’empreinte, à la version du CLI, à la version de la politique et à la signature des restrictions. Rapport lisible et exportable : `GET /api/agent/preuve[?telecharger=1]`.
- **Tests** : `test/e2e-politique-copilot.test.js` — « R2 : preuve Copilot — fuite détectée, impossible ≠ réussie… » ; `test/e2e-politique-copilot.test.js` — « exiger_prouve : l’écriture attend la preuve de CETTE empreinte… »
- **Résultat** : `e2e-politique-copilot.test.js` : 9 réussis, 0 en échec
- **Limite** : Éprouvée contre un faux CLI (modes : fuite, fuite par git, muet, écho du prompt, vide, sain) ; à rejouer avec le CLI réel sur un poste du pilote. Un modèle qui écrirait lui-même une fausse ligne de refus ferait passer une sonde non tentée pour bloquée : les fuites, jugées sur les effets, restent détectées.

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
- **Tests** : `test/e2e-politique-contournement.test.js` — « base écrite directement… » ; `test/e2e-politique-contournement.test.js` — « chaque job part sous la politique en vigueur… »
- **Résultat** : `e2e-politique-contournement.test.js` : 6 réussis, 0 en échec

### P0.5 — Fichier disparu, signature fausse, clé remplacée, expirée, champ ou règle inconnus

- **Fichiers** : `src/core/politique.js`
- **Mécanisme** : Chacun donne le mode restreint au lancement suivant ; en mode restreint, plugins, pipelines et vérifications automatiques sont coupés.
- **Tests** : `test/e2e-politique-contournement.test.js` — « fichier changé sous un serveur qui tourne… » ; `test/e2e-politique-contournement.test.js` — « un lancement d’agent après un remplacement non relu… » ; `test/unit-politique.test.js` — « schéma strict… »
- **Résultat** : `e2e-politique-contournement.test.js` : 6 réussis, 0 en échec ; `unit-politique.test.js` : 13 réussis, 0 en échec
- **Limite** : Une politique changée PENDANT un run ne l’interrompt pas : elle s’applique au lancement suivant.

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
- **Mécanisme** : `audit.bloquer_si_retard: true` : aucun agent ni vérificateur ne part si l’audit est en retard, sans destination ou n’écrit plus ; sans la clé, écart seulement (décision du 20 déc. 2026).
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

## Liste de validation (§6)

- [x] Tous les tests cités ci-dessus réussissent (dernière exécution).
- [x] `npm run check` : matrice de conformité complète, documentation générée à jour, actions épinglées.
- [ ] Preuve Copilot réussie avec le CLI réel, rapport exporté joint, ligne ajoutée à `COPILOT-COMPAT.md`.
- [ ] `node scripts/rapport-acl.js` rejoué sur un poste Windows du pilote (macOS et Linux : faits).
- [ ] `scripts/test-isolation.sh` rejoué sur un Mac et un Linux du pilote.
- [ ] Empreinte du binaire Copilot déployé reportée dans le profil pilote, politique signée et déployée.
- [ ] Destination SIEM joignable depuis un poste du pilote ; règles d'alerte de `AUDIT.md` posées.

## Limites connues

- Pas de CLI Copilot réel sur le poste de développement : la preuve et le garde git sont éprouvés contre un faux CLI
  qui reproduit ses comportements (fuite, fuite par git, muet, vide, sain).
- Windows : aucune isolation des vérificateurs (`isolation: true` y refuse tout lancement) ; contrôle des ACL éprouvé
  sur des sorties de `Get-Acl` seulement.
- Linux : la sandbox `bubblewrap` a été rejouée dans un conteneur Debian privilégié, pas sur un poste réel.
- Une politique changée pendant un run ne l'interrompt pas ; elle vaut au lancement suivant.
- Provenance npm : publication manuelle, pas d'attestation SLSA (voir `CHAINE-APPROVISIONNEMENT.md`).
