# Données partagées : le catalogue

Ce que le dépôt de données partagé peut porter, par catégorie : ce que la politique ouvre ou ferme avec `partage.categories` (voir `POLITIQUE.md`, *Dépôt partagé*). Généré depuis `src/data/categories.js` ; un test vérifie qu’aucune table partagée n’y manque.

| Catégorie | Contenu | Sensibilité | Requiert | Rétention | Tables |
|---|---|---|---|---|---|
| `reglages` | réglages d’équipe (forges, modèles, cadences ; jamais un jeton) | autorisée | — | tant que l’équipe existe | `config` |
| `groupes` | groupes de dépôts | autorisée | — | tant que le groupe sert | `repo_group` |
| `mrs` | état de traitement des merge requests (statut, contexte saisi) | autorisée | — | durée de vie de la MR | `mr` |
| `reviews` | rapports de review et leurs versions (extraits de code cités) | autorisée | `mrs` | `retention.categories.reviews` (échéance possible) | `review`, `review_version`, `convergence_run` |
| `regles` | instructions de review par dépôt ou groupe | autorisée | `groupes` | tant que la règle sert | `review_rule` |
| `verificateurs` | vérificateurs (commandes) et verdicts avec extrait de journal | autorisée | `groupes` | `retention.categories.verificateurs` (échéance possible) | `verifier`, `verification` |
| `lots` | lots de livraison | autorisée | `mrs` | tant que le lot sert | `lot` |
| `agents` | profils d’agents et connaissances (cartes de domaine) | autorisée | — | versions conservées | `agent`, `agent_knowledge` |
| `sessions` | sessions cochées « partager » : prompts, sorties d’agents, pièces jointes | **sensible** | — | `retention.categories.sessions` (échéance possible) | `task`, `question`, `local_task`, `agent_pass`, `piece_jointe` |
| `specs` | spécifications de tickets | autorisée | `sessions` | versions conservées (échéance possible) | `ticket_spec`, `ticket_spec_version` |
| `notes` | pages de notes cochées « partager » | autorisée | — | tant que la page existe | `note_page` |
| `todos` | todos partagées | autorisée | — | tant que la todo existe | `todo` |
| `pipelines` | définitions de pipelines partagées | autorisée | — | tant que le pipeline existe | `pipeline` |
| `chantiers` | chantiers partagés et leurs décisions | autorisée | — | tant que le chantier existe | `workspace`, `workspace_decision` |
| `chantier-fichiers` | fichiers de chantier cochés « partager » : documents déposés, binaire compris | **sensible** | `chantiers` | tant que le fichier existe | `workspace_file` |

- **Sensible** : jamais entraînée par une autre catégorie ; il faut la nommer.
- **Échéance possible** : `retention.categories` sait retirer ces éléments de la base d’un poste (rétention locale).
- Ce qui n’est dans aucune catégorie ne part jamais : réglages de poste, jetons et secrets (seuls les noms des variables voyagent), dépôts suivis, journaux.
