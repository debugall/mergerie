# Chaîne d'approvisionnement

Ce qu'une DSI peut vérifier d'une version de Mergerie avant de la déployer, et comment une faille d'une dépendance
est traitée.

## Ce qui accompagne chaque version

`node scripts/chaine-approvisionnement.js` (lancé par `scripts/publish-npm.sh` avant toute publication) écrit dans
`dist/chaine/<version>/`, à joindre à la release :

| Fichier | Contenu |
|---|---|
| `sbom.cdx.json` | la nomenclature CycloneDX 1.5 des dépendances de **production** (celles qui partent sur le poste), tirée du fichier de verrouillage |
| `rapport.json` | vulnérabilités connues (`npm audit`, base GitHub Advisory) avec leur correctif, dépendances qui exécutent un script à l'installation, archive publiée (nom, SHA-256, intégrité npm, nombre de fichiers), commit, étiquette, arbre propre ou non |
| `mergerie-<version>.tgz` | l'archive exacte envoyée au registre npm |
| `SHA256SUMS` | l'empreinte de chacun des fichiers ci-dessus |

Vérifier ce que le registre sert : `npm pack mergerie@<version>` puis `shasum -a 256` — l'empreinte doit être celle du
rapport. Le commit du rapport est celui de l'étiquette `v<version>` du dépôt.

**Ce qui est distribué est ce qui a été analysé.** Après la publication, `scripts/publish-npm.sh` lance
`node scripts/chaine-approvisionnement.js --verifier-publie` : l'intégrité que le registre annonce
(`npm view mergerie@<version> dist.integrity`) doit être celle de l'archive du rapport. Le résultat est écrit dans
`dist/chaine/<version>/publie.json` et joint à la release ; un écart interdit d'annoncer la version. La DSI peut
rejouer la même commande de son côté, depuis le dépôt à l'étiquette.

**Scripts d'installation.** Une seule dépendance de production en exécute un : `better-sqlite3`, qui télécharge son
binaire natif (ou le compile). Toute nouvelle entrée de cette liste est examinée avant la version.

## Ce que la CI contrôle à chaque poussée

Le job `chaine` de `.github/workflows/ci.yml` (la CI de référence est celle de GitHub) :
- produit le SBOM et le rapport, et **échoue sur une vulnérabilité élevée ou critique** d'une dépendance de production ;
- lance l'analyse statique `scripts/sast.sh` (Semgrep, règles JavaScript et Node, gravité ERROR), qui **échoue sur
  toute trouvaille nouvelle**. Une exception se pose sur la ligne (`// nosemgrep: <règle> -- raison`), jamais en
  silence. Deux règles fondées sur les seuls noms d'identifiants (`node_secret`, `node_password`) sont retirées ;
  les vrais secrets sont cherchés par `src/core/secrets-scan.js`.
Les actions GitHub sont épinglées par SHA de commit (une étiquette `@v4` est refusée par `npm run check:docs` — voir
ci-dessous), et le jeton du workflow ne sait que lire le dépôt. La CI tourne sur `main` (la branche publiée) et
`develop` à chaque poussée, et sur chaque demande de fusion : SBOM, audit et analyse statique portent donc sur le
commit même qu'on étiquette.

## Procédure de livraison et protection des branches

Revue RSSI du 20 déc. 2026 (P1.5, P1.6). Les réglages ci-dessous sont **de gouvernance** : ils se posent dans
l'interface de la forge, pas dans le code ; leur constat (capture ou export des réglages) est joint au dossier
d'homologation.

**Branches protégées** (GitLab, source de vérité, et GitHub, miroir) : `main`, `develop` et toute branche de livraison
(`managed`) :
- aucune poussée directe — fusion par demande seulement, poussée forcée et suppression interdites ;
- la CI (tests, `npm run check`, `check:docs`, job `chaine` : SBOM, audit, SAST) doit réussir avant la fusion ;
- une approbation exigée, **par un propriétaire du code** pour les fichiers de sécurité : `.gitlab/CODEOWNERS`
  (`@amady`) et `.github/CODEOWNERS` (`@debugall`, le miroir) couvrent `src/core/politique.js`, `src/core/jetonlocal.js`,
  `src/core/tlsnonsur.js`, `src/core/installation.js`, `src/app/middleware/jeton-local.js`, `src/agent/git-garde*.js`,
  `src/agent/conformite.js`, `src/agent/preuve-copilot.js`, `src/agent/policy.js`, `src/verify/isolation.js`,
  `src/verify/relais-reseau.js`, `src/data/audit*.js`, `docs/admin/`, `scripts/publish-npm.sh`,
  `scripts/chaine-approvisionnement.js`, `scripts/homologation.js`, `.github/workflows/`, `.github/allowed_signers`, `.github/CODEOWNERS`,
  `.gitlab/CODEOWNERS` (`npm run check:docs` échoue si les deux fichiers ou cette liste divergent). **Limite** : sur
  GitLab gratuit, l'approbation obligatoire des propriétaires du code est une fonction Premium — le fichier y est
  déclaratif ; elle s'applique sur GitHub (règle « Require review from Code Owners »). Avec un seul mainteneur,
  l'approbation reste la sienne : la séparation des rôles demande un second mainteneur.
