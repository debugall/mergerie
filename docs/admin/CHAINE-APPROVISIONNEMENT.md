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

**Scripts d'installation.** Une seule dépendance de production en exécute un : `better-sqlite3`, qui télécharge son
binaire natif (ou le compile). Toute nouvelle entrée de cette liste est examinée avant la version.

## Ce que la CI contrôle à chaque poussée

Le job `chaine` de `.github/workflows/ci.yml` (la CI de référence est celle de GitHub) :
- produit le SBOM et le rapport, et **échoue sur une vulnérabilité élevée ou critique** d'une dépendance de production ;
- lance l'analyse statique `scripts/sast.sh` (Semgrep, règles JavaScript et Node, gravité ERROR), qui **échoue sur
  toute trouvaille nouvelle**. Une exception se pose sur la ligne (`// nosemgrep: <règle> -- raison`), jamais en
  silence. Deux règles fondées sur les seuls noms d'identifiants (`node_secret`, `node_password`) sont retirées ;
  les vrais secrets sont cherchés par `src/core/secrets-scan.js`.
Les actions GitHub sont épinglées par SHA de commit, et le jeton du workflow ne sait que lire le dépôt.

## Corriger une faille d'une dépendance

1. **Détection** : la CI échoue (`npm audit`), ou un avis est publié.
2. **Qualification** sous 2 jours ouvrés : la fonction vulnérable est-elle atteinte par Mergerie (serveur local, API
   derrière un jeton, pas d'exposition par défaut) ?
3. **Correctif** : critique ou élevée atteinte — version corrective sous 7 jours ; sinon, à la version suivante.
   `npm audit fix` sans `--force` (correctifs compatibles), tests, puis version.
4. **Annonce** : la section *Security* du CHANGELOG nomme la dépendance et l'avis, sans détail d'exploitation.

## Limites

- La publication npm se fait à la main (code à usage unique) : l'archive n'a pas d'attestation de provenance
  (`npm publish --provenance` demande une publication depuis la CI). Le SHA-256 du rapport et l'étiquette signée la
  remplacent.
- `npm audit` ne connaît que les avis publiés ; le SBOM permet à la DSI de rejouer l'analyse avec son propre outil
  (OSV-Scanner, Dependency-Track).
