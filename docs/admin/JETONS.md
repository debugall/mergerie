# Jetons : les créer au plus juste

Mergerie parle aux forges, à Jira et à Confluence avec les jetons de chaque utilisateur. Un jeton ne donne jamais plus
que le compte qui l'a créé — mais il peut donner **moins**, et c'est ce qu'il faut viser.

## Ce dont Mergerie a besoin

| Forge | Droits | Pourquoi |
|---|---|---|
| GitLab | `api` (ou `read_api` pour une lecture seule), `read_repository`, `write_repository` | lire les MR, commenter, approuver ; cloner ; pousser les branches de session |
| GitHub (classique) | `repo`, `read:org` | dépôts privés, commentaires, PR ; appartenance à l'organisation |
| GitHub (fin) | *Contents*, *Pull requests*, *Issues* (lecture/écriture), *Metadata* (lecture), sur les seuls dépôts utiles | idem, limité à ces dépôts |
| Jira / Confluence | jeton d'API Atlassian | Atlassian n'a pas de droits par jeton : il vaut le compte |

Tout le reste — `sudo`, `admin_mode`, `admin:org`, `delete_repo`, `write:packages`… — est **au-delà du besoin**.
Sous une politique, Mergerie le lit sur la forge et le signale (écart `jeton-droits-excessifs:<forge>`), sans couper.

## Expiration

Donnez une date à chaque jeton : 90 jours est un bon compromis. Sous une politique, Mergerie prévient **14 jours
avant** (bandeau, écart `jeton-expire-bientot:<forge>`). Pour renouveler : créer le nouveau jeton, l'enregistrer dans
Réglages, puis révoquer l'ancien sur la forge — dans cet ordre, rien ne s'interrompt.

Avec `secrets.expiration_obligatoire: true`, un **nouveau** jeton sans date est refusé à la saisie.

## Où les jetons vivent

Dans la base du poste (`local_config`), en clair — ou, avec le coffre (Réglages → Sécurité), chiffrés par un mot de
passe maître demandé à chaque lancement. `secrets.coffre_obligatoire: true` l'impose. Ils ne partent jamais dans le
dépôt de données partagé, ni dans la sauvegarde sous une politique, ni dans l'environnement d'un agent ou d'un
vérificateur, ni dans un message d'erreur.

## Les identifiants des vérificateurs

Un vérificateur exécute le code d'une branche : tout ce qu'on lui donne, ce code peut le lire. Sous une politique,
ses variables sensibles et les fichiers à secret de son HOME jetable sont refusés par défaut
(`verificateurs.variables`, voir `POLITIQUE.md`). Quand un projet en a besoin (registre privé), la DSI déclare
l'exception pour ce vérificateur, et l'identifiant doit être :
- **dédié** aux vérificateurs — jamais le jeton d'un développeur ;
- **minimal** — lecture seule du registre, aucun droit d'écriture ni de publication ;
- **à expiration** courte, renouvelé, et révoqué au moindre doute (`COMPROMISSION.md`).
Un run parti seul (automatique, pipeline, chaîne de validation) ne le reçoit jamais.

La politique borne ces exceptions dans le temps et dans l'espace :
- `verificateurs.variables.exceptions_expirent_le` : passé cette date, **aucune** exception ne vaut plus — le
  renouvellement du jeton et celui de l'exception vont ensemble. Des exceptions sans date sont un écart de conformité ;
- `verificateurs.variables.noms_autorises` : la liste blanche des noms de variables, sensibles ou non ;
- un fichier à secret déclaré (`fichiers_sensibles`, un `.npmrc` à `_authToken`) n'est recopié dans le HOME jetable
  que pour un run lancé à la main.
Les jetons du serveur lui-même (`MERGERIE_ACCESS_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`, `COPILOT_GITHUB_TOKEN`,
`GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN`) ne passent jamais à un vérificateur, même recopiés sous un autre nom.

## Un jeton révoqué

La forge répond 401. Sous une politique, Mergerie met ce jeton en pause (1 min, doublée jusqu'à 1 h) au lieu de le
rejouer, et le bandeau le dit. Saisir un nouveau jeton lève la pause aussitôt.

## Voir aussi

`docs/admin/COMPROMISSION.md` : poste perdu, compromis, départ d'un collaborateur.
