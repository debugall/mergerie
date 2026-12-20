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

## Un jeton révoqué

La forge répond 401. Sous une politique, Mergerie met ce jeton en pause (1 min, doublée jusqu'à 1 h) au lieu de le
rejouer, et le bandeau le dit. Saisir un nouveau jeton lève la pause aussitôt.

## Voir aussi

`docs/admin/COMPROMISSION.md` : poste perdu, compromis, départ d'un collaborateur.
