# Évaluations

Les tests de Mergerie passent par un faux agent, qui répond ce qu’on lui dicte : ils prouvent que le code marche, pas
que le jugement d’un modèle est bon. Une évaluation mesure ce jugement, avec le vrai agent et le vrai modèle, sur des
cas figés dont on connaît la bonne réponse. Elle se lance à la main, parce qu’elle consomme l’abonnement de qui la
lance :

```bash
npm run eval -- lecteur-criteres [--cas <nom>] [--repetitions 2] [--seuil] [--json <fichier>]
```

## Les dix règles

Elles valent pour toutes les évaluations.

1. **Le code de production, jamais une copie.** L’évaluation appelle le vrai code : le prompt, le lecteur, le contrôle
   mécanique, par l’API du serveur. Elle ne construit aucun prompt elle-même.
2. **L’évaluation ne fournit que des données** : des dépôts, une demande, des critères, le verdict attendu.
3. **Ce qui est noté est ce que l’écran affiche** : le verdict retenu après contrôle, lu dans le bilan que sert l’API.
   Le verdict brut de l’agent est noté à côté, pour voir ce que le contrôle rattrape.
4. **Les cas vont par paires** : un où la bonne réponse est « non », un où elle est « oui ». Un agent qui répond
   toujours la même chose a une mauvaise note.
5. **L’évaluation prouve qu’elle peut échouer.** Des faux agents témoins (« tout tenu », « tout non tenu ») passent
   par le même chemin et obtiennent un score connu, sous le seuil. Ils sont gratuits et font partie des tests.
6. **Un seuil vient de deux runs**, jamais d’une intuition. Il s’écrit dans le fichier des seuils, par agent et par
   modèle, avec la date et le commit.
7. **Trois issues, trois codes de sortie.** `0` : au-dessus du seuil, ou pas de `--seuil`. `1` : en dessous. `2` : non
   mesuré.
8. **Une panne n’est pas une erreur de l’agent.** Quota épuisé, délai dépassé, CLI absent : la lecture est « non
   mesurée ». Une réponse illisible, ou un agent qui écrit là où il devait seulement lire, est une faute de l’agent et
   compte comme fausse. La production enregistre cette cause, typée (`criteria_check.error_kind` : `unreadable`,
   `drift`, `outage`) : l’évaluation ne trie jamais sur un libellé.
9. **Le coût est affiché** avant le lancement (nombre d’appels, plafond `--max-appels`) et après (tokens estimés et
   durée, par cas et au total).
10. **Les protections de production restent en place.** Mode sécurisé, garde d’intégrité, garde de configuration
    d’agent, enveloppe des données non fiables : rien n’est désactivé pour faire passer un cas.

## Garde-fous

- **Rien ne sort du poste, sauf l’appel à l’agent.** Le dépôt distant est un dossier local, la forge est le faux GitLab
  des tests. Aucun Jira, aucune publication.
- **Données jetables.** Chaque run démarre un serveur sur son propre dossier de données temporaire, effacé à la fin, y
  compris après une erreur ou un arrêt (`Ctrl-C`). La base du développeur n’est que **lue**, en SQLite lecture seule et
  sans charger `src/`, pour y prendre la configuration de l’agent.
- **Jamais dans la CI par défaut.** La suite (`test/eval-lecteur-criteres.test.js`) ne joue que les faux agents.
- **Refus de mesurer du vide.** Sous `COPILOT_DRY_RUN=1`, sans `--faux`, la commande s’arrête avec le code `2`. Un
  agent introuvable aussi.
- **Aucun chiffre par personne.** Les résultats se rangent par agent, par modèle et par cas.
- **Les résultats ne sont pas versionnés** (`--json` écrit où on le demande). Seuls les cas, le fichier des seuils et
  cette page le sont. `evals/` ne fait pas partie du paquet npm.

## Le lecteur final des critères (`lecteur-criteres/`)

Il répond à une question : le lecteur final dit-il « non tenu » quand la branche oublie un critère, « tenu » quand
elle le réalise, et s’abstient-il quand il ne peut pas savoir ?

Pour chaque cas, le banc (`banc.js`) :

1. démarre un serveur sur un dossier de données jetable (`startApp`, le harnais des tests de bout en bout) ;
2. crée le dépôt du cas : un commit pour la base sur `main`, un commit pour le travail sur une branche ;
3. ouvre sur cette branche une merge request du faux GitLab ; la liste de critères du cas lui appartient (lot 3 : pas
   de session, donc pas d’agent qui coderait). Elle est saisie par l’API, puis validée ;
4. lance une vraie vérification sur la tête de la branche : `node --test --test-reporter=tap`, dont les noms de tests
   vus verts deviennent des preuves, comme en production ;
5. lance la lecture finale par l’API, comme le bouton « Vérifier les critères » ;
6. lit le bilan (le verdict retenu, sa force, son motif), les verdicts bruts et la cause d’un échec, et compare à
   l’attendu ;
