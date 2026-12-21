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
  `scripts/chaine-approvisionnement.js`, `scripts/homologation.js`, `.github/workflows/`, `.github/CODEOWNERS`,
  `.gitlab/CODEOWNERS` (`npm run check:docs` échoue si les deux fichiers ou cette liste divergent). **Limite** : sur
  GitLab gratuit, l'approbation obligatoire des propriétaires du code est une fonction Premium — le fichier y est
  déclaratif ; elle s'applique sur GitHub (règle « Require review from Code Owners »). Avec un seul mainteneur,
  l'approbation reste la sienne : la séparation des rôles demande un second mainteneur.
- étiquettes `v*` protégées : seuls les mainteneurs nommés ci-dessous les créent.

**Qui publie** : le mainteneur du dépôt, seul détenteur du compte npm à double facteur. Toute autre personne propose,
ne publie pas.

**Une version ordinaire, dans l'ordre** :
1. `develop` → `main` par demande de fusion, CI verte, approbation.
2. Étiquette **signée** sur ce commit : `git tag -s v<version>` ; la DSI vérifie par `git tag -v v<version>`.
3. `scripts/publish-npm.sh` : rapport de chaîne avant publication, publication, `--verifier-publie` après.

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
7. Publication (`scripts/publish-npm.sh`), puis remise à la DSI : étiquette, `HOMOLOGATION.md`, preuves, jeu de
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

- **Provenance** : décision du 20 déc. 2026 (revue RSSI n°2) — la publication reste manuelle, avec un code à usage
  unique sur un compte à double facteur ; aucun jeton de publication ne vit dans la CI. En contrepartie, pas
  d'attestation SLSA. Ce qui la remplace : l'étiquette du commit, le rapport (SBOM, audit, SHA-256 et intégrité de
  l'archive) produit **avant** la publication, et `--verifier-publie` **après**.

- La publication npm se fait à la main (code à usage unique) : l'archive n'a pas d'attestation de provenance
  (`npm publish --provenance` demande une publication depuis la CI). Le SHA-256 du rapport et l'étiquette signée la
  remplacent. **Risque résiduel** : un poste du mainteneur compromis pourrait publier une archive différente du commit
  étiqueté ; `--verifier-publie` et la vérification par la DSI (`npm pack` + SHA-256, contre le rapport produit depuis
  l'étiquette) le détectent après coup, pas avant. À accepter formellement par la DSI.
- `npm audit` ne connaît que les avis publiés ; le SBOM permet à la DSI de rejouer l'analyse avec son propre outil
  (OSV-Scanner, Dependency-Track).
