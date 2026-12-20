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
existant** par leur propre CLI (`claude` / `copilot` — Codex CLI et Gemini CLI sont câblés d'après leur
documentation, et tout autre CLI tourne tel quel, avec son niveau de garantie dit en clair) : aucune clé
d'API ni jeton supplémentaire à acheter. Voir [PLAN.md](./PLAN.md) pour l'architecture détaillée, et le
**[Guide complet](./docs/guide.fr.md)** pour le détail de chaque onglet.

![démo](docs/demo.gif)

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

Chaque poste est un choix sur la session — *Planifier d'abord*, *…puis converger*, une chaîne de validation,
les tests à écrire — et une session couvre **N dépôts ou dossiers locaux**, chacun dans sa propre passe, qui
sait quelle part est la sienne. Quand la chaîne qu'il te faut n'est pas celle-là, **dessine-la** dans
**Pipelines** (expérimental, à activer dans Réglages) : des nœuds reliés par des flèches, lancés à la main, à heure fixe, sur un événement ou depuis
un ticket, avec des approbations et des boucles bornées. La **Supervision** est la salle de contrôle : ce qui
t'attend (un plan, une question, une vérification rouge, une erreur), ce qui tourne, ce qui a abouti.
**Lancer ma journée** ouvre une session par ticket qui t'est assigné.

```mermaid
flowchart TB
  subgraph M1["Ton poste"]
    F1["Usine<br/>ton agent · tes jetons"]
  end
  subgraph M2["Le poste d'un collègue"]
    F2["Usine<br/>son agent · ses jetons"]
  end
  subgraph M3["Le poste d'un autre collègue"]
    F3["Usine<br/>son agent · ses jetons"]
  end
  G[("Dépôt git de l'équipe<br/>règles · vérificateurs · groupes de dépôts<br/>connaissance des agents · sessions · notes")]
  F1 <--> G
  F2 <--> G
  F3 <--> G
```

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

