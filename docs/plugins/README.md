# Les plugins de Mergerie — en 5 minutes

> English version: [en/README.md](./en/README.md)

Un **plugin** est un dossier avec un `plugin.json` et un `index.js` qui exporte `activate(ctx)` et
`deactivate()`. Il ajoute à Mergerie ce que le cœur ne fait pas — un onglet, des actions sur les
merge requests, une tâche de fond, une intégration — **sans toucher au code du cœur** : tout ce qu'il
peut faire passe par le `ctx`, une liste fermée de primitives (réglages, secrets, tables, routes,
tâches, événements, écran…). Un plugin embarqué dans le dépôt (`plugins/hello`)
et un plugin que vous installez chez vous ont **exactement les mêmes droits**.

> **Un abonné ne doit pas attendre.** Le bus appelle les abonnés d'un événement l'un après l'autre et en attend chacun (30 s au plus) : un travail long — un processus, un navigateur, un appel réseau lent — se met en file et **rend la main**, son issue va dans le journal du plugin.

## Installer `hello`, l'activer, modifier un réglage

`hello` est livré avec Mergerie, désactivé d'office. Il journalise chaque événement du cœur
qu'il reçoit et expose un réglage.

1. Ouvrez **Réglages → Plugins**. La liste montre chaque plugin : version, état, permissions,
   dépendances, événements écoutés et émis.
2. Sur **Hello**, cliquez **Activer**. La page se recharge — Mergerie ne redémarre pas — et un onglet
   **Hello** apparaît dans la barre (replié d'office : Réglages → Général → Menus pour l'afficher).
3. Toujours dans Réglages → Plugins, le formulaire de Hello (généré depuis son `settingsSchema`)
   porte un champ **Salutation**. Changez-le, **Enregistrer** : `GET /api/plugins/hello/ping` répond
   avec la nouvelle valeur, et l'onglet l'affiche.
4. Lancez une session, une review, une vérification : l'onglet Hello liste les événements reçus
   (`session.finished`, `review.completed`…), avec leur payload et sa version.
5. **Désactiver** retire l'onglet, les routes, les abonnements et la tâche de fond ; les données du
   plugin (sa table, son réglage) restent. **Activer** les retrouve.

## Installer un plugin tiers

Trois voies, aucune ne redémarre Mergerie :

- **Un dossier déposé** dans `<dataDir>/plugins/<nom>/` (par défaut `~/.mergerie/data/plugins/`),
  puis **Rescanner** dans Réglages → Plugins.
- **« Installer un plugin » → dossier local** : le manifeste est vérifié, le dossier copié.
- **« Installer un plugin » → adresse git** : clone sans shell (branche ou tag optionnels), manifeste
  vérifié avant la copie.

Un plugin tiers est **désactivé** après installation, tourne dans **son propre worker** (un plugin qui
plante ne tue jamais le serveur), et ses permissions s'affichent avant qu'on l'active — `exec`
(lancer des programmes) déclenche un avertissement explicite. **Désinstaller** supprime le dossier et
propose de garder ou de supprimer ses données. Il n'y a ni registre central ni téléchargement
automatique.

**Mettre à jour** : installé depuis git (ou depuis un dossier), un plugin garde son adresse d'installation, et le bouton **« Mettre à jour »** de sa carte la rejoue — il clone
d'abord (un échec réseau laisse le plugin intact), puis le désactive, remplace son dossier et le réactive s'il l'était. Ses données, ses réglages et ses secrets ne bougent pas ; les
migrations de tables en attente se jouent à l'activation. Augmentez `version` dans `plugin.json` avant de publier, c'est ce que l'écran affiche (`1.0.0 → 1.0.1`). Un plugin installé
avant que l'adresse soit gardée n'a pas le bouton : l'installer une fois de plus depuis git suffit. Un plugin embarqué se met à jour avec Mergerie.

## Tester un plugin

Pas de CI pour les plugins : leurs tests se lancent à la main, après chaque modification du plugin, du
SDK ou d'une primitive du `ctx`, sur un poste **sans** politique de sécurité système (sous politique, les
plugins sont coupés).

1. Dans Mergerie : `npm ci`, **puis** `npx playwright install chromium` (dans cet ordre).
2. Dans le plugin : lier le SDK local (`npm link` dans `sdk/`, puis `npm link @mergerie/plugin-sdk`), ou
   garder la version publiée pour tester comme un utilisateur.
3. `MERGERIE_DIR=<Mergerie> npm test`, puis `MERGERIE_DIR=<Mergerie> npm run test:e2e`.
4. Vérifier `# skipped 0` : sans `MERGERIE_DIR`, les e2e se mettent de côté et un `fail 0` ne prouve rien ;
   avec `MERGERIE_E2E_REQUIRED=1`, ils échouent à la place.

Depuis Mergerie, `scripts/test-plugins.sh` fait tout cela pour chaque dossier voisin qui porte un
`plugin.json`, et échoue sur une mise de côté dont la raison n'est pas acceptée.

## Lire ensuite

| Page | Pour |
|---|---|
| [GETTING-STARTED.md](./GETTING-STARTED.md) | créer son premier plugin avec le générateur, le tester sans Mergerie, l'installer |
| [API.md](./API.md) | la référence du `ctx`, primitive par primitive, avec permission, signature, erreurs |
| [EVENTS.md](./EVENTS.md) | chaque événement, quand il est émis, son payload et sa version |
| [UI.md](./UI.md) | ce qu'un plugin ajoute à l'écran et le kit `window.mergerie` |
| [DATA.md](./DATA.md) | tables, préfixe, migrations, classement P/L/C, rétention |
| [SECURITY.md](./SECURITY.md) | le modèle de confiance, ce qu'un plugin ne peut pas faire |
| [PUBLISHING.md](./PUBLISHING.md) | nommer, documenter, publier (licence AGPL), être listé |
| [MIGRATION.md](./MIGRATION.md) | comment l'`apiVersion` évolue, et ce que le cœur garantit |
| [COMMUNITY.md](./COMMUNITY.md) | plugins embarqués, installer un plugin tiers |
