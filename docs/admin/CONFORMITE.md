# Matrice de conformité de la politique

> Généré par `node scripts/conformite-politique.js` — ne pas éditer à la main. `npm run check:docs` échoue si une
> clé du schéma n'a pas son application et son test, ou si un fichier cité ne la porte plus.

Chaque clé ne joue que si elle est posée ; sans politique, rien ne change. « Métadonnée » : ne protège rien.

| Clé | État | Effet | Appliquée par | Prouvée par |
|---|---|---|---|---|
| `version` | métadonnée | identifie la politique : état, audit, preuve Copilot (une nouvelle version redemande la preuve) | `src/core/politique.js`, `src/agent/conformite.js` | `test/unit-politique.test.js`, `test/e2e-politique-copilot.test.js` |
| `organisation` | métadonnée | informative, n’impose rien | `src/core/politique.js` | `test/unit-politique.test.js` |
| `emise_le` | métadonnée | informative, n’impose rien | `src/core/politique.js` | `test/unit-politique.test.js` |
| `expire_le` | appliquée | expirée : mode restreint ; alerte à J-14 | `src/core/politique.js` | `test/unit-politique.test.js` |
| `agents.mode` | appliquée | `secure` : mode sécurisé imposé (superposé à la lecture, refusé à l’écriture) | `src/core/politique.js` | `test/unit-politique.test.js`, `test/e2e-politique-copilot.test.js` |
| `agents.backends_autorises` | appliquée | backend hors liste refusé au lancement, sans bascule | `src/agent/conformite.js` | `test/e2e-politique-copilot.test.js` |
| `agents.versions_min` | appliquée | version du binaire contrôlée au lancement | `src/agent/conformite.js` | `test/e2e-politique-copilot.test.js` |
| `agents.binaires` | appliquée | empreinte SHA-256 (et chemin) du binaire exigée | `src/agent/conformite.js` | `test/e2e-politique-copilot.test.js` |
| `agents.args_interdits` | appliquée | options interdites refusées à l’écriture et au lancement | `src/core/politique.js`, `src/agent/conformite.js` | `test/e2e-politique-copilot.test.js` |
| `agents.args_autorises` | appliquée | liste blanche des options de l’agent | `src/agent/conformite.js` | `test/e2e-politique-copilot.test.js` |
| `agents.commandes_autorisees` | appliquée | liste blanche des commandes de l’agent en écriture et des profils | `src/agent/policy.js` | `test/e2e-politique-copilot.test.js` |
| `agents.copilot` | appliquée | identité du compte (`cli`, `jeton`), preuve exigée pour écrire (`exiger_prouve`) | `src/agent/conformite.js`, `src/agent/preuve-copilot.js` | `test/e2e-politique-copilot.test.js` |
| `plugins.actifs` | appliquée | seul `true` autorise les plugins : sinon aucun découvert, activé, appelé | `src/core/politique.js`, `src/app/routes/plugins.js` | `test/e2e-politique-plugins.test.js` |
| `verificateurs.automatiques` | appliquée | `false` : aucune vérification partie seule (MR, périmée, pipeline) | `src/core/politique.js`, `src/app/lib/decouverte.js` | `test/e2e-politique-verificateurs.test.js` |
| `verificateurs.commandes_autorisees` | appliquée | commandes des vérificateurs par empreinte publiée | `src/verify/politique-verif.js` | `test/e2e-politique-verificateurs.test.js` |
| `verificateurs.home_jetable` | appliquée | HOME vide et jetable, même lancé à la main | `src/verify/politique-verif.js` | `test/e2e-politique-verificateurs.test.js` |
| `verificateurs.home_fichiers` | appliquée | fichiers copiés en lecture seule dans le HOME jetable | `src/verify/politique-verif.js` | `test/e2e-politique-verificateurs.test.js` |
| `verificateurs.home_caches` | appliquée | caches propres aux vérificateurs, liés dans le HOME jetable | `src/verify/politique-verif.js` | `test/e2e-politique-verificateurs.test.js` |
| `verificateurs.isolation` | appliquée | chaque commande en bac à sable (macOS, Linux) ; impossible : refus, jamais de repli | `src/verify/politique-verif.js`, `src/verify/isolation.js` | `test/e2e-politique-isolation.test.js` |
| `verificateurs.lecture_interdite` | appliquée | chemins ajoutés aux secrets illisibles du bac à sable | `src/verify/isolation.js` | `test/e2e-politique-isolation.test.js` |
| `verificateurs.reseau_autorise` | appliquée | seuls ces hôtes, par un proxy par exécution | `src/verify/verifyrun.js` | `test/e2e-politique-isolation.test.js` |
| `verificateurs.docker` | appliquée | moteur de conteneurs permis (tous, ou les vérificateurs listés) — écart déclaré `docker-autorise:<vérificateur>` | `src/verify/isolation.js`, `src/agent/etat-conformite.js` | `test/e2e-politique-isolation.test.js` |
| `verificateurs.limites` | appliquée | mémoire, processus, taille de fichier, sortie | `src/verify/limites.js` | `test/e2e-politique-isolation.test.js` |
| `verificateurs.variables` | appliquée | variables sensibles (nom ou valeur) refusées ; exception par vérificateur lancé à la main, jamais en automatique ; fichiers à secret du HOME jetable non recopiés sauf déclarés | `src/verify/politique-verif.js`, `src/jobs/verifications.js`, `src/verify/verifyrun.js` | `test/e2e-politique-verificateurs.test.js` |
| `verificateurs.ports_locaux` | appliquée | liste blanche des ports de la boucle locale (processus enfants compris) ; absente : boucle ouverte, moteurs de conteneurs fermés ; inventaire dans l’état de conformité | `src/verify/isolation.js`, `src/agent/etat-conformite.js` | `test/e2e-politique-isolation.test.js` |
| `pipelines.actifs` | appliquée | `false` : aucun pipeline créé, importé, lancé ni avancé, API comprise ; arrêter reste permis | `src/core/politique.js`, `src/app/routes/pipelines.js`, `src/jobs/pipeline/moteur.js` | `test/unit-politique.test.js`, `test/e2e-politique-plugins.test.js` |
| `partage.actif` | appliquée | `false` : aucune synchronisation du dépôt partagé | `src/data/datasync.js` | `test/e2e-politique.test.js` |
| `partage.categories` | appliquée | seules ces catégories partent et arrivent | `src/data/categories.js` | `test/e2e-partage-politique.test.js` |
| `partage.depot_impose` | appliquée | synchronisation seulement vers ce dépôt | `src/data/datasync.js` | `test/e2e-partage-politique.test.js` |
| `partage.secrets` | appliquée | tout élément porteur d’un secret retenu, dans les deux sens | `src/data/partage-filtre.js` | `test/e2e-partage-politique.test.js` |
| `partage.motifs` | appliquée | motifs propres à l’organisation, retenus comme des secrets | `src/data/partage-filtre.js` | `test/e2e-partage-politique.test.js` |
| `partage.tracer_poste` | appliquée | identifiant opaque du poste sur chaque commit | `src/data/partage-garde.js` | `test/e2e-partage-politique.test.js` |
| `partage.branche_protegee` | appliquée | branche protégée vérifiée auprès de la forge | `src/data/partage-branche.js` | `test/e2e-partage-politique.test.js` |
| `partage.signature` | appliquée | commits signés SSH exigés à partir d’un commit | `src/data/partage-garde.js` | `test/e2e-partage-politique.test.js` |
| `reseau.exposition` | appliquée | `false` : refus de démarrer exposé ; 503 si la politique arrive après | `src/app/middleware/origine.js` | `test/e2e-reseau-politique.test.js` |
| `reseau.port` | appliquée | port imposé à l’instance réelle | `src/agent/etat-conformite.js` | `test/e2e-reseau-politique.test.js` |
| `reseau.rotation_jeton_minutes` | appliquée | rotation du jeton local, grâce de 10 min | `src/core/jetonlocal.js` | `test/e2e-reseau-politique.test.js` |
| `reseau.debit` | appliquée | écritures et lancements par minute, flux SSE ouverts | `src/app/middleware/debit.js` | `test/e2e-reseau-politique.test.js` |
| `reseau.connexions` | appliquée | `signaler` (écart) ou `refuser` (avant connexion) un hôte hors liste | `src/core/sortie.js` | `test/e2e-reseau-politique.test.js` |
| `audit.obligatoire` | appliquée | audit local toujours actif ; sans destination : écart `audit-sans-destination` (jamais un blocage) | `src/data/audit.js`, `src/agent/etat-conformite.js` | `test/e2e-audit.test.js` |
| `audit.retard_max_minutes` | appliquée | SIEM muet au-delà de ce délai : écart `audit-en-retard` (jamais un blocage) | `src/data/audit-envoi.js` | `test/e2e-audit.test.js` |
| `audit.destination` | appliquée | journal d’audit chaîné, expédié au SIEM ; poste muet = écart | `src/data/audit.js`, `src/data/audit-envoi.js` | `test/e2e-audit.test.js` |
| `audit.retention_jours` | appliquée | rétention du journal local | `src/data/audit.js` | `test/e2e-audit.test.js` |
| `audit.entete` | appliquée | en-tête d’authentification HTTPS du SIEM | `src/data/audit-envoi.js` | `test/e2e-audit.test.js` |
| `audit.ca` | appliquée | autorité de certification du SIEM | `src/data/audit-envoi.js` | `test/e2e-audit.test.js` |
| `retention.historique_jours` | appliquée | rétention de l’historique imposée | `src/core/politique.js` | `test/unit-politique.test.js` |
| `retention.mr_jours` | appliquée | rétention des MR fermées imposée | `src/core/politique.js` | `test/unit-politique.test.js` |
| `retention.categories` | appliquée | rétention par catégorie sur ce poste | `src/data/retention-partage.js` | `test/e2e-partage-politique.test.js` |
| `secrets.coffre_obligatoire` | appliquée | aucune intégration sans coffre ; écarts `coffre-absent`, `coffre-verrouille` | `src/data/coffre.js` | `test/e2e-secrets-politique.test.js` |
| `secrets.expiration_obligatoire` | appliquée | nouveau jeton de forge sans date refusé à la saisie | `src/data/jetons.js` | `test/e2e-secrets-politique.test.js` |
| `mises_a_jour.autorisees` | appliquée | `false` : installation de plugin depuis git et mise à jour de plugin refusées (Mergerie ne se met jamais à jour seul) | `src/app/routes/plugins.js` | `test/e2e-politique-plugins.test.js` |
| `forges.hotes_autorises` | appliquée | nouvelle URL hors liste refusée ; connexions contrôlées (`reseau.connexions`) | `src/core/sortie.js`, `src/core/politique.js` | `test/e2e-reseau-politique.test.js` |

