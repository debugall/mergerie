---
name: release
description: Prépare une nouvelle version de Mergerie — décide le numéro SemVer, met à jour CHANGELOG / package.json / documentation FR et EN / ROADMAP, lance les contrôles, puis prépare la fusion develop → main et le tag. À utiliser quand l'utilisateur demande de préparer, sortir ou publier une release.
---

# Préparer une release de Mergerie

Ce projet publie depuis `develop` vers `main`, avec un tag `vX.Y.Z`. Ce qui suit est la
procédure réelle du dépôt, pas une recette générique.

## Contraintes du projet à ne jamais enfreindre

- **Ne jamais pousser.** L'utilisateur pousse lui-même, y compris `main` et le tag.
- **Étiquette de version signée** (`git tag -s`, jamais `-a`) et commits signés par la clé SSH du dépôt
  (`commit.gpgsign`, réglé en local : rien à ajouter à la commande). Si la signature échoue, s'arrêter et le dire —
  ne jamais contourner par `--no-gpg-sign` ni par une étiquette non signée.
- **Commits signés DCO** : toujours `git commit -s`. Message **d'une seule ligne, en anglais**,
  sans `Co-Authored-By`.
- **GitLab `gitlab.com/amady/mergerie` est la source de vérité** (remote `origin`).
  **GitHub `github.com/debugall/mergerie` est un miroir** (remote `github`) : on n'y merge jamais.
- **Pas de CI GitLab** — ne pas proposer d'en créer une. La CI vit sur GitHub Actions
  (`.github/workflows/ci.yml`), déclenchée sur `main` et sur les pull requests.
- Le port **4319** est l'instance réelle de l'utilisateur : ne jamais la démarrer, l'arrêter ni
  y écrire. La démo tourne sur un autre port, avec `MERGERIE_DATA_DIR=data-demo`.

## 0. Établir l'état des lieux

```bash
git branch -vv                       # où en sont develop et main
git log --oneline main..develop | wc -l
grep -n '"version"' package.json
git tag | tail -3
```

Lire la section `## [Unreleased]` de `CHANGELOG.md` : c'est le contenu de la release.

## 1. Choisir le numéro (SemVer)

Se décider **d'après le contenu de `[Unreleased]`**, pas d'après l'ampleur ressentie :

- **Majeur** — une entrée décrit un changement qui casse l'existant : configuration à refaire,
  donnée à migrer, comportement retiré.
- **Mineur** — de nouvelles capacités additives (le cas courant ici : un onglet, une forge,
  un mode de session).
- **Correctif** — uniquement des entrées `Fixed`.

Annoncer le numéro retenu **et sa raison** avant de modifier quoi que ce soit.

## 2. Documentation — le point qui se périme en silence

L'anglais et le français sont **deux jeux de fichiers distincts** : rien ne les synchronise, et
c'est le français qui prend du retard. Passer les quatre, dans cet ordre :

| Fichier | Ce qu'il faut y vérifier |
|---|---|
| `CHANGELOG.md` | chaque nouveauté du cycle y a bien une entrée, **écrite pour qui utilise l'outil** — **courte** : le titre en gras, puis une ou deux phrases ; le détail va dans le guide |
| `README.md` / `README.fr.md` | la liste des onglets et le paragraphe transversal décrivent la version qui sort |
| `docs/guide.fr.md` | le détail par onglet — c'est le fichier le plus long et le plus oublié |
| `PLAN.md` | l'architecture, si des modules ou des mécanismes ont bougé |
| `ROADMAP.md` | retirer ou marquer ✅ ce qui vient d'être livré |

Méthode fiable : reprendre `[Unreleased]` **entrée par entrée** et chercher chaque
fonctionnalité dans le guide FR (`grep -i`). Une entrée absente du guide est une section à
écrire. Guetter aussi les passages devenus **faux** — une phrase qui décrit l'ancien
comportement fait plus de dégâts qu'une absence.

## 3. Basculer le CHANGELOG

Dans `CHANGELOG.md` :

1. Insérer `## [X.Y.Z] - AAAA-MM-JJ` juste sous `## [Unreleased]`, en laissant `[Unreleased]`
   **vide** au-dessus (le contenu existant devient celui de la version).
2. En bas du fichier, mettre à jour les liens :
   ```
   [Unreleased]: https://github.com/debugall/mergerie/compare/vX.Y.Z...HEAD
   [X.Y.Z]: https://github.com/debugall/mergerie/compare/v<précédente>...vX.Y.Z
   ```
3. **Version MAJEURE** (X.0.0) : la majeure précédente part en archive. Déplacer ses sections
   `## [N.y.z]` et leurs liens de bas de fichier dans `docs/changelog/CHANGELOG-N.x.md` (même forme
   que les archives existantes), et ajouter ce fichier à la phrase « Older versions are archived… »
   de l'en-tête. `CHANGELOG.md` ne garde que `[Unreleased]` et la majeure en cours. Le site
   (`mergerie_site/build.js`, `lireChangelog`) relit les archives tout seul : rien à y changer.

