# Poste perdu ou compromis

Ce qui donne accès à quelque chose depuis un poste Mergerie : les **jetons** (forges, Jira, Confluence, plugins), les
**variables d'environnement** des agents et des vérificateurs (clés d'API, `NPM_TOKEN`…), le
**coffre** qui les chiffre, le **secret des agents** (`<données>/.protocol-secret`) et le **jeton local**
(`<données>/local-token`). Le travail (reviews, notes, sessions) n'en donne aucun.

## 1. Révoquer, d'abord

Effacer sur le poste n'empêche pas une copie déjà faite de servir. **Révoquez sur chaque forge** les jetons de
l'utilisateur :

- GitLab : *Preferences → Access tokens* (`/-/user_settings/personal_access_tokens`), ou un administrateur via l'API ;
- GitHub : *Settings → Developer settings → Personal access tokens* ; une organisation peut révoquer l'accès des
  jetons de ses membres ;
- Atlassian : `https://id.atlassian.com/manage-profile/security/api-tokens`.

Le journal d'audit (`poste.oubli`, `jeton.rejete`, `reseau.connexion`) aide à dater ce qui s'est passé.

## 2. Oublier ce poste

Poste encore accessible : **Réglages → Sécurité → Oublier ce poste**, ou en ligne de commande :

```bash
mergerie secrets purge                               # demande la phrase
mergerie secrets purge --phrase "oublier ce poste"   # sans question (script de la DSI)
```

Serveur lancé, la commande passe par lui ; arrêté, elle efface hors ligne. Effacés : jetons du cœur et des plugins,
variables d'agent et de vérificateur (leurs noms sont listés : changez ces secrets là où ils ont été créés), coffre et 2FA, cache des droits des jetons, secret des agents ; le jeton local est renouvelé. Refusé pendant un job.
La liste des jetons à révoquer s'affiche, avec leurs liens. L'événement `poste.oubli` est audité.

## 3. Le dépôt de données partagé

Il ne contient pas de jetons (voir `partage.secrets`). Si un poste compromis y a écrit, l'historique se relit
(`partage.signature` exige des commits signés à partir d'un commit donné) ; `scripts/purge-historique.js` retire un
fichier de tout l'historique.

## 4. Sauvegardes

Sous une politique, une sauvegarde ne contient pas les jetons en clair. Sans politique, elle les contient : traitez
une archive perdue comme un poste perdu.