- étiquettes `v*` protégées : seuls les mainteneurs nommés ci-dessous les créent.

**Qui publie** : le mainteneur du dépôt, seul détenteur du compte npm à double facteur. Toute autre personne propose,
ne publie pas.

**Une version ordinaire, dans l'ordre** :
1. `develop` → `main` par demande de fusion, CI verte, approbation.
2. Étiquette **signée** sur ce commit : `git tag -s v<version>` (signature SSH de git, clé du mainteneur). La clé
   publique est dans le dépôt, `.github/allowed_signers` ; la DSI vérifie hors ligne, sans se fier à une forge :
   `git -c gpg.ssh.allowedSignersFile=.github/allowed_signers verify-tag v<version>`. La publication refuse une
   étiquette non signée ou signée par une autre clé (`scripts/publish-npm.sh`, dans les deux jobs et à la main).
   **Depuis quand** : la version qui suit la 4.5.0. Les étiquettes jusqu'à `v4.5.0` comprise sont annotées mais
   **non signées**, comme tous les commits antérieurs au 25 déc. 2026 ; elles ne sont pas re-signées (ce serait
   déplacer des étiquettes publiées, ou réécrire l'historique). Les commits sont signés par la même clé depuis
   cette date.
3. L'étiquette poussée déclenche `.github/workflows/publish.yml` sur le miroir GitHub ; le mainteneur approuve le
   job (environnement `npm`). Deux jobs : `verify` (`scripts/publish-npm.sh --ci-verifier` : rapport de chaîne,
   essai réel de l'archive) puis `publish` (`--ci-publier` : publication de confiance avec attestation de
   provenance, puis relecture de l'intégrité servie par le registre).

**La publication, et ce qui la rend vérifiable.** npm n'atteste la provenance que d'une archive publiée depuis une
CI reconnue. Le workflow `publish.yml` publie par **publication de confiance** (OIDC) : npm échange le jeton du
workflow, **aucun jeton npm n'est stocké** — ni dans le dépôt, ni dans ses secrets, ni sur un poste — et le registre
attache l'attestation, qui nomme le dépôt, le workflow et le commit. Qui installe la vérifie par
`npm audit signatures` ; la fiche du paquet porte aussi `gitHead`. Avant d'envoyer, le script refuse une étiquette
qui n'est pas celle de la version, un commit hors de `main`, et une archive dont l'intégrité n'est pas celle de
l'archive essayée.

**Le droit de publier ne côtoie pas de code tiers.** `npm ci`, les contrôles et l'essai exécutent du code de
dépendances (scripts d'installation compris) : ils tournent dans le job `verify`, dont le jeton ne sait que lire le
dépôt. Le job `publish`, seul à porter `id-token: write`, part d'un clone neuf du commit étiqueté, n'installe rien,
n'exécute aucun script du paquet (`--ignore-scripts`), et refuse de publier si ce qu'il empaquette n'a pas, à
l'octet près, l'intégrité de l'archive que `verify` a essayée. L'archive ne peut donc contenir que ce que le commit
suit : un fichier écrit pendant l'installation ou les contrôles fait échouer la comparaison.

Réglé une fois, hors du dépôt :
- **GitHub** → Settings → Environments → `npm` : *Required reviewers* (le mainteneur), et *Deployment branches and
  tags* limité à `v*`. L'approbation remplace le code à usage unique de la publication manuelle.
- **npmjs.com** → le paquet → Settings → *Trusted publisher* : GitHub Actions, `debugall` / `mergerie`, workflow
  `publish.yml`, environnement `npm` ; puis *Require two-factor authentication and disallow tokens*. Une
  configuration neuve expire si elle ne publie pas dans les deux jours : la poser juste avant une version.
  Renommer le fichier ou l'environnement casse la publication (npm compare les noms à la lettre).

**Le secours** : `sh scripts/publish-npm.sh --publish`, depuis `main`, à la main, avec le code à usage unique —
quand GitHub Actions est indisponible. Une version publiée ainsi n'a **pas** d'attestation : le dire dans sa note.

**Une version présentée à l'homologation** (revue RSSI, B3) — étape **manuelle**, en plus : aucun déploiement en mode
administré avant que `--exiger` réussisse. L'avis de sécurité vaut pour le commit étiqueté, jamais pour une branche de
travail (`managed`, `develop`).
1. La branche de travail fusionnée dans `develop` puis `main`, CI verte (tests, SBOM, audit, SAST).
2. Sur le commit de `main`, arbre propre : `node scripts/homologation.js --executer`.
3. Les cinq preuves externes, produites sur ce code (postes du pilote, CLI réel, SIEM réel) :
   `node scripts/homologation.js --consigner <copilot-reel|isolation-macos|isolation-linux|windows|siem> <rapport>`.
4. Commit du dossier d'homologation **seul** (`docs/admin/homologation-resultats.json`, `HOMOLOGATION.md`,
   `docs/admin/preuves/`) — rien d'autre ne doit changer depuis le commit homologué — fusionné dans `main`.
5. Étiquette signée sur ce commit : `git tag -s v<version>`.
6. `node scripts/homologation.js --exiger` : résultats d'un commit de `main`, sans échec ; HEAD n'en diffère que par
   le dossier ; les cinq preuves visent ce commit ; étiquette `v*` sur HEAD vérifiée par `git verify-tag`.
7. Publication (`publish.yml`, jobs `verify` puis `publish`), puis remise à la DSI : étiquette, `HOMOLOGATION.md`, preuves, jeu de
   `dist/chaine/<version>/`.

Dans les deux cas, la release garde `dist/chaine/<version>/` (SBOM, rapport, archive, `SHA256SUMS`, `publie.json`) et
le rapport SAST ; la DSI reçoit le même jeu.

**Retrait d'une version compromise** : `npm deprecate mergerie@<version> "<raison>"` immédiatement (un `unpublish`
n'est possible que 72 h et casserait les verrouillages) ; version corrective publiée selon la procédure ; avis dans la
section *Security* du CHANGELOG et à la DSI, avec l'empreinte de l'archive retirée ; l'étiquette reste (historique),
la release est marquée retirée.

## Corriger une faille d'une dépendance

1. **Détection** : la CI échoue (`npm audit`), ou un avis est publié.
2. **Qualification** sous 2 jours ouvrés : la fonction vulnérable est-elle atteinte par Mergerie (serveur local, API
   derrière un jeton, pas d'exposition par défaut) ?
3. **Correctif** : critique ou élevée atteinte — version corrective sous 7 jours ; sinon, à la version suivante.
   `npm audit fix` sans `--force` (correctifs compatibles), tests, puis version.
4. **Annonce** : la section *Security* du CHANGELOG nomme la dépendance et l'avis, sans détail d'exploitation.

## Limites

- **Provenance** : décision du 20 déc. 2026 (revue RSSI n°2) **révisée le 25 déc. 2026**. La publication restait
  manuelle pour qu'aucun jeton de publication ne vive dans la CI ; la publication de confiance tient cette exigence
  (OIDC, aucun jeton) et apporte l'attestation. Effectif à partir de la version qui suit la 4.4.0 : les versions
  jusqu'à la 4.4.0 comprise ont été publiées à la main, sans attestation ni `gitHead`, et ne peuvent pas en
  recevoir après coup — pour elles, l'étiquette (non signée jusqu'à `v4.5.0`), le rapport et `--verifier-publie`
  restent les preuves.
  **Risque résiduel** : la publication part du miroir GitHub ; qui peut y pousser une étiquette `v*` sur un commit
  de `main` peut demander une publication — l'approbation de l'environnement `npm` l'arrête, et l'attestation dit
  de quel commit sort l'archive.
- `npm audit` ne connaît que les avis publiés ; le SBOM permet à la DSI de rejouer l'analyse avec son propre outil
  (OSV-Scanner, Dependency-Track).