## Les contournements fermés

| Chemin | Ce qui le ferme | Appliqué par | Prouvé par |
|---|---|---|---|
| Un job mis en file AVANT un changement de politique | chaque contrôle d’agent se fait au lancement réel (`argvSelonMode`, `controlerArgvFinal`), jamais à la mise en file : le job est jugé par la politique du moment où il part | `src/agent/policy.js`, `src/agent/copilot.js`, `src/agent/session.js` | `test/e2e-politique-copilot.test.js` |
| Une politique retirée d’un poste administré | la clé publique reste dans le dossier système : mode restreint, raison `absente` | `src/core/politique.js` | `test/unit-politique.test.js` |
| Les routes de l’API, appelées sans l’écran | mode restreint : toute écriture refusée ; plugins et pipelines coupés : 403 avant le handler | `src/app/routes/plugins.js`, `src/app/routes/pipelines.js` | `test/e2e-politique.test.js`, `test/e2e-politique-plugins.test.js` |
| Un profil d’agent venu de la synchronisation | approuvé sur le poste avant de tourner ; outils trop larges refusés à l’enregistrement et marqués non conformes | `src/agent/profile/modele.js` | `test/e2e-politique-agents.test.js` |
| L’import du dépôt partagé | catégories fermées ni lues ni écrites ; un élément porteur de secret n’entre pas | `src/data/partage-filtre.js` | `test/e2e-partage-politique.test.js` |
| Un pipeline importé ou lancé par l’API | `pipelines.actifs: false` refuse import, lancement, rejeu ; le moteur gèle les lancements ouverts | `src/jobs/pipeline/moteur.js` | `test/e2e-politique-plugins.test.js` |
| Une option large glissée dans `COPILOT_ARGS`, un profil ou une reprise | refusée, jamais retirée en silence ; l’argv final est relu juste avant le lancement | `src/agent/conformite.js` | `test/e2e-politique-copilot.test.js` |