Au premier lancement, l'onglet **Reviews** affiche un assistant en **cinq étapes**, chacune avec son
bouton — **[Première review réelle en 5 minutes](./docs/guide.fr.md#première-review-réelle-en-5-minutes)**
dans le guide les déroule :
1. **L'agent IA** — trouvé, ou à régler (Réglages → Session IA, *Tester l'agent*).
2. **La forge** — GitLab (URL + **access token**, scopes `api` + `read_repository`) **ou** GitHub (**token**, scope `repo`), dossier de clonage. Un bouton **Tester la connexion** par forge. *(Jira : onglet **Jira**, optionnel.)*
3. **Dépôts** — un par un, ou en masse **depuis GitLab** ou **depuis GitHub**. Laisse le **pattern vide** pour prendre **toutes** les MR, ou mets un fragment (`PROJ-`) pour ne garder que ces branches. La case **récupérer les MR**, cochée par défaut, se décoche pour les dépôts dont tu ne relis pas les merge requests.
4. **Ce que ton équipe utilise** — Jira, Jenkins, Docker, des environnements : ce qui est coché déplie son menu, le reste reste replié (Réglages → Général → Menus pour changer d'avis).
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
versionnée — dont une version en attente de validation, un chemin non vérifié et un écart signalé — et un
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

## Les onglets

**Neuf onglets**, dans une barre latérale — plus ceux qu'ajoutent tes plugins installés (Jenkins, Docker et Liens sont livrés comme plugins — voir plus bas) — détail de chacun dans le **[Guide complet](./docs/guide.fr.md#les-onglets-en-détail)**, et la **[vérification objective](./docs/guide.fr.md#vérification-objective-vérificateurs)** a sa propre section.
**Ce qui grossit sans limite est tenu.** Les journaux de jobs au-delà de la rétention réglée sont purgés ; une merge request mergée ou close depuis plus d'un second délai garde son dernier rapport et perd les versions précédentes, le diff stocké et son dossier de travail ; les clones que personne n'a fetchés depuis un mois passent au `git gc` ; un clone peut se faire **sans les blobs** (`--filter=blob:none`) pour les prochains dépôts ; et Réglages → Général montre **ce que les données pèsent, par catégorie**, avec un bouton « Nettoyer maintenant ».

**Git démarre replié**, et un onglet Jenkins, Docker ou Liens installé fait de même : ce sont des commodités, et la barre porte d'abord le travail de tous les jours — une case dans Réglages → Général → Menus les ramène pour de bon, et **une porte contextuelle aussi** : « Résoudre dans Git → Merge » sur une merge request en conflit, « Voir les logs » depuis le brief, « ce dépôt a un compose : afficher Docker » sur la ligne d'un dépôt (une fois le plugin Docker installé) — le menu ainsi ouvert reste dans la barre.

- **Reviews** — les trois stades d'une MR (à traiter · reviewées · traitées), review IA notée et versionnée,
  chaque constat **contrôlé dans le code par un second agent en lecture seule avant la note** (la review
  réécrit ensuite son rapport sans les réfutés), re-review incrémentale et **boucle de convergence autonome** (review → correction → re-review jusqu'au seuil).
  La convergence travaille sur la *review* ; la **vérification objective** vient après, sur la merge request
  elle-même — voir le guide.
  Les listes se filtrent par **couleur de note**. On peut **poser une question sur un rapport** —
  pourquoi ce constat bloque, vaut-il pour l'autre appelant — et la réponse arrive sous le rapport
  sans toucher ni à lui ni à sa note. Chaque constat porte ses gestes : demander pourquoi, le faire
  corriger, ou le **mettre en brouillon** seul — une remarque inline non envoyée, à relire dans la
  visionneuse — là où « Mettre en brouillons » les pose tous —, ou le **rejeter**, raison obligatoire :
  il ne revient plus aux passes suivantes, ni « Corriger » ni Converger ne le traitent, et le rejet est
  partagé avec la MR.
  Un rapport se **publie en commentaire sur la MR** d'un bouton — et un réglage le fait automatiquement à la
  fin de chaque review, décoché par défaut parce qu'écrire sur le travail des autres est une décision ; quand
  l'équipe partage un dépôt de données, un second bouton en publie le **lien** plutôt que ses six cents
  lignes — un seul exemplaire, relu par tous au même endroit, et ce commentaire peut compter les constats
  de la passe (`{blockers}`, `{majors}`, `{minors}`). Et le verdict que la forge lit elle-même : un bouton **Approuver** (approbation GitLab, review `APPROVE` GitHub — jamais une rafale de commentaires inline), **Résoudre / Rouvrir** sur chaque fil de discussion, et la **CI de la forge** (pipeline GitLab avec la couverture de tests qu'il déclare, checks GitHub) en badge sur chaque carte, à côté des **reviewers demandés**, des **assignés** et des **👍** que porte la forge — et dans l'en-tête du rapport un **bouton 👍** qui dit ce compte et si le tien y est, et pose ou retire le tien sur la forge (award emoji GitLab, réaction `+1` GitHub), lu à l'ouverture du rapport, jamais pour toute la liste. Une merge request **en conflit**, ou simplement **en retard sur sa cible** (la carte dit de combien de commits), porte `Mettre à jour avec l'IA` : une session de codage pré-remplie fusionne la cible dans la branche, résout les conflits et les commite — des commits ajoutés, pas d'historique réécrit, donc pas de force push — sans pousser : tu relis, puis tu pousses. Le brief du matin compte ce qui est **prêt à merger** — note au-dessus du seuil, vérification verte, aucun ticket en travers. Rien n'est mergé : l'outil dit combien n'attendent qu'une décision. Deux merge requests ouvertes du même dépôt qui modifient les **mêmes fichiers** le disent sur leur carte — `croise !214 · 3 fichiers · 2 j`, les chemins communs dans un panneau — avant que la forge ne parle de conflit : un fait calculé depuis les listes de fichiers relevées à la découverte, sans IA, sans verdict ; le brief du matin liste les paires. Et chaque carte compte les **fichiers de test** que la merge request modifie — `14 fichiers · 0 test`, accentué quand le code change sans un test, par motifs de chemin, sans prétendre à une couverture — et les **dépendances** qu'elle ajoute — `+2 dépendances · 1 majeur`, lues dans le diff de ses manifestes (`package.json`, `go.mod`, `pom.xml`…) gardé au relevé des fichiers, sans verdict — et, si tu actives le **contrôle au registre** (décoché d'office ; c'est le seul appel qui parte ailleurs que vers ta forge et Jira), `· 1 inconnue` quand le registre public ne connaît pas ce nom. Une merge request dont la branche embarque les commits d'une autre merge request ouverte dit `contient !214` — et l'autre `contenue dans !219` — avec le diff propre dans un panneau : l'ordre de merge, lu sur la carte, d'après git seul. Et un mois plus tard, l'outil dit si un rapport au vert a tenu : `retouchée par !230 · 3 j · 23 lignes` sur la carte d'une merge request mergée dont une autre a réécrit le code dans la fenêtre — `git blame` sur les lignes retirées, un fait, jamais un verdict —, requalifiable à la main, et dans Stats la table **Note contre retouche**, par tranche de note, jamais par personne. Avec [sem](https://github.com/Ataraxy-Labs/sem) installé (décoché d'office), une review reçoit aussi la **carte des entités** — les fonctions qu'elle modifie, leurs appelants hors du diff et les tests qui les atteignent — dans le prompt et dans un onglet **Entités** du rapport. Une merge request mergée dit aussi dans quelle version elle est sortie — `dans v4.1.0`, le premier tag qui la contient, ou `pas encore tagué` — lu dans le clone, sur sa carte et sur son ticket Jira.
- **Supervision** (dernier sous-onglet de Dev IA, une pastille orange au menu qui compte ce qui t'attend — la même liste que « Ce qui t'attend » du brief et « T'attend » du Live) — la vue qu'on laisse ouverte le matin : ce qui t'attend (questions, plans, chaînes de validation arrêtées avec leur raison, erreurs), ce qui tourne, ce qui a abouti, chaque session dessinée en **pipeline** — un rail avec un nœud par phase : code et push avec sa merge request, convergence avec sa dernière note et la courbe vers l'objectif, une grille des vérificateurs sur la base, la branche et le diagnostic, le test de couverture, validée —, la phase active qui tourne ou respire avec depuis combien de temps elle tourne ou attend, chaque phase qui se déplie en ses étapes, un pipeline entier par dépôt (validation comprise), et **Continuer** quand elle s'arrête sur une étape (une session déjà poussée reçoit après coup sa chaîne de validation et son scénario attendu, enregistrés seuls ou démarrés tout de suite) ; la même frise est sur chaque carte de Codage et de Codage sur dépôt local, suivie en direct — et **Lancer ma journée**, une session de codage par ticket Jira coché, ses dépôts et sa demande lus dans le ticket ou saisis dans la fenêtre à côté du contenu du ticket et des dépôts qu'il cite, lancées ou enregistrées une par une, supprimables avec les autres sessions du même ticket, la chaîne de validation reprise d'une session modèle.
- **Dev IA** — sessions de codage automatisées (l'IA code, commite, pousse, ouvre la MR, et — au bout d'une chaîne de validation toute verte — écrit les tests que tu as décrits là où ils vivent : dans la MR, ou dans ton dépôt de tests par une merge request en brouillon, écrite par une passe neuve qui tourne dans ton clone local et lit la fonctionnalité sur ses branches, en place ; puis chaque vérificateur est rejoué, un à la fois par dépôt, les prouve et passe cette merge request prête), **codage sur dépôt local** — dans le même onglet Codage, une bascule Forge / Local dans la fenêtre et un filtre sur la liste — (avec, en option, commit, push, merge request, **convergence** — à la création ou plus tard depuis la carte — et une **chaîne de validation** sur la branche poussée, menée par une session de validation sur le dépôt reconnu du dossier ). Une branche qui reste rouge à la chaîne de validation se fait **corriger par l'agent** depuis la carte ou la frise, même après ses deux tours de diagnostic — son prompt s'affiche d'abord, pour y ajouter tes directives ; s'il ne pousse rien (les tests passent chez lui), la branche est rejouée une fois sur les mêmes commits et la chaîne avance. Une branche **en retard sur sa base** se **met à jour avec la base et se relance** : merge propre poussé sans IA, conflits résolus par la session. La **session de codage partagée** d'un collègue se **reprend sur ce poste** : une session neuve, à toi, sur la tête de sa branche telle que la forge la donne, dont l'agent reçoit tout l'historique de la sienne — jamais résumé — puis ta consigne ; sa session n'est pas touchée et les deux cartes disent la filiation. Quand une MR mergée doit être reprise, **Reprendre après merge** poursuit la même session d'agent sur une nouvelle branche de travail, créée depuis celle où l'on a mergé, pour pousser et ouvrir une nouvelle MR — la MR mergée reste sur la ligne en « MR précédente ». Chaque ligne de projet dit combien pèse le contexte de sa session d'agent (`contexte 142k / 200k`, orange passé 70 %), lu dans le flux de Claude ou le journal de session de Copilot. Une session née d'un ticket Jira propose aussi les commentaires du ticket dans ses suivis : le coché s'écrit dans le suivi en texte modifiable, ses captures jointes (ticket inconnu : on saisit sa clé une fois). Une session de codage ou d'exploration peut aussi **se répéter** (« Répéter » : chaque jour, certains jours de la semaine ou chaque mois, avec des raccourcis et la prochaine échéance affichée en direct) : elle devient un modèle dans **Dev IA → Récurrentes**, et chaque échéance crée une session neuve — sa branche datée, sa MR, son rapport — qui part seule ; une échéance est sautée tant que la précédente tourne, et en option quand aucun commit n'est arrivé depuis ; les N dernières sessions sont gardées, et toute carte de session se **rend récurrente** avec ↻. Une session de codage note le commit d'où elle est partie : **Rejouer** relance son prompt initial (pièces jointes comprises) avec un autre agent ou modèle, sur une branche `-replay` créée depuis ce commit — le même code, pour comparer.
  (avec retour de l'IA et demande de correction), **exploration** de code en lecture seule et **questions
  libres** posées hors de tout dépôt (gardées, libellées, reprenables) ; les dépôts d'une session se
  **nomment dans la demande** (`&&tarification:feature/x` ajoute le dépôt et sa branche au fil de la frappe,
  `&&tarification:feature/x<develop` la crée depuis `develop`, `&&*:feature/x` pose la même branche sur
  tous, les jetons partent avant l'envoi — écrits dans la description ou le commentaire `#tech` d'un ticket
  Jira, ils posent les dépôts de la session qui en naît, et ses lignes `&&> …` écrivent la demande ;
  **Ajouter des commentaires** liste les commentaires du ticket à cocher, et les cochés rejoignent la
  demande) ;
  *du prompt à la MR convergée* en un bouton. Sur une session multi-dépôts, chaque projet se lance — et se
  fait corriger — **séparément**. La dernière itération garde **le diff de ce qu'elle a changé** — hors
  dépôt compris, où un dépôt de suivi tenu hors de ton dossier remplace la branche absente : relire
  ton dernier suivi n'oblige plus à tout relire. Une session — codage, exploration ou hors dépôt —
  se **programme aussi à une date et une heure** depuis la même modale (« Créer et programmer »),
  et un suivi en attente de même (« Ou l'envoyer le… ») : la carte porte la date avec une croix
  pour l'annuler, lancer à la main l'annule aussi, et la date est celle de *ton* poste — c'est
  lui qui lance, et il rattrape le lancement s'il était éteint à l'heure dite. Un suivi peut s'**écrire
  pendant que la session tourne** et attend sur la carte — ou part de lui-même à la fin si tu coches la
  case. **« Un seul agent pour tous les dépôts »** : un agent travaille dans tous les dépôts de la session à la fois, chacun dans son sous-dossier — il peut corriger une librairie interne puis revenir au projet —, et chaque dépôt modifié garde son commit, son push et sa MR (un dépôt non touché passe *inchangé*) ; aussi pour les dossiers locaux. Les sessions terminées se **rangent** sans être supprimées. **« Planifier d'abord »** — sur dépôt ou
  hors dépôt, dossier par dossier —, avec une étape **Plan** sur la frise du déroulé : la première
  passe lit et rend un plan, on le lit, on envoie des retours qui le font réécrire par la même session
  (depuis la carte ou depuis la vue du plan elle-même), et **« Approuver et coder »** reprend cette session
  pour le réaliser. Pendant qu'une session tourne, le champ de suivi propose **« Stopper et reprendre avec
  cette consigne »** — la passe s'arrête, la consigne repart dans la même session. Des **projets liés en
  lecture seule** donnent à une session de codage le contexte d'autres dépôts — l'IA lit leur API, leur
  schéma, leurs contrats — sans jamais pouvoir les modifier. Le journal des jobs garde ses lignes courtes,
  et chaque message d'agent tronqué ou chaque `Edit` porte un **« … voir »** qui ouvre le texte entier ou
  le diff. Les jobs qui touchent des dépôts différents **tournent en parallèle d'eux-mêmes**, ceux lancés à
  la main d'abord.
- **Pipelines** (expérimental, à cocher dans Réglages → Général ; un sous-onglet de Dev IA, avec au menu le nombre de ce qui t'attend) — quand l'enchaînement voulu n'est pas celui d'une session, **dessine-le** : des nœuds posés sur un canevas et reliés par des flèches, chaque nœud une opération que Mergerie sait déjà faire — Codage, Review, Convergence, Vérification, Diagnostic, Tests, Agent, Git, Merge request, Jira, Sortie —, plus Condition, Approbation et Pour chaque, derrière un déclencheur (Manuel, Horaire, Événement, Ticket). Un plugin activé peut ajouter ses propres nœuds, marqués `⧉` : **Notification Teams** et **E-mail Outlook** (jenkins-teams-notify), et **Build Jenkins** (jenkins), qui attend le verdict du build. Une flèche part d'une **issue** (`fait`, `échec`, `vert`, `branche cassée`…) ; une flèche qui revient est une **boucle**, bornée par un nombre (`↺ ×3`) ; un nœud lit ce qu'un nœud en amont a rendu par `{{noeud.sortie}}`. Chaque élément de la palette a son `?` : à quoi il sert, quand ne pas l'utiliser, ce qu'il écrit ailleurs. **Lancer…** montre le formulaire du déclencheur et le canevas, ajustable pour ce lancement seulement ; le lancement est le même dessin, en direct, chaque nœud ouvrant son objet habituel (la session dans Dev IA, le rapport dans Reviews, la vérification). Il ne s'arrête jamais en silence : une question d'agent, une base cassée, un conflit de merge ou une approbation le posent sur **À toi**, avec la réponse sur place — rejouer un nœud, le passer, accorder une passe à une boucle, modifier la suite, relancer avec modifications. Un pipeline qui part tout seul a ses plafonds, ne se déclenche jamais sur ses propres événements, et doit avoir **Écritures autorisées** coché pour commenter, merger, taguer, changer un statut — et pour tout ce qui pousse sur une branche (Codage, Convergence, Tests, Diagnostic, une commande git) : sous un déclencheur Événement, cette branche peut être celle d'un collègue. Trois modèles à dupliquer (**Ticket → MR prête**, **Nouvelle MR → review + vérif**, **Release nocturne**) ; **Partager avec l'équipe** pose un pipeline dans le dépôt de données partagé, où tout le monde le modifie (son déclencheur arrive désarmé, ses lancements restent sur chaque poste), et l'export / import JSON en passe un sinon. Pas besoin de Codage pour **écrire les tests de la merge request d'un autre** : pars de la merge request (ou de dépôts avec une branche chacun), Vérification → Tests, et le pipeline rend la merge request de tests sans toucher à la branche du développeur. Il s'ajoute à la fenêtre de session, à la Supervision et aux sessions récurrentes — il n'en remplace aucune. Voir le [guide](./docs/guide.fr.md#pipelines).
- **Agents** — des **profils de session** : un rôle, un périmètre, des outils, des skills, une sortie, parfois un horaire. Deux exemples livrés — l'**enquêteur d'incident**, qui trouve dans quel dépôt et quel fichier vit le code désigné par une trace, et le **documentaliste**, qui tient la carte des services dans une page de notes — avec un schéma « qui appelle qui » et, pour chaque dépôt, son schéma de base lu dans les migrations. Et les **agents de domaine** : on donne un sujet, le cartographe écrit la carte du sujet à travers les dépôts — chemins vérifiés un par un, âge de la carte compté sans IA, mise à jour relue et validée — et, sur demande, ses **workflows dessinés en diagrammes d'état** (déclencheur, étapes, décisions, fins), chaque étape rattachée à une ligne de code que Mergerie rouvre, sous une **vue d'ensemble** qui dessine chaque composant du sujet une seule fois, en couloirs par couche (écrans, API, asynchrone, données, externe), avec le chemin numéroté du workflow choisi — exportables en une page HTML à partager, et lisibles en plein écran. Un agent ne pousse jamais et ne publie jamais de lui-même.
- **Vérification objective** — une liste de commandes (`npm ci`, `npm test`) donne à
  une merge request un verdict qui n'est pas un avis : `✓ vérifié`, `✗ 2 tests cassés`, `⚠ base déjà rouge`. Les
  noms des tests cassés sont lus de la sortie **TAP** ou d'un rapport **JUnit** quand il y en a. Des merge requests
  de dépôts différents qui ne tiennent qu'ensemble se **vérifient ensemble**, et un clic ouvre une session de
  correction qui les couvre toutes. Un vérificateur peut aussi **partir tout seul sur chaque nouvelle merge
  request** des dépôts qu'il couvre : le verdict attend alors sur la carte, et « Voir le résultat des
  vérificateurs » ouvre ce qui a tourné, sur quels commits, et ce que les commandes ont répondu. Un rouge ou une
  erreur se **relance depuis son rapport** ; une commande cochée **« Ne pas rejouer »** qui avait réussi n'est alors
  pas relancée si les commits n'ont pas bougé (« Tout relancer » rejoue tout).
  Les commandes tournent **sur l'hôte** : qui veut un conteneur écrit `docker compose run --rm app npm test`
  dans la ligne elle-même, et le formulaire **propose des lignes exactes** d'après ce que le clone déclare —
  scripts npm, pnpm ou yarn, composer, cibles du Makefile, pytest et tox, `go test ./...`, `cargo test`,
  Maven, Gradle, `dotnet test` — avec leur variante `docker compose run` quand un fichier compose est là.
  Un run lancé à la main voit ton `HOME` **et le dit** au moment du clic, avec une case **HOME jetable**
  mémorisée par vérificateur. Pendant une boucle de convergence, le vérificateur tourne après chaque passe
  et son verdict s'affiche sur le panneau — une information à côté de la note, jamais une condition de sortie.
  Ce n'est pas un onglet : ça vit dans *Reviews* et *Réglages*.
- **Notes** — les post-it du quotidien, gardés dans l'outil : pages de notes en Markdown — avec des **sous-pages** (un
  niveau, pour qu'une page générale porte le détail de chacun de ses points) et des **diagrammes Mermaid**
  rendus sur place, la bibliothèque livrée dans le dépôt et chargée seulement quand une page en contient —,
  un **mode plein
  écran** qui retire la colonne des pages pour lire sans distraction, en gardant Rendu / Deux colonnes /
  Markdown à un clic, todos priorisées dont
  l'échéance sert de **rappel bureau**, et un **brief du matin** qui ouvre la journée sur **cinq lignes « à
  faire maintenant »**, rangées par ce que coûte l'oubli — session bloquée sur une question, remarques jamais
  envoyées, vérification rouge… —, le reste en compteurs qui se déplient, **mes** merge requests seulement si
  je veux, une croix sur chaque ligne pour l'en retirer pour de bon, et une pastille dans l'en-tête qui le rappelle depuis n'importe quel écran ; le tout calculé en
  local et **sans aucun appel IA**. `!214` et `PROJ-720` écrits dans une note deviennent des liens, et une merge request ou un
  ticket s'ajoute aux todos d'un clic. Un quatrième sous-onglet, **Période**, reconstruit une fenêtre de dates depuis la forge et les clones — ce qui a été mergé, ce qui est arrivé, et surtout les commits entrés dans une branche **sans merge request** — pour qu'un retour de congé soit une liste à vider, pas une masse à trier ; une merge request déjà mergée se relit a posteriori, par ses SHA. En pied : le pipeline rouge d'une branche surveillée, les tickets Jira qui ont bougé, ce que Mergerie a fait seul pendant ce temps, et un résumé IA en option (un appel).
- **Chantiers** — un objectif d'équipe (« Migration PostgreSQL 15 ») qui **relie** ce qui existe déjà — les tickets d'une epic, les merge requests, les sessions, les vérifications, les précisions et les plans — par critères (epics, tickets, préfixes de branche, un périmètre de dépôts qui restreint) et à la main, chaque ligne disant pourquoi elle est là ; ni IA ni réseau pour le calculer, Jira relu seulement à la demande. Sa page dit où on en est, **ce qui bloque** (une question, un plan, une vérification rouge, un conflit, un ticket que rien ne porte) et **ce qui a été décidé** : un journal de décisions transmis à chaque session et chaque review du chantier, sous un budget commun à tous ses chantiers, les épinglées d'abord, « Toujours valable » pour en reconfirmer une. Les décisions viennent de toi, d'une réponse à une question d'agent (« Garder comme décision du chantier »), d'un constat de review que tu contestes (limité à ce constat dans ce fichier, écarté s'il revient) ou d'une proposition de session que tu acceptes. Il garde aussi des **pages Confluence**, et **Demander à l'IA sur la sélection** envoie une question libre avec les MR (rapport et diff de review), tickets et pages cochés — lus une fois, appels annoncés ; l'IA peut te demander une précision avant de répondre. Une pastille ◆ sur les cartes, un filtre dans Reviews et Dev IA, un champ dans la fenêtre de session (et, depuis sa page, une session de codage sur dépôt ou sur dépôt local déjà rattachée, ou **Ordonnancer** : un plan Jira prérempli de ses epics, tickets, pages et dépôts, qui reçoit ses décisions — c'est le seul endroit où un plan se crée), une section du brief et la palette y mènent ; **Partager avec l'équipe** pose un chantier et son journal dans le dépôt de données partagé. **Ordonnancer** crée un **plan** pour un **lot de tickets** (une ou plusieurs epics, ou une liste), ouvert à la place de la page du chantier : avec des pages Confluence, des dépôts lus chacun sur sa branche, un complément et des pièces jointes, l'IA rend l'**ordre de réalisation** (numéro, libellé et état venus de Jira ; un ticket terminé en sort, un ticket en cours passe en tête), une **spécification fonctionnelle** détaillée du lot (parcours, règles de gestion, critères d'acceptation, points ouverts), ce qui **manque** à chaque ticket — publiable en commentaire après aperçu, republier met à jour le même — et les **tickets à créer** ; le **prompt final** se relit et se retouche avant de partir, l'analyse tourne en arrière-plan avec ses questions, se rejoue en versions, se met à jour d'un clic quand les tickets ou les pages bougent (« Relire Jira et Confluence », sans IA si rien n'a changé), et s'exporte en Markdown, Word ou PDF. Voir le [guide](./docs/guide.fr.md#chantiers).
- **Jira** — tes tickets récupérés automatiquement, détail + pièces jointes, tickets liés (groupés par relation, ouverts sans quitter l'onglet), changement d'état et commentaires ; **tickets surveillés** (affectés ou non) avec notification à chaque changement d'état, et une pastille au menu = tes tickets en cours. **Précision technique** : pour un ticket que le PO a écrit sans le où ni le comment, l'IA lit le ticket, son epic, des pages Confluence et le code des dépôts que tu choisis (chacun sur **la branche** de ton choix, celle par défaut si tu la laisses vide), te pose les questions que toi seul peux trancher, et propose une précision en six sections que tu ajustes (suivi ou à la main) et postes en commentaire — reposter met à jour le même commentaire ; une epic précise tous les tickets cochés, et une précision validée pré-remplit une session de codage. Un onglet **Analysée** liste les tickets déjà précisés, et « Mes tickets » peut se filtrer dessus. Un sous-onglet **Stats** compte un ensemble de tickets sous les mêmes filtres que Mes tickets (indépendants) : bugs, US, US liées à un bug et la part de chaque statut — sur l'ensemble entier (le serveur pagine la recherche), pas sur les cent premiers ; ce qui compte comme bug ou US est un réglage d'équipe.
- **Git** — opérations multi-dépôts (branches, tags, commandes git) sur les deux forges, un **merge de
  branche à branche avec résolution des conflits à l'écran** (les deux versions l'une sous l'autre, datées à l'heure
  près, garder l'une, garder les deux, écrire soi-même — ou **demander à l'IA** une proposition pour chaque
  conflit de chaque fichier en un seul job, avec sa raison, que tu valides une par une ; une vue **plein
  écran** met les versions côte à côte et saute de conflit en conflit ; puis commit et push, chacun derrière
  sa confirmation),
  explorateur de branches avec une **chronologie** des branches et des tags sur 1, 3, 6 ou 12 mois (un clic sur une branche y récupère `main` s'il n'y a pas de conflit, ou la supprime), recherche de refs (et, sur les dépôts trouvés : supprimer la branche partout, ou vérifier les conflits de chacun vers une branche cible puis merger ceux qui passent), **tags par période** (tous les tags posés entre deux dates,
  tous dépôts confondus, copiés en tableau prêt pour Teams, ou transformés en préparation de vérification), **préparations de vérification** (des dépôts sur
  une branche ou un tag, des vérificateurs lancés l'un après l'autre en arrière-plan, arrêt au premier rouge,
  chaque verdict sur la carte, et « Se positionner » qui met tes clones locaux sur ces refs) et **comparaison de deux dépôts** (sans histoire
  commune nécessaire), suppressions **restaurables**, tout **avec aperçu** ; et un **client git sur tes projets
  locaux** (*Dépôt local*, plusieurs ouverts côte à côte en onglets, aussi dans une fenêtre par-dessus n’importe quel écran — bouton de l’en-tête ou Ctrl+Shift+G) : changer de branche, fichiers en cours et leur diff, annuler un ou plusieurs
  fichiers, indexer, commiter, pousser, stash, **chronologie** des branches et des tags (créer, supprimer et pousser un tag, récupérer une branche dans une autre, supprimer une branche), actualiser depuis origin avec prune depuis l'en-tête, **une recherche dans le contenu de tous les fichiers** (casse, mot entier, expression régulière, filtre de chemins), historique — les branches et tags qui contiennent chaque commit, se placer sur un commit, y brancher, revert,
  reset —, **l'arbre du dépôt** (le statut de chaque fichier, son contenu coloré sur le disque ou sur une
  autre branche, son historique), **l'historique d'un fichier** (renommages suivis, branches et tags qui contiennent chaque version, récupérer une version), **merger une branche**
  et **résoudre les conflits dans un outil à trois volets à la IntelliJ** (ta version, le résultat éditable,
  la leur ; flèches par changement, « les deux », changements sans conflit appliqués d'office), puis
  terminer ou abandonner le merge, le rebase ou le stash ; chaque geste qui jette du travail étant d'abord
  sauvegardé et rétablissable.
- **Docker** *(un plugin : [docker-mergerie](https://gitlab.com/amady/docker-mergerie), à installer depuis Réglages → Plugins)* — état des projets compose (drift `.env`, santé), actions par lot, **logs live** multi-containers,
  badges d'erreur dans le menu.
- **Plugins** — étendre Mergerie sans toucher à son cœur : un plugin est un dossier avec un manifeste et un
  `activate(ctx)`, où `ctx` est une API fermée et documentée (réglages, secrets, ses propres tables, routes,
  tâches, événements, un onglet, des actions sur les merge requests, une section du brief, des notifications).
  *Réglages → Plugins* les active ou les désactive sans redémarrer et installe un plugin tiers depuis un dossier
  ou une adresse git, dans son propre worker. Docker, Jenkins et Liens sont des plugins tiers, chacun dans son dépôt ; `plugins/hello` l'exemple
  minimal. Écris le tien avec le SDK : [docs/plugins/README.md](docs/plugins/README.md).
- **Jenkins** *(un plugin : [jenkins-mergerie](https://gitlab.com/amady/jenkins-mergerie), à installer depuis Réglages → Plugins — un poste existant retrouve son URL, son jeton et ses jobs liés dès qu'il est installé)* — l'état de tes jobs CI et leur lancement, sans quitter l'outil : tous les jobs que ton compte
  voit, groupés par dossier, avec une recherche (une installation d'entreprise en porte des centaines) et un
  filtre sur ce qui ne va pas. L'historique d'un job se lit run par run, **avec les paramètres de chacun**.
  Lancer demande toujours confirmation et nomme le job ; un job paramétré ouvre sa page, pour voir ce qu'on
  s'apprête à envoyer. Rien n'est interrogé en boucle : l'écran demande quand on ouvre l'onglet.
- **Liens** *(un plugin : [link-mergerie](https://gitlab.com/amady/link-mergerie), à installer depuis Réglages → Plugins — un poste existant retrouve sa grille, ses liens libres et leur ordre dès qu'il est installé)* — les liens de travail que les marque-pages ne savent pas structurer : une **grille services ×
  environnements** (des adresses écrites — aucune devinée depuis une autre), où une case montre ses trois
  plus ouvertes et ouvre le reste dans un panneau ancré sur elle : la hauteur d'une ligne ne dépend plus de
  son contenu. On ajoute en **collant** — une URL par ligne, et l'outil propose le nom, le service et
  l'environnement, jamais en silence et jamais dans une colonne « probable ». Les liens libres forment une
  liste compacte retrouvée par tag, et une **palette globale** (`Ctrl`/`Cmd`+`K`) cherche d'un coup dans les
  liens, les MR, les tickets, les notes et les todos, classés par frécence. Un service associé à un dépôt pose
  ses boutons directement sur ses merge requests, y compris des liens **templatés** (`{env}`, `{branch}`,
  `{mr_iid}`) résolus au clic. Les favoris Chrome s'importent avec aperçu.
- **Live** — ouvert par le bouton de l'en-tête (ou `#/live`) par-dessus l'application : un écran « salle de contrôle » à laisser ouvert sur un second écran, qui bascule tout seul, zone par zone : agents au travail avec leur journal et une fin estimée — une ligne par dépôt pour une session à plusieurs dépôts, les suivants annoncés sous *Ensuite* — merge requests qui bougent en cartes compactes (une marque *agent* quand une session d'agent l'a ouverte), dans la moitié haute de leur zone à la place d'*À l'affiche* — vérifications avec leurs verdicts précédents, et dix dernières minutes avec leur pouls minute par minute quand quelque chose tourne, la file des merge requests à traiter toujours visible, colorée selon leur âge ; sinon, le replay de la dernière journée active (une icône par type d’événement : ouverture, merge, review, vérification, session d’agent), les dépôts en aquarium vivant — un poisson qui nage par dépôt, dont la taille, la nage, la couleur, le banc, les bulles et un requin qui rôde (halo rouge et nom en rouge pour une MR en conflit) disent chacun un chiffre de la semaine, et qui réagit au replay (un « i » en donne la légende ; il reste en fond, atténué, derrière les agents au travail) —, qui s'anime au rythme du replay et éclaire le dépôt survolé, une rangée *À l'affiche* de deux fiches qui tourne au-dessus de l'open space des agents — un bureau par session d'agent, nommé par son dépôt ou, hors dépôt, par son dossier, vu de dos, qui écrit, lève la main quand il attend une réponse, boit un café une fois son travail livré, lève les bras sous les confettis quand il est mergé, une lampe rouge en erreur, une exploration qui parcourt une arborescence, une question libre qui réfléchit le menton dans la main, une ampoule allumée quand l'une ou l'autre a répondu, une chaise vide une fois fini (survoler une session dans *Agents au travail* encadre son bureau, et inversement) ; quand SA merge request bouge, son bureau s'éclaire et joue l'étape — installé devant le diff, relecture à la loupe, la note en grand, les confettis au merge — avec la merge request dans une bulle (celle d'un collègue a sa carte, jamais de bureau) — et les comptes à rebours de ce qui arrive — et, dans la moitié droite du bandeau du haut, un quiz continu sur les dépôts (l'étape manquante d'un workflow, où vit ce code, à quel workflow appartient cette règle, des étapes à remettre dans l'ordre, le fichier brûlant du mois, qui appelle qui), qui se répond seule au bout de 30 secondes avec la ligne de code ou la carte qui la prouve. Il tient dans l'écran dès 1280 × 800, sans défiler. Aucun interrupteur, aucun nom, aucun coût, aucun appel à Jira.
- **Stats** — quatre sous-onglets, une question chacun : **Vue d'ensemble** (un bandeau de six tuiles et
  l'activité des dépôts), **Flux** (reviews par semaine, délai de cycle, tableau par projet), **Qualité**
  (notes, retouches, taux de vert, **les constats qui reviennent** — le même constat relevé sur trois merge
  requests d'un même dépôt — ou, dans une seconde carte, **d'un dépôt à l'autre** — se transforme en règle de
  review d'un clic) et **Coût** (tokens, **les cinq sessions les plus coûteuses**, reviews et agents).
  Chaque nombre est une porte : il ouvre Reviews filtré sur ce projet, au bon stade.
- **Réglages** — connexions GitLab / GitHub / Jira, dépôts (chacun peut cesser de fournir des MR tout en
  restant utilisable pour git et les sessions de codage), règles de review, **review automatique des merge
  requests à l'arrivée** et **re-review automatique quand un rapport se périme** (toutes deux plafonnées et
  décochées par défaut), **publication automatique du rapport sur la MR**, templates de prompt, thème et
  langue, règles de review pouvant être **limitées à un dépôt**, et cases cochées d'office d'une nouvelle session. Chaque champ porte un badge **« équipe » / « ce poste »** : gabarits de prompt, seuils et politiques décrivent l'outil, tandis que les jetons d'API, le dossier de clonage et la langue n'appartiennent qu'à ta machine — et sont rangés à part. Désigne un dépôt git et une **équipe partage le travail accumulé** — règles de review, vérificateurs, agents et leur carte du code, et les pages de notes, sessions et todos que tu coches — chacun gardant son instance, ses jetons et son abonnement IA. L'écran **suit le travail de l'équipe** après une synchro — une MR reviewée par un collègue change de stade sous tes yeux, tandis que la marquer « traitée » ne la sort que de ta propre file — et chaque élément partagé dit **« partagé par Claire »**. Ce qu'on écrit sans destinataire (une session, une question, un brouillon) reste à soi tant qu'on n'a pas dit le contraire. **Groupes de dépôts** : vingt micro-services qui partagent les mêmes règles de review, vérificateurs, gabarits de prompt et consignes les portent une fois, sur un groupe qui voyage avec l'équipe — et une pastille par groupe remplit une session, une action Git ou la couverture d'un vérificateur avec tous ses membres.

Partout : `Ctrl`/`Cmd` + `K` ouvre une **palette de commandes** (sauter à un onglet, une MR, une session
en tapant son nom — `!217` ou `PROJ-1408` tapés seuls y vont directement), `j` / `k` parcourent la liste
courante, `v` / `c` / `m` / `x` agissent sur la carte au focus, `?` liste tous les raccourcis. **Toute
fenêtre où l'on saisit se réduit** dans le bas du menu par un `—` : on va vérifier un nom de branche ou
un ticket sans perdre ce qu'on écrivait, et on la reprend telle quelle — champs, curseur et onglet
compris. L'outil rouvre sur l'onglet et le stade que tu as quittés, et le panneau de rapport ouvre sur
**ce qui a changé depuis ta dernière visite**.

**Les onglets se parlent.** Une todo liée à une merge request se coche quand celle-ci est mergée ;
le dernier build Jenkins qui porte une branche s'écrit sur la carte de sa merge request ; un ticket
passé « en revue » fait remonter ses merge requests ; une exploration se transforme en session de
codage **dans la même session d'agent** ; les branches des merge requests mergées se ramassent en
un lot ; et une vérification qui tourne « in place » dit l'état des services Docker avant de partir.
Le rapport d'une review dit **quelles notes le citent** et **quelle carte de domaine il touche** — et
donne cette carte à l'IA comme contexte de review ; un verdict rouge laisse une todo et, si tu le
demandes, un commentaire sur le ticket Jira ; une console Jenkins en échec et une vérification rouge
ouvrent l'**enquêteur d'incident**, la trace déjà dans la demande ; et le brief du matin rattrape **le
merge laissé à moitié la veille**, les opérations Git qui ont échoué et les conteneurs tombés — ces
derniers surveillés par le serveur lui-même, comme la fin d'un build Jenkins lancé d'ici, pour que ça
t'atteigne l'onglet fermé.

Les badges signalent le **travail en attente** (MR à traiter, sessions non lancées), pas des totaux.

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
du poste ; invalide ou expirée, elle passe le poste en consultation seule.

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
