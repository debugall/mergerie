# {{NOM}}

Ce dossier est un programme autonome : il enchaîne, pour un ticket, le codage par un agent, la review, les
retours, la merge request et le ticket Jira, sur **{{FORGE}}**. Il est à vous : lisez-le, modifiez-le.

## Comment ça marche

Un lancement déroule les étapes du graphe exporté, une à une :

- **`pipeline.js` enchaîne, les étapes font.** Chaque étape (`etapes/`) rend une **issue** (`fait`, `echec`,
  `vert`, `couvert`…) et des sorties que les suivantes lisent ; la flèche de cette issue désigne l'étape suivante.
  Une issue sans flèche termine le lancement, ou l'arrête en erreur quand c'est un échec.
- **Deux rôles séparés.** L'agent (`claude` ou `copilot`) lit et modifie des fichiers dans `travail/<dépôt>/`, rien
  de plus. Le programme fait tout le reste : cloner, créer la branche, commiter, pousser, ouvrir la merge request et
  la passer prête, parler à Jira, lancer les vérifications. Les jetons ne quittent jamais le programme.
- **Un passage de codage** : le programme met à jour son dépôt (`etat/depots/`), extrait la branche dans
  `travail/<dépôt>/`, lance l'agent avec les consignes de `regles/` et le prompt de l'étape, puis commite ce que
  l'agent a changé et le pousse. La review, la vérification et les tests travaillent ensuite sur ces mêmes branches.
- **Plusieurs dépôts** (`DEPOT_1_URL`, `DEPOT_2_URL`…) : chaque étape les traite tous ; un dépôt en échec n'arrête
  pas les autres, l'étape finit alors en échec avec ceux qui ont abouti.
- **Tout est noté** dans `etat/<id>/` après chaque étape : un lancement interrompu (Ctrl-C, poste éteint, question
  en attente) repart avec `--reprendre` sans refaire ce qui est fait.
- **Les questions et les approbations** se répondent dans le terminal, sur la page `--ui` (locale, protégée par le
  jeton de son adresse), ou par fichier (code de sortie `3`, voir « La reprise »).

## Prérequis

- **Node 22.9 ou plus** et **git**, rien d'autre : aucune bibliothèque, pas de `npm install`.
- Un **agent** installé et authentifié sur ce poste : Claude Code (`claude`) ou GitHub Copilot CLI (`copilot`).
- Un jeton de la forge{{JIRA_PREREQUIS}}.

## Mise en route

```sh
cp .env.example .env        # puis remplissez .env
./lancer.sh --verifier      # dit précisément ce qui manque
./lancer.sh PROJ-123        # lance sur un ticket
./lancer.sh --ui            # ou : la page locale (graphe, avancement, questions)
```

Sous Windows : `lancer.cmd` à la place de `./lancer.sh`.

Autres formes : `--entree champ=valeur` (un champ du formulaire, une option par champ), `--reprendre <id ou
ticket>`, `--aide`. Un champ obligatoire non fourni est demandé dans le terminal (ou dans la page).

## Les variables

Toutes sont décrites dans `.env.example`, avec l'endroit où trouver chaque valeur et les droits que chaque jeton
doit avoir. Les secrets ne vivent que dans `.env`, jamais ailleurs dans ce dossier ; le programme masque leurs
valeurs (`***`) dans tout ce qu'il écrit.

## Ce que fait chaque étape

Dans l'ordre du graphe (`pipeline.json`, dessiné dans `ui/graphe.svg`) :

{{ETAPES}}

## Codes de sortie

| Code | Sens |
|---|---|
| `0` | terminé |
| `2` | une boucle a atteint sa borne sans converger (seuil de review non atteint, branche encore rouge) : les merge requests restent en l'état (un brouillon reste un brouillon) |
| `3` | réponses attendues : l'agent a posé des questions, ou une approbation attend un oui ou un non |
| `1` | erreur (le message dit laquelle) |

## La reprise

