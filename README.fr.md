> 🇬🇧 **English:** [README.md](./README.md) · 📖 [Guide complet](./docs/guide.fr.md) · 🗺️ [Roadmap](./ROADMAP.md)

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/images/wordmark-dark.svg" />
    <img src="public/images/wordmark.svg" alt="Mergerie" width="320" />
  </picture>
</h1>

[![CI](https://github.com/debugall/mergerie/actions/workflows/ci.yml/badge.svg)](https://github.com/debugall/mergerie/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](./LICENSE)

**Une usine logicielle personnelle, propulsée par l'IA — du ticket à la merge request prête, sur ton propre poste. Pour GitLab et GitHub.**

*Mergerie* transforme le CLI d'agent IA que tu paies déjà en une usine logicielle qui tourne sur ton poste :
les tickets et les demandes entrent, les merge requests sortent — planifiées, codées, relues et corrigées
jusqu'à ta note cible, vérifiées par tes propres commandes, leurs tests écrits —, sur tous tes dépôts à la
fois. Tu supervises la chaîne, tu approuves les plans, **c'est toi qui merges**.

**Chaque développeur fait tourner sa propre usine**, et par un dépôt git qui appartient à l'équipe — sans
serveur au milieu — **les usines partagent leurs méthodes** : règles de review, vérificateurs, groupes de
dépôts, réglages d'équipe, agents et leur carte du code, précisions techniques, reviews, sessions et notes.
La session d'un collègue se reprend là où elle s'est arrêtée.

Tout tourne **en local** : un serveur Node + SQLite + une interface web. Aucune donnée n'est envoyée
ailleurs que vers les services que **tu** configures. L'outil pilote ton **abonnement Claude ou Copilot
existant** par leur propre CLI (`claude` / `copilot` — Codex CLI aussi, Gemini CLI est câblé d'après sa
documentation, et tout autre CLI tourne tel quel, avec son niveau de garantie dit en clair) : aucune clé
d'API ni jeton supplémentaire à acheter. Voir [PLAN.md](./PLAN.md) pour l'architecture détaillée, et le
**[Guide complet](./docs/guide.fr.md)** pour le détail de chaque onglet.

<p align="center"><img src="docs/team-flow.fr.svg" alt="Trois postes, chacun avec son usine, partagent leurs méthodes par un dépôt git de l'équipe : un constat qui revient devient une règle pour tous, une session se discute avant de démarrer, une session en pause sur un poste se reprend sur un autre" width="100%" /></p>

<p align="center"><em>Claude Code, Copilot, Codex, Gemini ou un modèle local : chacun garde le sien.</em></p>

## Comment tourne l'usine

```mermaid
flowchart LR
  T["Ticket Jira<br/>ou demande"] --> P["Plan<br/>tu l'approuves"]
  P --> C["Code<br/>commit · push · MR"]
  C --> R["Review ⇄ correction<br/>jusqu'à ta note"]
  R --> V["Vérification<br/>tes commandes, base contre branche"]
  V --> X["Tests écrits<br/>rejoués au vert"]
  X --> M["MR prête"]
  M --> Y(("Tu merges"))
```

Chaque poste est un choix sur la session — *Critères d'abord* (des critères d'acceptation validés avant le code, puis
un verdict par critère rendu par un agent qui n'a pas codé — aussi depuis n'importe quelle MR), *Planifier d'abord*, *…puis converger*, une chaîne de validation,
les tests à écrire — et une session couvre **N dépôts ou dossiers locaux**, chacun dans sa propre passe, qui
sait quelle part est la sienne. Quand la chaîne qu'il te faut n'est pas celle-là, **dessine-la** dans
**Pipelines** : des nœuds reliés par des flèches, lancés à la main, à heure fixe, sur un événement ou depuis
un ticket, avec des approbations et des boucles bornées — et exporte-le en programme Node.js autonome, avec
ses tests et ses vérifications, qui tourne sans Mergerie. La **Supervision** est la salle de contrôle : ce qui
t'attend (un plan, une question, une vérification rouge, une erreur), ce qui tourne, ce qui a abouti.
**Lancer ma journée** ouvre une session par ticket qui t'est assigné.

![démo](docs/demo.fr.gif)

Ce qui reste sur chaque poste : l'agent et son abonnement, les jetons, les chemins, et les décisions —
lancer, approuver un plan, merger. Le code qui arrive par le dépôt partagé attend ton approbation avant de
tourner ici. Aucune file centrale ne distribue le travail : c'est une **flotte d'usines qui partagent leurs
méthodes**, pas un serveur.

Dans toute la documentation, **« MR »** désigne indifféremment une *merge request* GitLab ou une
*pull request* GitHub : les écrans et les actions sont les mêmes.

## Démarrage

Nécessite **Node 22.9+** et `git`.

```bash
npx mergerie demo    # le voir vivant en 30 secondes — rien à cloner, aucune config, aucun jeton
npx mergerie         # pour de vrai : http://localhost:4319, tes données dans ~/.mergerie/data
```

Depuis un clone, ce sont `npm install` puis `npm run demo` ou `npm start`, avec les données à côté
du code (`data-demo/`, `data/`).

Le jeu de démo est écrit en français ; `npx mergerie demo --lang en` (ou `MERGERIE_DEMO_LANG=en`
devant `npm run demo`) le sème en anglais.

Au **premier lancement**, `npx mergerie` cherche `claude` puis `copilot` sur la machine et écrit un
`.env` court dans `~/.mergerie/` qui pointe `AGENT_BIN` sur celui qu'il trouve. **L'agent se règle
ensuite à l'écran** — Réglages → Session IA : une liste de **binaires** (binaire, arguments, délai,
variables d'environnement, un bouton *Tester* chacun), l'un par défaut, autant d'autres qu'on veut (un
Claude Code sur un Ollama local à côté de son Claude Max), et une session choisit le sien — sans redémarrage.
Aucun agent trouvé ? Une bannière le dit, avec les commandes
d'installation ; les rapports sont **simulés** et dits tels jusqu'à ce que ce soit réglé.

`PORT`, `HOST`, `MERGERIE_DATA_DIR` et les réglages de [`.env.example`](./.env.example) sont honorés
dans les deux cas. Un `.env` **dans le dossier d'où la commande est lancée** passe devant
`~/.mergerie/.env`, et ce que le shell exporte passe devant les deux, comme partout avec Node.

Au premier lancement, l'onglet **Reviews** s'ouvre sur **un champ** : colle l'adresse d'une **merge request**,
d'un **ticket** ou d'un **dépôt**. Mergerie la reconnaît, ne demande que ce qui manque (un jeton, vérifié avant
d'être enregistré, avec le lien pour le créer) et lance un premier résultat sur ton code — une **review**, une
session qui rend d'abord son **plan**, ou une **exploration** sur ta question.

En dessous, pour tout régler à ton rythme, un assistant en **cinq étapes**, chacune avec son
bouton — **[Première review réelle en 5 minutes](./docs/guide.fr.md#première-review-réelle-en-5-minutes)**
dans le guide les déroule :
1. **L'agent IA** — trouvé, ou à régler (Réglages → Session IA, *Tester l'agent*).
2. **La forge** — GitLab (URL + **access token**, scopes `api` + `read_repository`) **ou** GitHub (**token**, scope `repo`), dossier de clonage. Un bouton **Tester la connexion** par forge. Une fois connectée, l'assistant propose de **chiffrer tes jetons** par un mot de passe maître (facultatif). *(Jira : onglet **Jira**, optionnel.)*
3. **Dépôts** — un par un, ou en masse **depuis GitLab** ou **depuis GitHub**. Laisse le **pattern vide** pour prendre **toutes** les MR, ou mets un fragment (`PROJ-`) pour ne garder que ces branches. La case **récupérer les MR**, cochée par défaut, se décoche pour les dépôts dont tu ne relis pas les merge requests.
4. **Ce que ton équipe utilise** — Jira, et les plugins que tu installes : ce qui est coché déplie son menu, le reste reste replié (Réglages → Général → Menus pour changer d'avis).
5. De retour sur **Reviews**, `Chercher les nouvelles MR` remplit la liste — puis elle se rafraîchit toutes les 5 minutes d'office.

## Mode démo (voir l'outil en 30 s, sans rien configurer)

```bash
npm run demo          # http://localhost:4319
```

Sème une base **fictive mais réaliste** (MR à traiter, rapports notés, suivi de résolution, statistiques,
coût en tokens, sessions Dev IA, codage sur dépôt local) dans `data-demo/` — **isolée** de ta vraie base
`data/` — puis lance l'outil dessus, en dry-run et **sans aucune connexion à une forge ni token**. Idéal pour
découvrir l'outil : **zéro configuration**. La démo inclut une **MR convergée** (5,8 → 7,1 → 8,4) pour voir
la feature *Converger* en action, et une **session reliée à sa MR** — le chemin *du prompt à la MR convergée*.
Elle porte aussi des **vérifications objectives** déjà rendues (dont une rouge, détaillée commande par commande)
et un **lot** de merge requests vérifiées ensemble.
Une session de codage y porte **trois itérations, la dernière avec son diff**, et le codage sur dépôt local les siennes : de quoi voir la relecture du dernier suivi des deux côtés, sans agent.
Côté **Agents**, elle porte les trois agents livrés, deux **agents de domaine** avec leur connaissance
versionnée, exportable en skill pour qui n'a pas Mergerie — dont une version en attente de validation, un chemin non vérifié et un écart signalé — et un
run déclenché par un **horaire** qui a réécrit une page de notes.

*(Enregistrer une vidéo de présentation : voir le [Guide complet → Mode démo](./docs/guide.fr.md#enregistrer-une-vidéo-de-présentation-prête-pour-youtube).)*

## Fait pour N dépôts

Ce qu'aucun assistant d'éditeur ne fait : **vingt dépôts à la fois**. Une action Git sur tous les
dépôts d'un groupe en un geste ; les logs de dix conteneurs sans ouvrir dix terminaux ; un lot de
merge requests de plusieurs micro-services **vérifié ensemble**, et une session de codage qui
corrige les trois dépôts d'un seul coup ; un agent qui **cartographie un sujet** à travers les
dépôts ; des **groupes de dépôts** qui portent une fois les règles, vérificateurs et gabarits que
vingt micro-services partagent. **La plupart des sessions de codage partent d'un ticket** : le
menu Jira liste les tiens, et « Faire coder l'IA » ouvre la session déjà remplie. Et `Ctrl`/`Cmd`
+ `K` retrouve **une adresse de déploiement en deux touches**, là où les favoris du navigateur
demandent de traverser des dossiers.

## Ce que ça fait

Un agent accélère un développeur. Une équipe sans cadre commun reperd ce temps : chacun réexplique ses
règles à l'agent, la relecture s'alourdit, et personne ne sait ce que valent réellement les reviews et le
code générés. Mergerie est ce cadre.

**Du ticket à la merge request vérifiée**

- **Du ticket au code** — tes tickets et epics Jira, une précision technique rédigée par l'IA, et une
  session de codage ouverte depuis le ticket : un plan que tu approuves, code, commit, push, merge
  request — sur un dépôt ou plusieurs à la fois.
- **Des reviews fiables** — chaque merge request GitLab et pull request GitHub reviewée et notée, chaque
  constat **contrôlé dans le code par un second agent avant la note** ; une passe sécurité en option ;
  correction puis re-review jusqu'au seuil que tu fixes — et une correction qui réécrit un commentaire ou un test
  au lieu du code est repérée et renvoyée à la revue.
- **Vérification objective** — tes propres commandes (tests, build) jouées avant et après le changement :
  un verdict, pas une opinion. Plusieurs dépôts vérifiés ensemble. **Éprouver le vérificateur** casse exprès
  quelques lignes changées et dit lesquelles aucun test nommé ne remarque — une information, jamais un verdict.
- **Une décision, avec sa preuve** — chaque merge request s'ouvre sur « peut-on fusionner ? » (prête, bloquée,
  à décider, inconnue), ce qui bloque et où est la preuve ; la note reste ce qu'elle est, une évaluation du code.
- **Pilotage des agents** — ce qui tourne, ce qui attend une décision humaine, ce qui est terminé ; des
  pipelines sur mesure, avec approbations et garde-fous, quand l'enchaînement standard n'est pas le tien.
- **D'une personne à une équipe** — inviter un collègue par une ligne à coller, envoyer une review à son auteur
  en un message tout prêt, et lire la semaine de l'équipe par dépôt, jamais par personne.
- **Les lenteurs, mesurées** — les dix attentes les plus longues de la semaine et les gestes que tu répètes le
  plus, relevés sur ton poste seulement (Réglages → Général), pour corriger ce qui gêne vraiment.
- **Un brief qui ouvre la journée** — ce qui est arrivé à tes merge requests depuis ton dernier passage
  (remarques, approbations, CI en échec, merge par un collègue), qui attend ta relecture, ce qui réclame un
  geste, et les défauts que la review a fait corriger avant les merges de la semaine.
- **Connaissance du code** — un agent cartographie un sujet à travers les dépôts, en dessine le
  fonctionnement, et retrouve d'où vient un incident.
- **Git multi-dépôts** — branches, tags, versions et merges sur vingt dépôts d'un seul geste, avec
  résolution des conflits à l'écran.

**Ce que l'équipe y gagne**

- **Une seule façon de faire.** Règles de review, commandes de vérification, modèles de prompt et
  consignes sont écrits une fois et appliqués par tous, sur tous les dépôts — par groupe de dépôts pour
  les micro-services.
- **Ce qu'un poste apprend, toute l'équipe l'a.** Un constat qui revient devient une règle en un clic ;
  la cartographie du code faite par un agent est payée une fois et réutilisée par tous.
- **Le travail se partage et se reprend.** Sessions, rapports de review, notes et décisions circulent
  entre collègues ; une session commencée par l'un se poursuit chez l'autre.
- **Personne ne travaille deux fois sur la même chose.** Avant de lancer une session, Mergerie dit qu'un collègue en
  a déjà une sur ce ticket ; une session se **discute en équipe** avant d'être lancée — un fil sur sa carte, « C'est bon pour moi » de chacun —
  un avis se **demande à quelqu'un, nommément**, dans son « À faire », ou **à l'IA**, dont la réponse entre dans le fil.
- **Un objectif commun reste lisible.** Un *chantier* relie les tickets, merge requests, sessions et
  décisions d'un même sujet, et dit ce qui bloque. Son plan de tickets donne l'ordre en graphe — ce qui peut se
  faire en parallèle — et se valide point par point : un point validé ne bouge plus. On y dépose ses fichiers (maquette, PDF — partagés un par
  un) et on y nomme ses dépôts locaux.
- **Chacun garde la main.** Chaque développeur lance, approuve et merge lui-même, avec son propre agent
  et son propre abonnement.

**Ce qui se mesure**

- **La qualité** — note moyenne par projet, part des constats de review démentis par le code, merge
  requests retouchées après merge, taux de vérifications vertes, constats récurrents, constats démentis par motif.
- **Le flux** — reviews par semaine, délai de cycle, temps passé entre deux statuts Jira.
- **Le coût** — tokens par session, par review et par agent.
- **Les agents comparés** — le même contrôle appliqué à Claude et à Copilot, sur ton propre code.

**Sous contrôle**

- **Rien n'est centralisé.** L'outil tourne sur le poste de chaque développeur ; l'équipe ne partage
  qu'un dépôt git. Pas de serveur à héberger, pas de nouveau sous-traitant de données.
- **L'humain décide.** Un agent ne merge jamais ; plans, publications et écritures sensibles passent par
  une approbation.
- **Un cadre d'organisation.** Une politique signée peut restreindre ce que l'outil et les agents ont le
  droit de faire ; un journal d'audit trace les actions.
- **Ouvert et extensible.** Open source, GitLab et GitHub (auto-hébergés compris), étendu par des plugins
  (CI, messagerie, supervision).

Ni un éditeur de code, ni un agent de plus : Mergerie s'appuie sur les agents que ton équipe utilise déjà
et apporte ce qu'ils n'ont pas — le cadre commun, la vérification et la mesure. Le détail de chaque onglet
est dans le **[Guide complet](./docs/guide.fr.md#les-onglets-en-détail)**.

## Sécurité (résumé)

L'outil est **local** : par défaut le serveur **n'écoute que sur `localhost`** (`127.0.0.1`), et l'exposer
(`HOST=0.0.0.0`) **exige un jeton** (`MERGERIE_ACCESS_TOKEN`) ; sur `localhost`, un second jeton, purement
local, ferme la même API à tout processus du poste qui n'est pas ton navigateur. Une page ouverte dans un
autre onglet ne peut rien faire à ta place (garde `Host` contre le *DNS rebinding*, `Sec-Fetch-Site`, CSP).
Ce qui **exécute du code** et arrive par le dépôt de données — commandes d'un vérificateur, permissions
d'un agent, reviews automatiques — **attend ton approbation sur ce poste**, et la synchro elle-même tourne
avec le même git durci qu'un clone de code. Les droits de l'agent IA tiennent en **un interrupteur, par
poste** : en mode **sécurisé**, une review ou une exploration tourne **en lecture seule**, un codage
tourne sous un **sandbox du CLI vérifié par un vrai appel de test** — jamais une case cochée — ou à
défaut une liste blanche de commandes ; c'est le défaut d'une installation neuve. En mode **yolo**, à choisir
exprès, l'agent tourne sans restriction du lanceur. Dans les deux cas son environnement est filtré et le
jeton de la forge n'est plus dans le clone. Le texte venu
d'ailleurs (description de MR, ticket) lui est présenté **comme une donnée**, et chaque bloc que l'agent
émet (constats, questions, dépôt trouvé, agent proposé) porte le nonce de son propre run. Les **secrets**
sont stockés en local et **jamais renvoyés en clair** — et, si tu le veux, **chiffrés dans un coffre** par un
mot de passe maître demandé à chaque lancement, avec double authentification (Réglages → Sécurité), secrets des plugins compris ; un réglage de plugin au nom de secret non déclaré comme tel est signalé. Exécution **sans shell**, git durci (ni hooks ni
fsmonitor), palette git en **liste blanche**, rendu **anti-XSS**, opérations destructrices **restaurables**
et **jamais de merge automatique**.
Une organisation peut imposer ses réglages par une **politique de sécurité signée** déposée par sa DSI
([mode administré](./docs/admin/POLITIQUE.md)) : appliquée côté serveur, sans jamais écraser les réglages
du poste ; invalide ou expirée, elle passe le poste en consultation seule. Chaque clé est rattachée au code
qui l'applique et au test qui le prouve ([matrice de conformité](./docs/admin/CONFORMITE.md)) ; chaque version
vient avec son SBOM et l'empreinte de son archive ([chaîne d'approvisionnement](./docs/admin/CHAINE-APPROVISIONNEMENT.md)) ;
la revue de sécurité a sa réponse point par point, tests à l'appui ([homologation](./docs/admin/HOMOLOGATION.md)) ;
un journal d'audit infalsifiable part vers son SIEM ([audit](./docs/admin/AUDIT.md)). Un poste perdu se traite d'un
geste : *Oublier ce poste* efface ses jetons et liste ceux à révoquer ([compromission](./docs/admin/COMPROMISSION.md)).

→ **[Modèle de sécurité détaillé](./docs/guide.fr.md#sécurité)** · Signaler une vulnérabilité : [SECURITY.md](./SECURITY.md)

## Changements

Ce qui change de version en version : **[CHANGELOG.md](./CHANGELOG.md)**.

## Contribuer

Le développement se fait sur **[GitLab](https://gitlab.com/amady/mergerie)** : les merge requests y sont
ouvertes et **reviewées par Mergerie lui-même**. Le dépôt **[GitHub](https://github.com/debugall/mergerie)**
est un miroir synchronisé — **les issues y sont les bienvenues** : bugs, idées, erreurs de traduction.

**Les contributions de code ne sont pas acceptées** : Mergerie est écrit par un seul mainteneur, qui en
reste l'unique ayant droit — c'est ce qui laisse le projet libre de faire évoluer sa licence. Les pull
requests GitHub sont fermées automatiquement ; les merge requests GitLab sont celles du mainteneur. Décris le bug ou la
correction en mots plutôt que de coller un patch. Voir [CONTRIBUTING.md](./CONTRIBUTING.md) (en anglais).

## Licence

**GNU AGPL-3.0-only** — voir [LICENSE](./LICENSE). En bref : tu peux utiliser, modifier et
redistribuer le code, mais toute version modifiée **mise à disposition via un réseau** (SaaS inclus)
doit rendre son code source disponible sous la même licence.