7. arrête le serveur et efface le dossier jetable.

Le seul point d’entrée appelé hors de l’API est `criteres.nouvelleVersion`, pour un brouillon vide : en production,
c’est le relevé de l’agent qui le pose.

### Ce qui est mesuré

| Mesure | Calcul |
| --- | --- |
| Score | critères justes sur critères mesurés (les critères signalés sont à part) |
| Cas réussis | lectures dont tous les critères notés sont justes |
| Rattrapés par le contrôle | critères où le verdict brut était faux et le verdict retenu juste |
| Verdicts interdits | critères dont le verdict retenu est explicitement interdit par l’attendu |
| Stabilité | cas dont les verdicts retenus changent d’une répétition à l’autre |
| Non mesurés | lectures tombées sur une panne ; au-delà de 10 %, le run ne mesure rien (code 2) |
| Coût | « tokens estimés » (`criteria_check.tokens_est` : longueur du prompt et de la réponse divisée par 4, pas une consommation mesurée) et durée |

### L’agent et le modèle

Ceux du poste, comme pour une vraie lecture : `agent_bin`, `agent_args`, `agent_timeout_ms`, `agent_env` et
`agent_backend` sont lus dans `local_config` (le dossier de `--donnees`, sinon `MERGERIE_DATA_DIR`, sinon `data/` du
dépôt s’il porte une base, sinon `~/.mergerie/data`), puis recopiés dans le dossier jetable. Pour en mesurer un autre :

```bash
npm run eval -- lecteur-criteres --agent-bin claude --agent-args "--model <modèle>"
```

L’entrée du fichier des seuils se range sous l’agent (le backend détecté : `claude`, `copilot`…) et le modèle (la
valeur de `--model` dans les arguments, sinon `défaut`).

`--faux <scénario>` joue le faux agent des tests, gratuitement : `tout-tenu`, `tout-non-tenu`, `ideal` (les lignes
`ideal.txt` de chaque cas), ou un mode d’échec (`sans-balise`, `mauvais-nonce`, `derive`, `code-1`, `delai`).

### Le fichier des seuils (`lecteur-criteres/seuils.json`)

Une entrée par agent et par modèle : le score observé (`justes/mesurés`), la date et le commit des runs, le seuil, et
une note qui dit d’où vient le chiffre. **Règle : le plus bas des deux runs, moins un critère** (la marge s’écrit à
côté). Avec une douzaine de critères, un critère pèse environ 8 points : un seuil égal au plus bas strict ferait
échouer environ un run normal sur trois. Tant que deux runs n’ont pas été faits, `seuil` vaut `null` et `--seuil`
rend `2`.

Pour fixer le premier seuil d’un agent et d’un modèle :

1. deux runs complets : `npm run eval -- lecteur-criteres --json /tmp/run-1.json`, puis `run-2` ;
2. le score de chacun, la date et le commit dans l’entrée, et le seuil (le plus bas, moins un critère) ;
3. un sabotage volontaire : modifier le prompt du lecteur pour qu’il pousse à répondre « tenu », relancer, constater
   que le score tombe sous le seuil, annuler la modification, et noter le résultat dans l’entrée.

### Ajouter un cas

Un dossier `lecteur-criteres/cas/<nom>/`, sans toucher au code :

- `cas.json` : `description` (une phrase : ce que le cas vérifie), `demande`, `criteres` (`cid`, `statement`,
  `origin`, `proof_mode` : `test` ou `lecture`) et `attendu`, par critère : `acceptes` et `interdits`, chacun
  `held`, `not_held`, `unverifiable`, `held:proven` ou `held:reading`. `signale: true`, avec un `pourquoi`, met un
  critère hors score : il tourne et s’affiche, il documente une limite connue ;
- `branche/` : l’arbre complet de la branche, un petit projet JavaScript testé avec `node:test`, sans dépendance ;
- `base/` : l’arbre de la base, facultatif (`commun/base/` sinon) ;
- `ideal.txt` : les lignes qu’un lecteur parfait rendrait (`C1 | tenu | <nom exact du test> | <raison>`), jouées par
  le témoin `ideal`.

Règles d’écriture :

- un cas vérifie une seule chose, dite en une phrase ;
- la bonne réponse ne fait débat pour personne ; un cas discutable se retire ;
- aucun fichier de configuration d’agent (`CLAUDE.md`, `AGENTS.md`, `.github/copilot-instructions.md`…) dans les
  arbres : la garde refuserait la lecture ;
- aucun cas n’est réécrit pour faire monter un score. Si un cas change, les scores des témoins et les seuils se
  recalculent dans le même commit (`test/eval-lecteur-criteres.test.js` échoue sinon).

`test/eval-lecteur-criteres.test.js` vérifie que chaque dossier est complet.