Chaque lancement vit dans `etat/<id>/` : `etat.json` (l'état), `journal.log`, les rapports de review
(`rapports/`) et la sortie brute de chaque passe d'agent (`agent/`). `./lancer.sh --reprendre <id ou ticket>`
reprend là où le lancement s'est arrêté : les étapes faites ne sont pas rejouées, l'étape en cours repart du
début. Un ticket désigne son lancement le plus récent non terminé. Un seul lancement à la fois dans ce dossier
(`etat/verrou`). Les dossiers de travail de l'agent sont dans `travail/` ; leurs dépôts git, à part, dans
`etat/depots/`.

Quand l'agent pose des questions : dans un terminal, elles sont posées une à une ; avec `--ui`, la page les
affiche ; sans l'un ni l'autre, le programme écrit `etat/<id>/questions.json` et sort en code `3` — déposez vos
réponses dans `etat/<id>/reponses.json`, avec l'`id` que porte `questions.json` —
`{ "id": "<id de questions.json>", "reponses": { "q1": "…" } }` — et relancez avec `--reprendre <id>`. Une
approbation se répond de même, par `"reponses": { "decision": "oui" }` ou `{ "decision": "non" }` (`yes` / `no`
aussi) ; toute autre réponse est redemandée. Un `reponses.json` sans le bon `id` (laissé avant la question, par
exemple par l'agent) est ignoré et effacé.

## La vérification

{{VERIFICATEURS}}

`verificateurs.json` contient les vérificateurs que jouent les étapes de vérification, avec les commandes du poste
d'où le pipeline a été exporté : `nom`, `depots` (`["*"]` : tous les dépôts du lancement, ou `["DEPOT_1", …]`),
`commandes` (lancées dans l'ordre par le shell, la première qui échoue rend le vérificateur rouge), `delai_s`
(temps d'un essai), `rejouer_sur_base` (jouer d'abord la branche de base : une base déjà rouge dit que la branche
n'y est pour rien), `env` (les noms des variables rendues à ses commandes, ci-dessous), et `essais` (les essais d'un côté rouge avant d'y croire). Une étape qui ne nomme aucun
vérificateur les joue tous. Sans le fichier, avec une liste vide, ou sans le vérificateur qu'une étape nomme, la
vérification **échoue** (« rien à vérifier » n'est jamais un vert) : remplissez-le. Le fichier est lu **une fois, au
démarrage**, avant que l'agent ne travaille : le modifier pendant un lancement ne change rien, et `--reprendre`
refuse un lancement dont le fichier a changé depuis son départ.

Les commandes tournent dans le dossier du dépôt `travail/<dossier>`, extrait au commit vérifié, avec
`VERIF_COTE=base` ou `VERIF_COTE=branche`, et **avec l'environnement du programme sans les secrets du programme** :
ni `FORGE_TOKEN`, ni `JIRA_TOKEN`, `JIRA_EMAIL`, `NOTIF_WEBHOOK`, ni les clés des agents (`ANTHROPIC_*`,
`OPENAI_*`, `COPILOT_*`, `GH_TOKEN`, `GITHUB_TOKEN`…), ni aucune variable dont le nom ressemble à un secret
(`TOKEN`, `SECRET`, `PASSWORD`, `KEY`, `WEBHOOK`…). Elles exécutent en effet le code que l'agent a écrit (ses
tests, ses scripts de build) : un test ne doit pas pouvoir lire les jetons que l'agent n'a pas. Une commande qui a
besoin d'une variable la reçoit par son nom : `"env": ["NPM_TOKEN"]` dans son vérificateur (la valeur, dans
`.env` ou le terminal) — elle devient alors lisible par le code de la branche, choisissez-la en conséquence.
Ce qui reste fermé : le dossier n'a pas de dépôt git (celui du programme est dans `etat/depots/`), il est remis à
zéro et nettoyé après chaque essai, le groupe de processus d'une commande est tué quand elle finit ou dépasse son
délai, et sa sortie est masquée avant d'être coupée, enregistrée (`etat/<id>/verifications/`) ou donnée à un agent.

## Ce que l'agent a le droit de faire

Par défaut, l'agent est limité au clone du dépôt, et il ne reçoit **ni** `FORGE_TOKEN` **ni** `JIRA_TOKEN` : son
environnement est une liste blanche (`PATH`, `HOME`, la langue, le terminal, et les variables propres à
l'agent : `ANTHROPIC_*`, `CLAUDE_*`, `AWS_*`, `VERTEX_*` pour Claude, `COPILOT_*`, `GH_*`, `GITHUB_*` pour Copilot).
Le programme, jamais l'agent, commite, pousse et ouvre la merge request.

| | `claude` | `copilot` |
|---|---|---|
| review (lecture) | `--permission-mode default --allowedTools Read,Glob,Grep --disallowedTools Bash,Edit,Write,MultiEdit,WebFetch,WebSearch` | `--deny-tool write --deny-tool shell(*)` |
| codage (écriture) | `--permission-mode acceptEdits --allowedTools Read,Edit,Write,MultiEdit,Glob,Grep,Bash --disallowedTools WebFetch,WebSearch,Bash(git push:*),Bash(git remote:*),Bash(git config:*),Bash(curl:*),Bash(wget:*)` | `--allow-tool write --allow-tool shell(*) --deny-tool shell(git push*) --deny-tool shell(git remote*) --deny-tool shell(git config*) --deny-tool shell(curl*) --deny-tool shell(wget*)` |

**`AGENT_ARGS`** est ajouté à la fin de cette ligne de commande : c'est là qu'on élargit (un outil de plus, un
dossier de plus, un serveur MCP). Ce qui y est mis s'applique à toutes les passes, lecture comme écriture ; un
refus de la table reste un refus tant qu'`AGENT_ARGS` ne donne pas un mode qui les lève tous.

Avec `claude`, la ligne refuse aussi le `.env` et `etat/` de ce dossier aux outils de fichiers
(`Read(//<dossier>/.env)`, `Read(//<dossier>/etat/**)`, `Read(//<dossier>/verificateurs.json)`, et de même
`Edit`, qui couvre tous les outils d'écriture). **Ces règles ne bornent pas
le shell** : en codage, `Bash` est permis, et un `cat .env` passe. `copilot` n'a pas de règle par chemin du tout.
Autrement dit, **l'agent peut lire ce que peut lire le compte qui le lance** ; ce qui protège vraiment le `.env`
et `etat/`, c'est de lancer l'agent sous un autre compte ou dans un bac à sable du système (conteneur, VM), pas
la ligne de commande. **L'agent ne voit jamais de dépôt** : son dossier `travail/<dossier>` ne contient que des
fichiers ; le dépôt git que le programme utilise est dans `etat/depots/`, et chaque commande git le désigne
explicitement. Un `.git` que l'agent créerait dans son dossier (hooks, configuration, branches, ses propres
commits) est ignoré puis supprimé ; un dépôt imbriqué plus bas fait échouer le pas, nommé. Le programme commite et
pousse lui-même le commit exact qu'il vient de créer. À la fin d'une passe, le programme tue le groupe de
processus de l'agent ; ce n'est pas un bac à sable : un processus qui quitte ce groupe (`setsid`) lui survit. Le
confinement réel, c'est un compte séparé ou un conteneur.

Une review qui écrit dans le clone qu'elle devait seulement lire : ses modifications sont jetées, jamais
commitées. Le texte venu de Jira ou de la forge (ticket, diff, rapport) entre dans le prompt **encadré comme une
donnée**, jamais comme une consigne ; cela réduit le risque qu'un ticket dicte sa conduite à l'agent, sans
l'annuler — ce qui borne les dégâts, ce sont les droits ci-dessus.

## Retiré à l'export

{{RETIRES}}

## Chemins non prouvés par les tests

{{NON_PROUVES}}

## Les tests

```sh
node --test "test/*.test.js"
```

Ils jouent le programme de bout en bout contre une fausse forge, un faux Jira et un faux agent (`test/`), sans
réseau ni vrai agent : chaque issue de chaque étape du graphe est prise par au moins un test
(`test/chemins.test.js`, généré depuis le graphe), et `test/couverture.test.js` échoue si l'une ne l'est pas. Ils
ne prouvent pas le comportement avec un vrai binaire d'agent ni avec votre vraie forge : faites un essai sur un
dépôt de test avant le premier usage.

## Où modifier quoi

- `pipeline.js` : l'enchaînement des étapes (généré une fois, à vous ensuite), et les constantes en tête.
- `regles/` : les consignes données à l'agent (`codage.md`, `review.md`, `retours.md`, `diagnostic.md`, `tests.md`).
- `verificateurs.json` : les commandes de vérification, leur délai, les essais.
- `etapes/` : le comportement de chaque étape ; `lib/` : la forge, Jira, git, l'agent, l'état.
- `lib/textes.json` : tout ce que le programme dit.