## 4. Version du paquet

```bash
npm version X.Y.Z --no-git-tag-version    # met à jour package.json ET package-lock.json
```

Le flag est indispensable : `npm version` créerait sinon un commit et un tag non signés DCO.

## 5. Contrôles

```bash
npm run check     # garde-fous front + parité i18n
npm test          # SEULEMENT si du code n'est pas encore passé par la CI (voir ci-dessous)
scripts/test-plugins.sh   # les plugins voisins : ils n'ont pas de CI, c'est leur seul filet
```

**La suite complète, c'est la CI qui la juge.** Si le dernier commit de code de `develop` est poussé et vert sur
GitHub Actions (`gh run list -R debugall/mergerie --workflow ci.yml --limit 3`), on s'appuie sur ce résultat : le
runner à 2 cœurs est plus strict que le poste, et la suite locale coûte 30 minutes pour ne rien apprendre de plus.
On ne relance `npm test` en local que si du code a changé depuis ce commit vert — un numéro de version, le
CHANGELOG ou de la documentation n'en sont pas. Dire dans le compte rendu sur quel commit la CI était verte.

`scripts/test-plugins.sh` lance, pour chaque dossier voisin qui porte un `plugin.json` (liste affichée au début),
`npm test` puis `npm run test:e2e` contre CE Mergerie, et échoue sur une mise de côté dont la raison n'est pas
acceptée. À lancer sur un poste **sans** politique de sécurité système (sous politique, les plugins sont coupés).
Obligatoire avant toute release qui touche `sdk/` ou une primitive du `ctx`, et avant de publier le SDK.

Puis un passage **réel** en mode démo — c'est ce qui attrape ce que les tests ne voient pas
(un rendu cassé, une clé i18n manquante à l'écran, une donnée de seed incohérente) :

```bash
node scripts/demo-seed.js
MERGERIE_DEMO=1 MERGERIE_DATA_DIR=data-demo COPILOT_DRY_RUN=1 PORT=<port libre> node src/server.js
```

Ouvrir **les dix onglets**, vérifier l'absence d'erreur console, et regarder les écrans
touchés par la release. Ne jamais lancer la démo sans `MERGERIE_DATA_DIR=data-demo` : elle
écrirait dans les données réelles.

Commiter le tout en une fois : `git commit -s -m "Prepare release X.Y.Z"`.

## 6. Fusion et tag — puis s'arrêter

```bash
git checkout main
git merge --no-ff develop -m "Release X.Y.Z"
git tag -s vX.Y.Z -m "X.Y.Z"          # SIGNÉE (clé SSH du mainteneur) : la publication refuse une étiquette qui ne l'est pas
git verify-tag vX.Y.Z                 # doit répondre « Good "git" signature »
git checkout develop
```

**S'arrêter là.** Annoncer à l'utilisateur ce qui lui reste à faire :

```bash
git push origin main --follow-tags     # GitLab ; le miroir GitHub suit
# npm : l'étiquette arrivée sur GitHub lance .github/workflows/publish.yml — approuver le job (environnement `npm`),
#       il publie avec attestation de provenance. Secours sans attestation, si Actions est en panne :
#       git checkout main && sh scripts/publish-npm.sh --publish   (npm login avant)
cd ../mergerie_site && npm run deploy                        # le site relit version, changelog et guides
```

Le script de publication refuse tout seul hors de `main`, d'un arbre propre ou d'un HEAD non
tagué, et répète `npx mergerie demo` depuis un dossier vide avant de publier.

**Version présentée à l'homologation (mode administré)** — seulement si l'utilisateur le demande : ce n'est pas une
étape des versions ordinaires. Suivre `docs/admin/CHAINE-APPROVISIONNEMENT.md` § *Une version présentée à
l'homologation* : `node scripts/homologation.js --executer` sur le commit de `main`, les cinq preuves externes
(`--consigner`, produites par l'utilisateur sur les postes du pilote), commit du seul dossier d'homologation, étiquette
**signée** (`git tag -s`, pas `-a`), puis `node scripts/homologation.js --exiger` — qui doit réussir avant toute
publication. Ne jamais consigner une preuve qu'on n'a pas vue produite.

## 7. Notes de release

Proposer un texte tiré de la section `[X.Y.Z]` du CHANGELOG — trois à cinq points, les
nouveautés visibles d'abord, les correctifs ensuite. Elles se publient sur GitLab
(*Releases*) et, si l'utilisateur le souhaite, sur GitHub.

## Rendre compte honnêtement

À la fin, dire **ce qui a été vérifié et comment** : ce que couvrent les tests, ce qui n'a été
regardé qu'à l'écran, et ce qui n'a pas pu l'être. Ne jamais présenter un fichier de
documentation comme relu s'il ne l'a été qu'en diagonale.
