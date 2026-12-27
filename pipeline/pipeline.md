# Mergerie — Pipelines : enchaîner soi-même les opérations (spec)

28 nov. 2026 · périmètre décidé : une fonctionnalité de plus, les autres restent

## Intention

Mergerie sait déjà enchaîner, mais **en dur** : une session de codage déroule
`coder → pousser → converger → chaîne de vérificateurs → diagnostic → tests → validée`
(`src/jobs/workflow.js`, `chaine-verif.js`, `chaine-scenario.js`), une préparation de Git → Vérificateur
déroule ses vérificateurs dans l'ordre (`plan-verif.js`), une récurrence relance une session à heure fixe
(`recurrences.js`). Chaque nouvel enchaînement a coûté un module, une table et un écran.

Un **pipeline** est le même mécanisme rendu à l'utilisateur : il choisit des **nœuds** — les opérations
que Mergerie sait déjà faire —, les relie, et le lance sur une entrée (un ticket, une branche, une merge
request). Exemples visés :

- ticket Jira → codage → review → **codage des retours** → vérificateurs → MR prête → ticket « En review » ;
- nouvelle merge request d'un dépôt → review → vérificateur → commentaire sur la MR ;
- chaque nuit : merge `develop → release` sur six dépôts → vérificateurs → tag (c'est le point
  « Orchestrated multi-repo releases » de ROADMAP.md ; lancer ensuite un job Jenkins : le nœud de plugin
  « Build Jenkins », §12) ;
- console Jenkins rouge → agent *incident investigator* → page de notes + todo.

Règles produit :

1. **Un nœud n'invente aucun moteur.** Il appelle un noyau existant (`creerTask` + `startTaskJob`,
   `reviewMr`, `convergeRun`, `creerVerification`, `gitmerge`, `gitops`, un profil d'agent…) et l'objet
   qu'il produit est l'objet habituel : une session dans Dev IA, un rapport dans Reviews, une vérification
   avec son verdict. Le pipeline ne fait que **lancer, attendre, passer les sorties**.
2. **Tout passe par la file de jobs.** Mêmes clés de conflit (`repo:<id>`, `dir:<chemin>`, `verifier:<id>`),
   même plafond de 3 jobs, même Stop. Deux branches du pipeline sur des dépôts disjoints tournent en
   parallèle d'elles-mêmes ; sur le même clone, elles se suivent. Rien à déclarer.
3. **L'état d'un nœud qui tourne se déduit, il ne se stocke pas** (comme `etatEtapes` de `plan-verif`) :
   c'est celui de l'objet qu'il a lancé. Un redémarrage du serveur ne perd rien. Seul le **résultat** d'un
   nœud terminé est figé (voir « Le moteur »).
4. **Un pipeline s'arrête sur « À toi », jamais en silence** : question d'agent, base cassée, conflit de
   merge, approbation demandée. Notification + ligne « À toi » de l'onglet Pipelines, on répond sur place, il reprend.
5. **Ce qui écrit chez les autres se coche nœud par nœud** (commenter une MR, merger, changer un statut
   Jira, pousser un tag) — jamais implicite, et jamais dans un pipeline déclenché tout seul sans l'avoir
   coché explicitement.

## Une fonctionnalité de plus : les autres restent, et continuent de marcher

**Décidé (28 nov. 2026)** : les pipelines s'ajoutent aux fonctionnalités existantes, ils n'en remplacent
aucune. Le déroulé d'une session (coder → converger → chaîne de vérificateurs → diagnostic → tests →
validée), le Cockpit, les préparations de Git → Vérificateur, les récurrences, « Lancer ma journée », la
fenêtre de session : **tout cela reste, avec le même comportement.** On implémente les pipelines en
entier, on les teste, on les utilise un temps ; ce qu'on fait ensuite du recouvrement entre les deux se
décidera après, hors de cette spec.

**Le code existant, lui, se modifie librement** quand un pipeline en a besoin — c'est même préférable à
une copie :

- **Sortir une logique d'une route** pour que la route et un nœud appellent la même fonction (l'ouverture
  de la MR d'une session, la validation des champs d'une session — voir « Portes »).
- **Ajouter un paramètre, une colonne, un appel** : le lien vers le lancement sur une session ou une
  vérification, l'appel du moteur quand un job finit.
- **Compléter les écrans existants** : une ligne dans le Cockpit, un badge sur une carte.

La seule contrainte est la **non-régression** : après chaque modification, la fonctionnalité touchée fait
exactement ce qu'elle faisait.

- La suite de tests existante reste verte. Un test existant ne change que si le refactor déplace ce
  qu'il lit (un chemin, un nom) — jamais pour accepter un comportement différent.
- Une logique déplacée est d'abord couverte par un test de bout en bout **sur l'ancien chemin** (la
  route), écrit avant le déplacement s'il n'existe pas.
- Une fonction qui gagne un paramètre garde son comportement quand il est absent.
- Rejeu dans les conditions de la CI avant de dire un lot fini.

Conséquence assumée : pendant cette période, deux façons de faire « ticket → MR vérifiée » coexistent.
La fenêtre de session reste celle du quotidien ; un pipeline sert quand l'enchaînement voulu n'est pas
celui-là.

## Ce qui rendait les types de nœuds bancals : les entrées/sorties

Le brouillon donnait à chaque nœud ses entrées propres (« repo avec base/head », « branche et repo à
vérifier », « branche, repo »). C'est trois fois la même chose. La spec pose **une monnaie commune**, et
les nœuds deviennent composables sans adaptateur.

### Les cinq types de valeurs

| Type | Ce que c'est | Forme |
|---|---|---|
| **`périmètre`** | *où* l'on travaille : la valeur qui circule de bout en bout | liste de `{ repo_id, base, head, head_sha, mr_iid?, mr_url? }` — exactement `task_target` et `verification.targets_json` |
| **`texte`** | du Markdown à donner à lire à un humain ou à une IA | rapport de review, synthèse d'exploration, diagnostic, prompt |
| **`ticket`** | un ticket Jira | `{ key, summary, context }` — ce que rend déjà `POST /api/jira/fetch` |
| **`verdict`** | un résultat objectif | `{ ok, verdict, cassés: [{ test, repo_id }], extrait_log }` |
| **`nombre`** | une note, un compteur | `note10`, nombre de constats bloquants, passes faites |

Un **groupe de dépôts** (`repo_group`) n'est pas un type : c'est une façon de *saisir* un périmètre.

Conséquences :

- La sortie « branche, repo » du Codage **est** un périmètre ; l'entrée de la Review et de la Vérification
  **est** ce périmètre. On relie, c'est tout.
- « Le dépôt qui héberge la logique de vérification » n'est pas une entrée du nœud : le vérificateur le
  porte déjà (`verifier_repo`, et les `positions` pour les dépôts qu'il ne couvre pas). L'entrée se réduit
  à *quels vérificateurs* + *quel périmètre*.
- Un `texte` s'injecte dans n'importe quel prompt par variable : `{{review.rapport}}`,
  `{{verif.cassés}}`, `{{ticket.context}}` (même mécanique que `fillTemplate`).

### Les sorties communes à tous les nœuds

Chaque nœud expose, en plus de ses sorties propres : `statut` (`fait` · `échec` · `à_toi` · `sauté` ·
`arrêté`), `lien` (l'objet créé, cliquable), `durée`. Les conditions se branchent dessus.

## Les nœuds

Trois familles. La colonne « Noyau » dit ce qui existe déjà — un nœud sans noyau est du travail neuf.

### A. Déclencheurs (un par pipeline, premier nœud)

| Nœud | Paramètres | Sorties | Noyau |
|---|---|---|---|
| **Manuel** | un formulaire déclaré par le pipeline : ticket, périmètre, texte libre | ce qu'on a saisi | — |
| **Horaire** | `weekly mon,thu 07:00` ; « sauter si rien n'a bougé » | `périmètre` fixe | `agent/horaire.js`, logique de `recurrences.js` |
| **Événement** | `mr.created`, `review.completed`, `verify.finished`, `converge.finished`, `session.finished`, événements de plugin (`jenkins.job.finished`) ; filtre (dépôt, groupe, branche cible, `ok=false`) | le payload, traduit en `périmètre` quand il porte une MR | `core/events.js` |
| **Ticket** | un ticket passe dans un statut (« À faire → En cours »), ou coché dans « Mes tickets » | `ticket` | `jira_watch` |

### B. Opérations

**1. Codage** — une session de codage (`task`, kind `code`).
- Entrées : `prompt` (texte à variables), `ticket` (facultatif — préfixe le prompt comme aujourd'hui),
  `périmètre` (dépôts ou groupe, branche de départ et de travail pour chacun ; la branche accepte
  `{{ticket.key}}`, `{date}`), dépôts de contexte en lecture seule, profil d'agent / CLI.
- Options : plan d'abord, autoriser les questions, commit, push, **ouvrir la MR** (brouillon ou non).
- **Mode `nouvelle session` ou `suite de <nœud Codage>`** : la suite est un *suivi* dans la même session
  d'agent (action `followup`), sur les mêmes branches. C'est le « codage des retours de review » :
  `Codage → Review → Codage (suite, prompt = {{review.rapport}})`.
- Sorties : `périmètre` (avec `head_sha` et MR), `résumé` (texte), `session` (pour une suite).
- « À toi » : question de l'agent, plan à valider.

**2. Review** — un rapport noté.
- Entrées : `périmètre`, règles/gabarit (par défaut ceux du dépôt).
- Sorties : `rapport` (texte), `note` (nombre), `bloquants` / `majeurs` / `mineurs` (nombres),
  `périmètre` inchangé.
- Options : publier le rapport (ou son lien) sur la MR.
- **Décidé : la Review ne traite que des merge requests.** `reviewMr(repo, mr)` est indexé sur une MR, et
  tout l'onglet Reviews avec lui. Le nœud exige donc un périmètre *avec* MR (le Codage en ouvre une,
  brouillon possible ; ou un nœud Merge request « ouvrir »). Pas de review d'une branche sans MR.

**3. Convergence** — la boucle `review → correction → re-review` jusqu'au seuil (`convergeRun`).
- Entrées : `périmètre` avec MR, seuil, passes max. Sorties : `note`, `passes`, `rapport`, `périmètre`.
- Issues : `fait` (seuil atteint) · `sous le seuil` (passes épuisées) · `échec`.
- Nœud composite, fourni tel quel : on n'oblige pas à dessiner une boucle pour le cas courant.

**4. Vérification** — verdict objectif.
- Entrées : vérificateurs (liste ordonnée, ou un groupe), `périmètre`.
- Options : base puis branche (double run causal) ou branche seule ; essais par côté (2) ; HOME jetable.
- Sorties : `verdict`, `cassés` (noms de tests imputables à la branche, lus du TAP/JUnit —
  `imputable_json`), `extrait_log` (texte), `périmètre` inchangé.
- Issues : `vert` · `branche cassée` · `base cassée` · `échec`.
- Noyau : `creerVerification` + `ciblesDepuisBranches` (marche sans MR). La séquence « l'un après
  l'autre » est tenue par le moteur de pipeline (une vérification par vérificateur, la suivante quand la
  précédente a rendu son verdict) — `chaine-verif`, liée à une session, n'est pas réutilisée.

**5. Diagnostic** — la session qui a écrit le code dit *pourquoi* un vérificateur casse, et corrige si
c'est elle. C'est l'étape 2 de la chaîne de validation, rendue utilisable hors d'elle.
- Entrées : `verdict` (d'une Vérification : il porte la vérification rouge et le nom du vérificateur),
  `session` (un Codage en amont — par défaut le plus proche), méthode : un skill du dépôt de tests (son
  `SKILL.md` recopié dans la consigne) ou la consigne intégrée.
- Ce qu'il fait : le dépôt de tests devient un projet lié en lecture seule de la session, qui reçoit en
  **suivi** l'échec, son journal et la méthode, et rend un bloc `cause` + `preuve`. Cause `branche` : elle
  corrige, commite, pousse.
- Issues : **`corrigé`** (cause `branche`) · **`base`** · **`environnement`** · **`instable`** ·
  **`inconnu`** (pas de bloc rendu) · `échec`. Seule `corrigé` a une suite naturelle (`↺` vers la
  Vérification) ; les autres, non reliées, s'arrêtent sur « À toi » avec le diagnostic à lire.
- Sorties : `cause`, `preuve` (texte), `périmètre` (`head_sha` à jour quand elle a corrigé).
- **Un tour par passage.** Le plafond de 2 tours de la chaîne n'est pas dans le nœud : c'est le `×n` de
  la flèche de boucle. Un diagnostic n'est pas redemandé sur les mêmes commits (une cause « base » ne
  change pas en reposant la question) : le nœud rend alors la même issue, sans appel d'IA.
- Plusieurs vérificateurs rouges : le premier ; les suivants viennent au tour d'après.

**6. Tests** — écrire les tests de ce qui vient d'être codé, là où ils vivent. C'est l'étape 3 de la
chaîne (`chaine-scenario.js`), rendue utilisable hors d'elle.
- Entrées : `session` (un Codage en amont), `périmètre`, **vérificateurs** (ceux dont on déduit les
  dépôts de tests séparés — par défaut ceux de la Vérification en amont), `attendu` (ce qu'il faut
  tester, 4 000 caractères au plus, variables admises : `{{depart.ticket.context}}`), et, facultative,
  un `verdict` rouge → le nœud **corrige** les tests qu'il a écrits au lieu d'en écrire.
- Ce qu'il fait, comme aujourd'hui : la session est reprise pour les tests de **ses** dépôts (commit et
  push, sa MR se met à jour) ; puis une passe d'agent **neuve** par dépôt de tests séparé, dans le clone
  local de l'utilisateur, sur une branche au nom de la session, avec une merge request en **brouillon**.
  Aucune passe ne lance de test ; chaque clone revient où on l'a trouvé.
- Issues : **`écrits`** (des fichiers ont changé : à rejouer par une Vérification) · **`couvert`**
  (l'agent cite des tests existants, chaque chemin contrôlé sur disque) · **`rien`** (ni l'un ni l'autre :
  « À toi » si non reliée) · `échec` (pas de clone local du dépôt de tests, forge non configurée, branche
  du même nom venue d'ailleurs, push refusé).
- Sorties : `périmètre` (les dépôts de la session, `head_sha` à jour), **`périmètre_tests`** (les dépôts
  de tests : branche, MR brouillon), `fichiers` (ajoutés / modifiés par dépôt), `couvert_par` (texte),
  `code_modifié` (du code qui n'est pas un test a été touché — affiché, jamais écrasé).
- **Ce que la chaîne faisait seule, le dessin le dit** :
  - *rejouer les vérificateurs* → flèche `écrits → Vérification`, dont le périmètre est la réunion de
    `périmètre` et `périmètre_tests` (le dépôt de tests est joué sur sa branche de tests) ;
  - *corriger si c'est rouge* → flèche `branche cassée → Tests`, en boucle `↺ ×2` : le nœud reçoit le
    verdict et corrige ;
  - *passer les MR de tests de brouillon à prêtes* → flèche `vert → Merge request (prête)` sur
    `périmètre_tests`.
- Une reprise interne reste dans le nœud (un fichier JSON invalide après écriture : l'agent est relancé
  avec la raison, sans consommer la boucle).

Ces deux nœuds exigent une session : sans Codage en amont (pipeline parti d'une merge request existante),
ils sont refusés à la validation.

**7. Agent** — lancer un profil (`agent` : explore ou code).
- Entrées : profil, `demande` (texte), `périmètre` (facultatif). Sorties : `rapport` (texte) ou page de
  notes. Couvre l'exploration, l'*incident investigator*, le bibliothécaire, les agents de domaine.

**8. Git** — une opération multi-dépôts.
- Variantes : créer une branche, **merger** branche → branche, **taguer**, lancer une commande
  enregistrée (`git_command`). Entrées : `périmètre` + nom de ref. Sorties : `périmètre` mis à jour.
- « À toi » : conflit de merge → ouvre Git → Merge ; option « demander une proposition à l'IA »
  (`merge-ai`), toujours validée à la main.

**9. Merge request** — agir sur la MR du périmètre.
- Variantes : **ouvrir** (pour un périmètre qui ne vient pas d'un Codage — après un merge Git par
  exemple ; une MR déjà ouverte sur la branche est reprise, pas dupliquée), passer de brouillon à prête,
  commenter (texte à variables), **merger**.
- Sorties : `périmètre` complété de `mr_iid` / `mr_url`.

**10. Jira** — lire un ticket, changer son statut, commenter.

**11. Sortie** — notifier (notification de bureau), écrire/compléter une page de notes, créer un todo.

**12. Nœud de plugin** (livré le 19 déc. 2026, d'abord reporté). Un plugin qui a la permission `pipelines`
déclare ses nœuds (`ctx.pipelines.registerNode(spec, start)`, contrat dans `sdk/contract.js`).
- **La déclaration.** Des champs (texte, texte long, nombre, case, choix) et des sorties nommées. Un nœud
  de plugin est une opération : deux issues, `fait` et `échec`. Il écrit dehors sauf
  `writesOutside: false`.
- **Le démarrage.** `start` rend son issue tout de suite, ou `{ wait: true }`. Dans ce cas, le plugin
  rappelle `ctx.pipelines.finish(token, résultat)`, une seule fois : le jeton n'est valable que pour ce
  passage, et seulement tant que le lancement n'est pas arrêté.
- **Ce qui n'est jamais confié au plugin.** Les flèches, les boucles et les garde-fous restent au
  moteur. Les variables sont résolues avant l'appel.
- **Les premiers nœuds.** *Notification Teams* et *E-mail Outlook* (jenkins-teams-notify), *Build Jenkins*
  (jenkins).

### C. Contrôle

| Nœud | Rôle |
|---|---|
| **Condition** | aiguille sur une sortie : `note ≥ 8`, `verdict.ok`, `bloquants = 0`, `statut = échec`. Deux sorties : *oui* / *non* |
| **Approbation** | s'arrête sur « À toi » avec un texte et ce qu'il y a à relire ; issues *continuer* / *refuser* |
| **Pour chaque** | joue son **corps** une fois par élément d'une liste (tickets cochés, dépôts d'un groupe) — c'est « Lancer ma journée ». Issues : `chaque` (le corps, un sous-lancement par élément) et `fait` (quand tous ont fini) |

La **boucle n'est pas un nœud : c'est une flèche qui revient en arrière** (voir « Flèches et boucles »).

### Sur chaque nœud : que faire en cas d'échec

Rien à régler à part : c'est **la flèche qu'on tire depuis l'issue `échec`**. Pas de flèche = le pipeline
s'arrête sur « À toi » ; une flèche vers la suite = continuer ; vers le nœud lui-même avec `×n` =
réessayer ; vers un autre nœud = plan B. Une relance du
pipeline **ne rejoue que ce qui n'est pas vert** ; un nœud dont le `head_sha` d'entrée a changé depuis son
dernier vert est rejoué (règle de la chaîne de validation : un vert ne vaut que pour les commits qu'il a vus).

## Exemple : le pipeline « ticket → MR prête »

```
[Ticket coché]
 └─ Codage (nouvelle session, prompt = {{ticket.context}}, branche feature/{{ticket.key}}, MR brouillon)
     └─ Review
         └─ Condition : note ≥ 8 ?
             ├─ non → Codage (suite, prompt = « Corrige : {{review.rapport}} ») ─ ↺ ×3 → Review
             └─ oui → Vérification [lint, unit, e2e]
                 ├─ base cassée    → Approbation « base rouge : continuer ? »
                 ├─ branche cassée → Diagnostic
                 │                     ├─ corrigé ─ ↺ ×2 → Vérification
                 │                     └─ base · environnement · instable · inconnu → « À toi »
                 └─ vert → Tests (attendu = {{ticket.context}})
                     ├─ couvert → Merge request (prête) → Jira (« En review ») → Notifier
                     └─ écrits  → Vérification des tests [e2e]   (périmètre + périmètre_tests)
                         ├─ branche cassée ─ ↺ ×2 → Tests        (corrige, avec le verdict)
                         └─ vert → Merge request (prête, MR de code et MR de tests) → Jira → Notifier
```

Cet exemple recouvre volontairement le déroulé d'une session : il sert de **banc d'essai** — on peut
comparer les deux sur le même ticket — et de modèle à dupliquer. Il ne remplace rien.

## Maquettes

Ce à quoi cela pourrait ressembler, dans les deux thèmes. Ce sont des **maquettes statiques** aux couleurs de
l'application (les jetons de `public/css/socle.css`), pas des captures d'un écran qui existe : elles
fixent l'intention, pas le pixel. Le tracé des flèches, lui, n'est pas dessiné à la main : la maquette embarque l'algorithme de « Routage des flèches ». Source : `maquettes/maquette.html` ; pour les régénérer après une
retouche, `node pipeline/maquettes/capturer.js` depuis la racine du projet.

Toutes montrent le même pipeline, « Ticket → MR prête » : dix nœuds, treize flèches, trois boucles.

### 1. Dev IA → Pipelines : la liste

Ce qui attend quelqu'un en haut (ici une approbation, avec la réponse sur place), les lancements en cours avec leur ligne compacte — les nœuds parcourus, le compteur de boucle `↺ 2/3` —, puis les pipelines : déclencheur, dernier lancement, et par ligne `Lancer…`, `Modifier`, `Dupliquer`. Le menu et le sous-onglet portent le nombre de « à toi ».

**Thème sombre**

![1. Dev IA → Pipelines : la liste — thème sombre](maquettes/1-liste-sombre.png)

**Thème clair**

![1. Dev IA → Pipelines : la liste — thème clair](maquettes/1-liste-clair.png)

### 2. L'éditeur : le canevas, et le panneau d'un nœud

La palette des nœuds à gauche (déclencheurs, opérations, contrôle), le canevas au centre, le panneau du nœud sélectionné à droite. Chaque boîte a un point d'entrée à gauche et **un point de sortie par issue** à droite ; un point creux est une issue sans flèche. Les flèches suivent des couloirs entre les cases, chacune sur sa voie (voir « Routage des flèches ») ; les flèches de boucle sont pointillées, violettes, passent sous leur ligne et portent leur `↺ ×n`. Le panneau montre ici une Vérification : nom, vérificateurs filtrables et ordonnés, base puis branche, essais, d'où vient le périmètre, et où mène chaque issue.

**Thème sombre**

![2. L'éditeur : le canevas, et le panneau d'un nœud — thème sombre](maquettes/2-editeur-sombre.png)

**Thème clair**

![2. L'éditeur : le canevas, et le panneau d'un nœud — thème clair](maquettes/2-editeur-clair.png)

### 3. Le panneau d'une flèche (ici une boucle)

Cliquer une flèche la sélectionne et ouvre ses caractéristiques : issue de départ, arrivée, libellé, nombre de passages de la boucle et ce qui se passe une fois épuisée, pause avant de passer, désactivation.

**Thème sombre**

![3. Le panneau d'une flèche (ici une boucle) — thème sombre](maquettes/3-fleche-sombre.png)

**Thème clair**

![3. Le panneau d'une flèche (ici une boucle) — thème clair](maquettes/3-fleche-clair.png)

### 4. « Lancer… » : ajuster pour ce lancement seulement

À gauche le formulaire du déclencheur (ticket, dépôts et branches) et le résumé de ce que le lancement va faire, écritures sur la forge comprises. À droite le canevas, éditable : ici un vérificateur décoché, une boucle passée de ×3 à ×5, un nœud désactivé — chacun marqué sur le dessin, listé en dessous avec `Rétablir`. En bas, lancer tel quel, ou lancer en enregistrant ces changements dans le pipeline ou dans un nouveau.

**Thème sombre**

![4. « Lancer… » : ajuster pour ce lancement seulement — thème sombre](maquettes/4-lancer-sombre.png)

**Thème clair**

![4. « Lancer… » : ajuster pour ce lancement seulement — thème clair](maquettes/4-lancer-clair.png)

### 5. Un lancement : le même dessin, en lecture

Les boîtes prennent la couleur de leur état (fait, à toi, à venir en pointillé, sauté), le chemin emprunté est en vert, la flèche de boucle affiche `↺ 2/3`. Le bandeau porte le « à toi » et sa réponse. À droite, le nœud sélectionné — son verdict, ses tests cassés, ses sorties, le lien vers l'objet dans son écran habituel — et le journal du pipeline, qui dit pourquoi il est parti par là.

**Thème sombre**

![5. Un lancement : le même dessin, en lecture — thème sombre](maquettes/5-lancement-sombre.png)

**Thème clair**

![5. Un lancement : le même dessin, en lecture — thème clair](maquettes/5-lancement-clair.png)

### 6. La fiche d'aide d'un élément de la palette

Chaque élément de la palette a son `?`. Ici celui de Diagnostic est ouvert : à quoi il sert, quand
l'utiliser et quand ne pas l'utiliser, ce qu'il lui faut, ce qu'il rend, le sens de chaque issue, son
montage type — et de quoi le poser, seul ou avec ses flèches.

**Thème sombre**

![6. La fiche d'aide d'un élément de la palette — thème sombre](maquettes/6-aide-sombre.png)

**Thème clair**

![6. La fiche d'aide d'un élément de la palette — thème clair](maquettes/6-aide-clair.png)

Ce que les maquettes ne montrent pas, et qui est décrit plus bas : le panneau et la fiche d'aide des autres types de nœuds
(même gabarit, champs différents), la question « combien de passages ? » posée quand une flèche ferme un
cycle, `Modifier la suite` d'un lancement arrêté, l'historique des versions, la ligne d'un lancement dans
le Cockpit.

## Éditeur : un canevas, des flèches

**Décidé : on dessine le pipeline comme un workflow** — des boîtes posées sur un canevas, reliées par des
flèches tirées à la souris. C'est la forme que tout le monde lit sans explication, et la seule qui montre
une boucle pour ce qu'elle est : une flèche qui revient.

- **Poser** : une palette des nœuds à gauche (avec recherche, et un `?` par élément qui dit à quoi il
  sert et quand l'utiliser — voir « L'aide de la palette ») ; glisser un nœud sur le canevas, ou
  double-cliquer une flèche pour insérer un nœud au milieu.
- **Relier** : chaque boîte a un point d'entrée à gauche et **un point de sortie par issue** à droite
  (`fait`, `échec`, et les issues propres au nœud : `oui` / `non` d'une Condition, `vert` /
  `branche cassée` / `base cassée` d'une Vérification). On tire une flèche d'une issue vers l'entrée d'un
  autre nœud. Une issue sans flèche = le pipeline s'arrête là (`fait` : terminé ; `échec` : « À toi »).
- **Régler** : cliquer une boîte ouvre son panneau à droite — ses paramètres, et pour chaque entrée
  (`périmètre`, `prompt`…) *d'où elle vient* : saisie ici, ou la sortie d'un nœud **en amont** choisie
  dans une liste filtrée par type. Les flèches disent **l'ordre** ; les données se choisissent dans le
  panneau (une flèche par donnée rendrait le dessin illisible). Par défaut, une entrée `périmètre` prend
  celle du nœud d'où vient la flèche : dans le cas courant, relier suffit.
- **Placer** : le canevas est une **grille**. Un nœud occupe une case (colonne, ligne) ; on le glisse
  d'une case à l'autre, il s'y aimante. Les écarts entre les cases ne se règlent pas : ils sont calculés
  pour que les flèches y passent (voir « Routage des flèches »). `Ranger` range tout de gauche à droite.
- **Lire** : zoom, déplacement, « tout faire tenir ». Un nœud mal réglé (entrée obligatoire
  manquante, type incompatible) porte une pastille rouge et le pipeline ne s'active pas.
- **Sans bibliothèque ni build** : boîtes en HTML positionnées, flèches en un seul `<svg>` (lignes brisées
  à angles droits, coins arrondis, pointes en `marker`), pointer events. Clavier : `Suppr` retire, `Ctrl+Z` annule, flèches du
  clavier déplacent la boîte sélectionnée ; tout ce que fait la souris reste faisable depuis le panneau
  (liste « Ensuite → ») pour l'accessibilité et les tests.
- Sélecteurs de dépôts, branches, vérificateurs : champ de recherche partout (`comboHtml` / filtre qui
  masque). Deux thèmes, fr/en.

Le même dessin sert en **lecture** : l'écran d'un lancement est le canevas en lecture seule, chaque boîte
teintée par son état (fait · en cours · en file · à toi · échec · à venir · sauté), la flèche empruntée
épaissie, et sur une flèche de boucle le compteur `2/3`. Dans la liste de l'onglet, un lancement
tient en une ligne compacte : les nœuds parcourus, dans l'ordre où ils l'ont été.

*Coût assumé* : c'est le plus gros morceau de front de la fonctionnalité, et un graphe libre devient
illisible au-delà d'une quinzaine de nœuds — d'où `Ranger`, et un avertissement (pas un refus) à 20.

## L'aide de la palette : à quoi sert chaque élément

Un catalogue de quinze nœuds ne se devine pas. **Chaque élément de la palette porte un bouton `?`**, à
droite de son nom. Il ouvre une **fiche** à côté de la palette, sans quitter le canevas ni perdre la
sélection ; `Échap`, la croix ou un clic ailleurs la referme, et ouvrir une autre fiche la remplace.

Une fiche répond toujours aux mêmes questions, dans le même ordre :

| Rubrique | Contenu |
|---|---|
| **En une phrase** | ce que fait le nœud, sans jargon |
| **Quand l'utiliser** | deux ou trois situations concrètes, avec le nœud qui le précède en général |
| **Quand ne pas l'utiliser** | les confusions fréquentes, et le nœud qu'il faut à la place (« pour corriger des retours de review, c'est un Codage en mode suite ») |
| **Il lui faut** | ses entrées, dites en clair ; ce qui est facultatif est marqué |
| **Il rend** | ses sorties, avec le nom à écrire dans `{{…}}` |
| **Ses issues** | chacune avec ce qu'elle signifie, où on la relie d'habitude, et ce qui se passe sans flèche (fin, ou « À toi ») |
| **Ce qu'il écrit ailleurs** | seulement s'il écrit sur la forge, dans Jira ou dans un dépôt : dit en toutes lettres |
| **Montage type** | le petit enchaînement où on le trouve le plus souvent, dessiné en une ligne |

Trois actions en bas de la fiche :
- **`+ Ajouter au canevas`** — pose le nœud dans la première case libre à droite de la sélection ;
- **`Insérer le montage type`** — pose le nœud **avec** ses voisins habituels et leurs flèches déjà
  tirées (pour un Diagnostic : la flèche `branche cassée` depuis la Vérification sélectionnée, et la
  boucle `corrigé ↺ ×2` qui y revient). S'il manque un nœud requis en amont, la fiche le dit au lieu
  d'insérer un montage bancal ;
- **`Guide`** — ouvre le chapitre du guide (`docs/guide.fr.md` / `guide.en.md`) sur ce nœud.

**La même fiche, partout où l'on se pose la question** : le `?` de la palette, le `?` dans l'en-tête du
panneau d'un nœud posé, et le survol long d'un point de sortie (la rubrique de cette issue seulement).
Les éléments de contrôle et les déclencheurs ont leur fiche comme les opérations ; une **flèche de boucle**
a la sienne dans son panneau (à quoi sert le nombre, que se passe-t-il une fois épuisée).

**Recherche** : le champ « Chercher un nœud » de la palette cherche aussi dans la phrase et dans
« Quand l'utiliser » — taper « tests cassés » fait remonter Diagnostic, sans connaître son nom.

**D'où vient le texte.** La fiche n'est pas une page écrite à part : elle est **générée** depuis la
déclaration du type de nœud (voir « Contrat des nœuds »), comme son panneau. Les entrées, les sorties et
les issues viennent de la déclaration elle-même — elles ne peuvent pas mentir sur ce que fait le code ;
les phrases (en une phrase, quand, quand pas, sens de chaque issue) sont des clés i18n `pl.aide.<type>.*`,
en français et en anglais. Ajouter un type de nœud ne demande donc aucun code d'écran pour sa fiche.
`npm run check` échoue si un type n'a pas ses rubriques dans les deux langues, ou si une issue déclarée
n'a pas sa ligne d'explication : **un nœud sans mode d'emploi ne peut pas être livré.**

Accessibilité : le `?` est un vrai bouton (focus clavier, `aria-expanded`, libellé « À quoi sert
<nom> ? »), la fiche prend le focus à l'ouverture et le rend au bouton à la fermeture.

## Routage des flèches

Objectif, non négociable : **on doit pouvoir suivre chaque flèche du doigt, de son issue à son nœud.**
Deux flèches ne se superposent jamais, aucune ne passe sous un nœud, et là où deux flèches se croisent
— ce qui reste possible — elles se croisent à angle droit et on voit laquelle passe dessus.

Le tracé est **calculé**, jamais dessiné à la main ni enregistré : c'est une fonction pure de la grille
et des flèches (`routage.js`). Même pipeline, même dessin, sur tous les postes et dans tous les écrans
(éditeur, « Lancer… », lancement).

Les maquettes ci-dessus sont tracées par une première version de cet algorithme (grille, couloirs, voies,
ordre des voies, points d'entrée, étiquettes décalées), embarquée dans `maquettes/maquette.html`. Mesuré
sur le pipeline d'exemple — 13 flèches, 45 tronçons : **0 superposition, 0 tronçon sous un nœud, 0 point
d'entrée partagé, 6 croisements**, tous à angle droit (les deux boucles vers Vérification coupent les
flèches qui descendent vers Diagnostic et Base rouge, et la boucle des retours de review coupe celle qui
descend de la Condition). Le tronc commun, l'évitement des étiquettes et `Ranger` n'y sont pas encore.

### La grille et les couloirs

- Un nœud occupe une **case** `(col, lig)`. Toutes les boîtes ont la même largeur ; une ligne a la hauteur
  de sa boîte la plus haute, les boîtes alignées par le haut.
- Entre deux colonnes : un **couloir vertical**. Entre deux lignes (et au-dessus de la première, sous la
  dernière) : un **couloir horizontal**. **Aucun nœud n'entre jamais dans un couloir** : une flèche qui
  reste dans les couloirs ne peut pas passer sous une boîte, par construction.
- Un couloir est découpé en **voies** parallèles, au pas de 10 px (14 px pour les voies horizontales, qui
  portent les étiquettes). **Un tronçon de flèche = une voie à lui.** C'est ce qui interdit la
  superposition : deux flèches dans le même couloir sont toujours sur deux voies différentes.
- **La largeur d'un couloir se calcule** : marge + (nombre de voies − 1) × pas + marge (marge 18 px,
  minimum 38 px). Ajouter une flèche élargit le couloir et pousse les colonnes ; l'utilisateur ne règle
  jamais un écart à la main, et il ne peut donc pas créer un passage trop étroit.

### Les points d'attache

- **Sortie** : un point par **issue**, sur le bord droit, à la hauteur de la ligne de l'issue.
- **Entrée** : sur le bord gauche, **un point par flèche qui arrive** (pas un point unique partagé),
  espacés de 10 px autour de l'en-tête de la boîte, rangés de haut en bas selon d'où vient la flèche :
  ce qui arrive par le haut au-dessus, les liaisons directes au milieu, ce qui arrive par le bas
  en dessous. Deux flèches n'entrent donc jamais par le même dernier tronçon. La boîte grandit si
  elle reçoit plus de flèches que son en-tête n'en loge.
- Une flèche sort **toujours** par la droite et entre **toujours** par la gauche — y compris une flèche
  de boucle. On lit le sens sans regarder la pointe.
- **Plusieurs flèches depuis la même issue** (départs en parallèle) : un **tronc commun** depuis le
  point de sortie, puis une dérivation marquée d'un point plein. C'est le seul cas où deux flèches
  partagent un tronçon, et c'est voulu : elles partent ensemble, du même événement.

### Les trois formes de tracé

Tout tracé est une ligne brisée à angles droits, coins arrondis (rayon 7 px, réduit sur un tronçon court).

| Cas | Tracé | Tronçons |
|---|---|---|
| **Vers la colonne suivante** (quelle que soit la ligne) | sortie → voie du couloir vertical entre les deux colonnes → entrée | 3 (1 seul si sortie et entrée sont à la même hauteur) |
| **Plus loin vers la droite** (saute des colonnes) | sortie → couloir vertical juste après la source → **couloir horizontal** → couloir vertical juste avant la cible → entrée | 5 |
| **Retour** (cible dans la même colonne ou à gauche : les boucles) | même forme en 5 tronçons, parcourue vers la gauche | 5 |

Le couloir horizontal emprunté :
- source et cible sur des **lignes différentes** → le couloir entre les deux, contre la ligne du bas ;
- **même ligne**, vers la droite → le couloir **au-dessus** de la ligne ;
- **même ligne**, retour → le couloir **au-dessous** : les boucles pendent sous leur ligne, toujours du
  même côté, et se reconnaissent d'un coup d'œil.

Une flèche d'un nœud **vers lui-même** : la forme « retour », par le couloir du dessous.

### L'ordre des voies : ce qui évite les croisements inutiles

Sans règle, des voies distinctes suffisent à éviter la superposition mais laissent les flèches se couper
dans tous les sens. L'ordre des voies est donc fixé, et déterministe :

**Dans un couloir vertical**, de gauche à droite :
1. les **départs** (premier tronçon d'un tracé en 5, venu de la colonne de gauche) ;
2. les **liaisons directes** (tracé en 3) ;
3. les **arrivées** (dernier tronçon d'un tracé en 5, qui entre dans la colonne de droite).

Ainsi un départ rejoint sa voie sans traverser personne, et une arrivée quitte la sienne de même. Dans
chaque groupe : celles qui descendent d'abord, la source la plus basse à gauche ; puis celles qui
montent, la source la plus haute à gauche. Pour les arrivées par le bas : la voie horizontale la plus
basse à gauche. Chacune de ces règles vient du même raisonnement — le tronçon horizontal d'une flèche ne
doit pas couper la voie verticale de sa voisine.

**Dans un couloir horizontal**, de haut en bas : ce qui vient de la ligne du dessus d'abord, puis ce qui
vient du dessous ; à égalité, **le tracé le plus court d'abord**. Deux boucles dont l'une contient
l'autre s'**emboîtent** au lieu de se croiser.

**À égalité partout** : l'ordre des flèches dans le document. Jamais de hasard, jamais d'ordre
d'insertion dans le DOM : le même pipeline donne le même dessin au pixel près.

### Les croisements qui restent

Certains sont inévitables (une boucle qui revient trois colonnes en arrière coupe ce qui descend entre
elles). Ils obéissent à trois règles :

- **Toujours à angle droit**, un tronçon horizontal contre un tronçon vertical. Deux flèches ne se
  touchent jamais en biais ni dans un coin : un coin est toujours à au moins un demi-pas d'une autre voie.
- **On voit qui passe dessus** : chaque flèche est dessinée avec un liseré de la couleur du fond, qui
  interrompt celle du dessous. Ordre d'empilement : flèches ordinaires, puis boucles, puis le chemin
  emprunté d'un lancement, puis la flèche sélectionnée ou survolée.
- **Jamais sur une étiquette ni sur un point d'attache.**

L'éditeur affiche le nombre de croisements à côté de `Ranger` quand il dépasse 5 : c'est le signe qu'un
nœud est mal placé, et `Ranger` le corrige presque toujours.

### Étiquettes

- Le `↺ ×3` d'une boucle, le compteur `↺ 2/3` d'un lancement et le libellé d'une flèche sont posés sur
  **son tronçon horizontal le plus long**, centrés.
- Deux étiquettes sur des voies voisines sont **décalées** le long de leurs tronçons (76 px par voie),
  pour qu'aucune n'en recouvre une autre ni ne masque la voie d'à côté.
- Une étiquette ne déborde jamais de son tronçon ; trop longue, elle est coupée (`…`) et lisible en entier
  au survol et dans le panneau.
- Une flèche directe trop courte pour porter un libellé le montre au survol seulement.

### Lire une flèche dans un dessin chargé

- **Survol** : la flèche s'épaissit sur toute sa longueur, les autres s'estompent, ses deux nœuds
  s'allument. Même effet au survol d'une issue ou d'un point d'entrée.
- **Sélection d'un nœud** : ses flèches entrantes et sortantes restent pleines, les autres s'estompent.
- **Styles** : ordinaire = trait plein gris ; boucle = pointillé violet ; désactivée = pointillé gris
  clair, sans pointe pleine ; empruntée (lancement) = plein vert, plus épais ; sélectionnée = accent.
  La couleur ne porte jamais seule l'information : pointillé, épaisseur et étiquette la doublent.

### Déplacer un nœud, ranger

- **Glisser** un nœud : la case visée s'allume ; au lâcher, le routage est recalculé — pendant le
  glissement les flèches du nœud suivent en trait simple, sans routage, pour rester fluide.
- **Lâcher sur une case occupée** : une ligne est insérée à cet endroit, le nœud y prend place, tout ce
  qui est dessous descend d'une ligne. **Lâcher sur un couloir** : une colonne ou une ligne est insérée.
  Les colonnes et lignes vides sont supprimées. On ne peut donc jamais poser un nœud sur un autre ni sur
  un passage de flèches.
- **`Ranger`** :
  1. *colonne* = la plus longue distance depuis le déclencheur, en ignorant les flèches de boucle (le
     dessin sans elles n'a pas de cycle) — chaque flèche ordinaire va donc vers la droite ;
  2. *ligne* = le chemin principal (celui des issues `fait`, `oui`, `vert`…, la première de chaque nœud)
     sur la ligne du haut ; les branches des autres issues sur les lignes du dessous, dans l'ordre des
     issues ; deux passes de barycentre pour limiter les croisements ;
  3. les cases sont compactées, puis le routage est calculé.
  Annulable (`Ctrl+Z`). Un pipeline créé nœud après nœud est rangé automatiquement tant que
  l'utilisateur n'a déplacé aucun nœud lui-même.

### Ce que cela garantit, et comment c'est vérifié

`routage.js` n'a besoin ni du DOM ni d'un navigateur : il rend, pour chaque flèche, la liste de ses
points, son étiquette, et pour la grille les abscisses et ordonnées. Les tests le prennent tel quel.

| Garantie | Test |
|---|---|
| Aucun tronçon ne traverse la boîte d'un nœud | sur 500 pipelines tirés au hasard (jusqu'à 30 nœuds, 60 flèches, boucles comprises) : intersection tronçon × boîte toujours vide |
| Deux flèches ne partagent aucun tronçon (hors tronc commun d'une même issue) | même tirage : pas deux tronçons colinéaires qui se recouvrent |
| Tout croisement est à angle droit, hors coin, hors étiquette | même tirage |
| Deux flèches n'arrivent jamais au même point d'entrée | même tirage |
| Deux étiquettes ne se recouvrent pas | même tirage, sur les rectangles d'étiquettes |
| Le routage est déterministe | deux appels, et un appel après mélange de l'ordre des nœuds : mêmes tracés |
| Le pipeline d'exemple n'a que les croisements attendus | 6 aujourd'hui, compte figé dans un test ; il ne peut qu'être revu à la baisse |
| Il tient la charge | 30 nœuds et 60 flèches routés en moins de 10 ms |

À l'écran, chaque flèche expose son tracé (`data-points`) : le test Playwright relit ces points après un
glisser-déposer et repasse les mêmes garanties, sans jamais comparer des pixels.

**Hors de cette version** : déplacer une flèche à la main (points de passage), choisir le côté d'entrée
ou de sortie, un sens de lecture de haut en bas. Le routage automatique doit suffire ; s'il ne suffit
pas sur un cas réel, on corrige la règle, pas le dessin.

## Éditer un nœud, éditer une flèche

Tout ce qui est dessiné se sélectionne et s'édite : un clic sur une boîte **ou sur une flèche** ouvre le
panneau de droite sur ses caractéristiques. Les modifications s'appliquent au dessin tout de suite
(le libellé, la pastille d'erreur, l'étiquette `↺ ×3`) et s'enregistrent avec le pipeline ; un lancement
en cours garde la définition figée à son départ.

### Le panneau d'un nœud

Trois blocs, toujours dans cet ordre :

1. **Commun à tous les types** : nom (affiché sur la boîte ; par défaut le type, numéroté — c'est aussi
   le nom affiché dans `{{nom.sortie}}` ; les variables sont enregistrées par `cle`, renommer ne casse donc rien), note libre,
   **désactivé** (le nœud est `sauté` et sa **première issue** est suivie — pour essayer un pipeline sans une
   étape ; voir « Cas limites »), délai maximal, et `Changer de type` (garde le nom, la position et les flèches dont l'issue
   existe encore dans le nouveau type ; les autres sont retirées après confirmation).
2. **Propre au type** — le formulaire change avec le type :

   | Type | Caractéristiques éditables |
   |---|---|
   | Codage | nouvelle session / suite de…, prompt (éditeur plein écran, insertion de variables), ticket, dépôts ou groupe avec branche de départ et de travail par dépôt, dépôts de contexte, profil d'agent et CLI, plan d'abord, questions, commit (message), push, MR (brouillon, cible) |
   | Review | règles et gabarit, publier le rapport / son lien sur la MR |
   | Convergence | seuil, passes max, vérificateur à côté de la boucle |
   | Vérification | vérificateurs cochés et **ordonnés**, base + branche ou branche seule, essais par côté, s'arrêter au premier rouge ou tout dérouler, HOME jetable |
   | Diagnostic | la Vérification dont il lit le verdict, la session, méthode (skill du dépôt de tests — combo avec recherche — ou consigne intégrée) |
   | Tests | la session, les vérificateurs dont viennent les dépôts de tests, le texte « attendu », la Vérification dont il corrige les rouges |
   | Agent | profil, demande, sortie (rapport / page de notes) |
   | Git | variante (branche, merge, tag, commande), nom de ref à variables, message de tag, proposition IA sur conflit |
   | Merge request | variante (ouvrir, prête, commenter, merger), titre, brouillon, squash, texte du commentaire |
   | Jira | variante (lire, statut, commenter), statut visé, texte |
   | Sortie | canal, texte, page de notes ou todo visés |
   | Condition | l'expression : sortie à tester, opérateur, valeur (`review.note ≥ 8`) ; plusieurs lignes en ET / OU |
   | Approbation | texte montré, ce qu'il y a à relire, qui est notifié |
   | Pour chaque | la liste parcourue, en parallèle ou l'un après l'autre |
   | Déclencheurs | Manuel : les champs du formulaire de lancement ; Horaire : l'horaire ; Événement : nom + filtre ; Ticket : statut |

3. **Entrées** : pour chaque entrée typée, « saisie ici » ou « sortie de <nœud en amont> ».

**Le formulaire n'est pas écrit à la main par type.** Chaque adaptateur (`noeuds/<type>.js`) **déclare**
ses caractéristiques — `champs: [{ cle, type, obligatoire, defaut, visibleSi }]`, avec un jeu fermé de
types de champ (`texte`, `prompt`, `nombre`, `case`, `choix`, `depots`, `branche`, `verificateurs`,
`profil`, `variable`…) — ainsi que ses `issues` et ses `sorties`. Le panneau est **généré** depuis cette
déclaration, la validation côté serveur lit la même, et ajouter un type de nœud ne demande aucun code
d'écran. Les champs `depots`, `branche`, `verificateurs` sont les combos à recherche existants.
`npm run check` échoue sur un champ sans libellé fr/en.

### Le panneau d'une flèche

| Caractéristique | Rôle |
|---|---|
| **Issue de départ** | de quelle issue du nœud elle part (`fait`, `échec`, `non`, `branche cassée`…) — modifiable sans redessiner |
| **Arrivée** | le nœud visé — modifiable aussi en faisant glisser la pointe sur une autre boîte |
| **Libellé** | texte libre affiché sur la flèche (« retours de review ») ; par défaut le nom de l'issue |
| **Boucle** *(flèche qui ferme un cycle seulement)* | nombre de passages (`×3`) ; quoi faire une fois épuisée : s'arrêter sur « À toi » (défaut) ou suivre l'issue `épuisée` |
| **Pause avant de passer** | rien (défaut) · attendre *n* minutes · **demander confirmation** (un « À toi » posé sur la flèche, sans ajouter de nœud Approbation) |
| **Désactivée** | la flèche reste dessinée, grisée, et n'est pas empruntée |

`Suppr` la retire ; `Inverser` la retourne ; double-clic y insère un nœud. Une flèche **ne porte pas de
condition** : aiguiller est le métier du nœud Condition et des issues — une seule façon de le dire, et
elle se voit sur le dessin (voir « Décisions »).

## Flèches et boucles

**Une flèche = « quand cette issue se produit, lance ce nœud ».** Règles d'exécution :

- **Plusieurs flèches partent d'une même issue** → les nœuds visés partent en parallèle (la file de jobs
  les fait se suivre s'ils touchent le même clone).
- **Plusieurs flèches arrivent sur un nœud** → il attend que **toutes** les branches *actives* qui mènent à
  lui soient arrivées. Une branche non empruntée (l'autre côté d'une Condition) est `sautée` et ne se fait
  pas attendre.
- **Une flèche qui revient en arrière est une boucle**, et elle porte un nombre : `↺ ×3` = « on peut
  repasser par ici 3 fois au plus ».
  - L'éditeur la reconnaît seul : dès qu'une flèche **ferme un cycle**, il demande le nombre (obligatoire,
    1 à 20, 3 proposé) et la dessine différemment — pointillée, passant sous sa ligne, étiquette `↺ ×3` (voir « Routage des flèches »).
    Un cycle sans flèche bornée ne peut pas exister.
  - À l'exécution, emprunter la flèche incrémente son compteur (par lancement) et **rejoue le nœud visé et
    tout ce qui le suit**, avec les sorties fraîches ; les passages précédents restent dans l'historique
    (`tour` 1, 2, 3).
  - **Compteur épuisé** : la flèche n'est plus empruntable. Elle a sa propre issue `épuisée`, qu'on relie
    où l'on veut ; non reliée, le pipeline s'arrête sur **« À toi : 3 passes sans y arriver »** avec le
    dernier rapport / verdict, et l'on peut `Accorder une passe de plus`.
  - **Répéter une seule étape** : une flèche d'un nœud vers lui-même (`échec → lui-même, ×2`) — c'est
    « réessayer 2 fois », dessiné.
  - Une boucle se place en général derrière une Condition (`note < 8 → corriger → ↺ review`) : c'est la
    Condition qui dit *quand* sortir, le nombre qui garantit qu'on sort.
- **Sorties d'un nœud rejoué** : `{{review.rapport}}` désigne toujours le **dernier** passage ;
  `{{review.tour}}` donne son numéro, pour un prompt du type « passe {{review.tour}} sur 3 ».

## Dupliquer, modifier, ajuster avant de lancer

Un pipeline est un dessin qu'on reprend, jamais un objet figé. Trois gestes, du plus durable au plus
ponctuel :

**1. Modifier un pipeline existant.** `Modifier` rouvre le canevas : ajouter un nœud (palette, ou
double-clic sur une flèche pour l'insérer au milieu), en **supprimer** un, le dupliquer
(`Ctrl+D`, copier-coller `Ctrl+C` / `Ctrl+V` d'une sélection de plusieurs nœuds avec leurs flèches
internes, y compris **d'un pipeline à l'autre**), le renommer, changer son type, redessiner les flèches.
- **Supprimer un nœud au milieu d'une chaîne** recolle : s'il a une seule flèche entrante et une seule
  flèche `fait` sortante, elles sont raccordées ; sinon ses flèches partent avec lui et l'éditeur montre
  les nœuds devenus inatteignables (pastille, pas de refus).
- **Ce qui citait le nœud supprimé** (`{{review.rapport}}` dans un prompt, une entrée « sortie de
  Review ») passe en erreur visible sur les nœuds concernés ; le pipeline s'enregistre en **brouillon**
  mais ne se lance pas tant qu'il en reste.
- Enregistrer n'affecte **aucun lancement en cours** (définition figée au départ). Les 20 dernières
  versions enregistrées sont gardées (`pipeline_version`) : `Historique` → voir, restaurer.

**2. Dupliquer un pipeline.** `Dupliquer` sur la ligne ou dans l'éditeur : copie complète (nœuds,
flèches, cases, formulaire) nommée « <nom> (copie) », ouverte aussitôt dans l'éditeur. La copie naît
avec son **déclencheur automatique désactivé** — deux pipelines identiques ne doivent pas se mettre à
répondre au même événement — et sans historique de lancements. C'est aussi ainsi qu'on part des
pipelines livrés par défaut, qui eux ne se modifient pas : on les duplique.
`Exporter` / `Importer` (JSON) : la seule façon de passer un pipeline à un collègue, les pipelines n'étant pas
partagés par le dépôt de données d'équipe ; à
l'import, les dépôts et vérificateurs introuvables sur ce poste sont listés à re-choisir.

**3. Ajuster pour ce lancement seulement.** `Lancer…` n'envoie pas tout de suite : la fenêtre montre le
formulaire du déclencheur **et le canevas**, éditable comme dans l'éditeur — changer le prompt d'un
Codage, décocher un vérificateur, désactiver un nœud, en ajouter ou en supprimer un, modifier le `×3`
d'une boucle. Ces changements ne valent que pour ce lancement : ils s'écrivent dans la définition figée
du `pipeline_run`, le pipeline enregistré ne bouge pas.
- Les nœuds modifiés sont marqués (`modifié pour ce lancement`), avec `Rétablir`.
- En bas : `Lancer` · `Lancer et enregistrer dans le pipeline` · `Lancer et enregistrer comme nouveau
  pipeline`. Sans modification, `Lancer` part en un clic (et `Maj+clic` sur « Lancer… » saute la fenêtre).
- **Depuis un lancement passé** : `Relancer avec modifications` rouvre cette même fenêtre préremplie de
  la définition et des entrées **de ce lancement-là** (ajustements compris).
- **Pendant un lancement** : arrêté sur « À toi » ou en échec, `Modifier la suite` permet d'éditer,
  ajouter ou supprimer les nœuds **pas encore partis** (ceux qui ont tourné sont verrouillés), puis
  `Reprendre`. Un nœud en échec peut être corrigé (son prompt, ses vérificateurs) et rejoué seul.

## Écrans

- **Dev IA → Pipelines** (nouveau sous-onglet, `public/js/ecrans/pipelines/`) : la liste des pipelines
  (nom, déclencheur, dernier lancement, verdict, avec recherche), l'éditeur, et par ligne `Lancer…`
  (formulaire + canevas ajustable), `Modifier`, `Dupliquer`, `Exporter`, `Supprimer` (confirmation ; les
  lancements passés gardent leur définition figée et restent lisibles).
- **Un lancement** : le canevas en lecture, chaque nœud avec son état, sa durée, le lien vers son objet et
  le journal du job en direct ; le journal du pipeline à droite. `Arrêter`, `Reprendre`, `Rejouer ce nœud`,
  `Modifier la suite`, `Relancer avec modifications`.
- **En tête de l'onglet** : « À toi » (les lancements arrêtés, avec leur raison et la réponse sur place),
  « En cours ». Les finis se déplient sous leur pipeline. Badge de menu = nombre de « À toi ».
- **Cockpit** : un lancement y a sa ligne, à côté des sessions, et ses « À toi » rejoignent la colonne
  existante — c'est l'écran qu'on laisse ouvert, un lancement arrêté doit s'y voir. Les lignes de session
  ne changent pas.
- Sur un nœud, `Ouvrir` mène à l'objet dans son écran habituel (la session dans Dev IA, le rapport dans
  Reviews, la vérification). Dans l'autre sens, une session, un rapport ou une vérification nés d'un
  pipeline portent un badge `pipeline · <nom>` qui ramène au lancement.

## Données et code

- `pipeline` : `uid`, `name`, `definition_json`, `enabled`,
  `created_at`, `updated_at`. `definition_json` = `noeuds: [{ cle, type, params, entrees, col, lig }]`,
  `fleches: [{ de, issue, vers, max? }]` (`max` présent = flèche de boucle), `formulaire`. **De poste en v1** (tables `L`) ; les dépôts y sont désignés par `forge/projet` et les vérificateurs par nom, ce qui
  rend l'export lisible sur un autre poste. **Pas de partage d'équipe** (décidé) : on se passe un pipeline par
  export / import. `name` est unique.
- `pipeline_version` : `pipeline_uid`, `n`, `definition_json`, `saved_at` — les 20 dernières.
- `pipeline_run` : `pipeline_uid`, `definition_json` **figée au lancement, ajustements compris** (modifier
  le pipeline ne change pas un lancement en cours ; `Modifier la suite` réécrit cette copie-là, jamais un
  nœud déjà parti), `adjusted` (0/1), `inputs_json`, `triggered_by`, `started_at`, `finished_at`. De poste.
- `pipeline_run_node` — un **passage** : `run_id`, `node_key`, `tour`, `ref_kind`, `ref_id` (session,
  review_version, verification, lot `git_op`, job…), `inputs_json` (entrées résolues), `state_json` (l'avancement interne d'un nœud en plusieurs temps), `issue` et
  `outputs_json` (**nuls tant qu'il est actif**, figés à la fin), `started_at`, `ended_at`.
- `pipeline_run_log` : le journal de pipeline, par passage.
- `pipeline_run` porte aussi `compteurs_json` (emprunts des flèches de boucle, passes accordées),
  `stopped_at`, et pour un sous-lancement de « Pour chaque » : `parent_run_id`, `parent_node_key`, `item_json`.
- Tranche `src/db/schema/31-pipelines.js` : ces cinq tables, et — après les `CREATE TABLE` qu'elles
  patchent — `pipeline_run_id` sur `task`, `verification`, `convergence_run`, `job` : c'est ce qui permet
  à une carte de session de dire d'où elle vient et au moteur de retrouver un passage depuis un job.
  À vérifier sur une base **neuve** (`PRAGMA table_info`), jamais sur `data-demo/`.
- `src/jobs/pipeline/` : `modele.js` (validation du graphe : types, tout cycle contient une flèche
  bornée, entrées manquantes ou prises hors de l'amont), `moteur.js` (`lancer`, `avancer`, `relancer`, `resume`), `noeuds/<type>.js` (un adaptateur
  par nœud, voir « Contrat des nœuds »). La couche `jobs` est la bonne :
  elle importe déjà `session`, `review`, `verify`, `agent`, `integrations`.
- **Avancement** : la file prévient le moteur à la fin de chaque job ; `tick()` par minute en filet.
- Routes `src/app/routes/pipelines.js` (HTTP seul). Mode démo : trois pipelines seedés, un lancement à
  chaque état (voir « Notifications, démo, rétention »). `npm run check` : un nœud déclaré sans adaptateur, sans libellé fr/en, ou sans
  fiche d'aide complète dans les deux langues, échoue.

## Cas limites et règles complémentaires

Ce que les sections précédentes laissaient implicite.

**Nœuds**
- **Nœud désactivé** : il est `sauté`, sa **première issue déclarée** est suivie (`fait`, `oui`, `vert`…),
  et il ne produit aucune sortie. Un nœud en aval qui lisait son périmètre prend celui du nœud d'avant ;
  s'il lisait une autre de ses sorties, c'est une erreur de validation — on ne désactive pas un nœud dont
  la suite a besoin sans le voir.
- **`Passer`** un nœud en échec : même règle, première issue, sorties absentes.
- **Délai maximal** dépassé : le job du nœud est arrêté (son id, jamais le Stop global) et le nœud sort
  par `échec`, raison « délai dépassé ». Sans délai saisi : aucune limite propre au pipeline.
- **Codage sur plusieurs dépôts, un seul en échec** : issue `échec`, et la sortie `périmètre` ne contient
  que les dépôts réussis ; la flèche `échec` peut donc mener à une suite qui continue sur ceux-là.
- **Review sur plusieurs MR** : `note` = la plus basse, compteurs de constats = sommes.
- **Pour chaque** : le corps est tout ce qu'atteint l'issue `chaque` ; une flèche ne sort pas du corps
  vers le reste du pipeline (validation). Un sous-lancement par élément, en parallèle ou l'un après
  l'autre ; `fait` part quand tous ont fini, avec la liste des éléments en échec en sortie.
- **Déclencheur Ticket, plusieurs tickets cochés** : un lancement par ticket.

**Déclencheurs automatiques**
- L'**activation** (`enabled`) est de poste. Rien ne se déclenche en mode démo.
- **Horaire** : pas de rattrapage — un créneau manqué (serveur arrêté) est perdu, comme les récurrences ;
  le créneau est marqué avant de lancer.
- **Événement arrivé pendant un lancement** (plafond de simultanés atteint) : mis en attente (un seul, le
  dernier) ou ignoré, selon le réglage du déclencheur ; dans les deux cas c'est écrit dans son journal.
- Plafonds et réglages d'un déclencheur vivent dans **ses paramètres**, dans le pipeline : aucun champ
  nouveau dans Réglages.

**Éditeur**
- **Enregistrement explicite** (`Enregistrer`). Quitter l'éditeur avec des changements demande
  confirmation ; la fenêtre se réduit dans le dock comme les autres, changements gardés.
- **Annuler / rétablir** : 50 pas, le temps de l'édition ; un enregistrement ne vide pas la pile.
- **Deux onglets sur le même pipeline** : l'enregistrement porte la version lue ; si le pipeline a été
  enregistré entre-temps, 409 « modifié ailleurs », avec `Recharger` ou `Enregistrer comme copie`.
- **Nom** : obligatoire, unique (400 sinon). **Taille** : 200 nœuds et 500 flèches au plus (400).
- **Supprimer un pipeline** : refusé (409) tant qu'un de ses lancements n'est pas terminé ou arrêté.
- Zoom et position du canevas sont de poste (`local_pref`), jamais dans le pipeline.

**Liste**
- Les finis (terminés ou arrêtés) : sous leur pipeline, repliés ; la pastille « N finis » déplie les 10 derniers,
  la suite ouvre l'historique filtré sur ce pipeline. `Historique` (en-tête) ouvre celui de tous les lancements,
  avec recherche (pipeline, ticket, dépôt) et filtre par état — il ne s'affiche jamais entier.
- Un geste se voit au clic (répondre, arrêter, lancer), avant la réponse du serveur ; un refus défait et le dit.

## Garde-fous

- **Plafonds** par pipeline déclenché tout seul : lancements par jour, lancements simultanés (1 par
  défaut — un événement qui arrive pendant un lancement est mis en attente ou ignoré, au choix).
- **Anti-emballement** : un pipeline ne se déclenche jamais sur un événement produit par lui-même
  (`triggered_by = 'pipeline'` + son uid), toute boucle est bornée, et un lancement
  a un plafond global de passages de nœuds (100) quel que soit le dessin.
- **Déclenché tout seul = HOME jetable** pour les vérifications, comme les vérifications automatiques.
- **Essai à blanc** : « Simuler » déroule le graphe avec les entrées saisies et dit ce que chaque nœud
  *ferait* (dépôts, branches, écritures sur la forge), sans rien lancer.
- Budget Jira : un nœud Jira = un appel, compté et annoncé à l'enregistrement du pipeline.

## Le format d'un pipeline (`definition_json`)

Un seul document JSON, celui que l'éditeur enregistre, que l'export écrit et que le lancement fige.

```json
{
  "format": 1,
  "formulaire": [
    { "cle": "ticket", "type": "ticket", "libelle": "Ticket", "obligatoire": false },
    { "cle": "depots", "type": "perimetre", "libelle": "Dépôts et branches", "obligatoire": true }
  ],
  "noeuds": [
    { "cle": "depart",  "type": "declencheur.manuel", "nom": "Départ", "col": 0, "lig": 0, "params": {} },
    { "cle": "codage",  "type": "codage", "nom": "Codage", "col": 1, "lig": 0,
      "params": { "mode": "nouvelle", "prompt": "{{depart.ticket.context}}", "push": true, "mr": "brouillon" },
      "entrees": { "perimetre": { "de": "depart", "sortie": "depots" } } },
    { "cle": "review",  "type": "review", "nom": "Review", "col": 2, "lig": 0, "params": {}, "entrees": {} },
    { "cle": "assez",   "type": "condition", "nom": "Note ≥ 8 ?", "col": 3, "lig": 0,
      "params": { "tous": [ { "gauche": "review.note", "op": ">=", "droite": 8 } ] } },
    { "cle": "retours", "type": "codage", "nom": "Retours", "col": 4, "lig": 1,
      "params": { "mode": "suite", "suite_de": "codage", "prompt": "Corrige :\n{{review.rapport}}" } }
  ],
  "fleches": [
    { "id": "f1", "de": "depart",  "issue": "fait", "vers": "codage" },
    { "id": "f2", "de": "codage",  "issue": "fait", "vers": "review" },
    { "id": "f3", "de": "review",  "issue": "fait", "vers": "assez" },
    { "id": "f4", "de": "assez",   "issue": "non",  "vers": "retours", "libelle": "retours de review" },
    { "id": "f5", "de": "retours", "issue": "fait", "vers": "review", "max": 3, "epuisee": null }
  ]
}
```

- `cle` : identifiant stable d'un nœud (jamais réutilisé dans un pipeline, il indexe les passages d'un
  lancement) ; `nom` : ce qu'on lit et ce qu'on écrit dans `{{…}}` — les variables sont **stockées par
  `cle`** et affichées par `nom`, si bien que renommer ne casse rien.
- `col`, `lig` : la **case** du nœud dans la grille du canevas — pas des pixels. Deux nœuds dans la même
  case : refusé. Le tracé des flèches n'est **jamais** enregistré : il se recalcule.
- `entrees` absente ou vide = défauts (le périmètre du nœud d'où vient la flèche).
- `max` sur une flèche = flèche de boucle ; `epuisee` = la `cle` du nœud à lancer une fois le compteur
  épuisé, `null` = « À toi ». Autres champs facultatifs d'une flèche : `libelle`, `pause`
  (`{ "minutes": 10 }` ou `{ "confirmer": true }`), `inactive`.
- Dépôts et vérificateurs sont désignés par clé naturelle (`forge/projet`, nom du vérificateur) dans le
  document, résolus en id au lancement : un export reste lisible sur un autre poste.
- `format` permet de relire un vieux document : une montée de format est une fonction pure
  `migrer(definition)` testée, jamais une réécriture en base.

### Ce que la validation refuse (`modele.js`, même code pour l'éditeur, l'import et le lancement)

Erreurs — le pipeline reste un brouillon, non lançable : pas exactement un déclencheur ; `type` inconnu ;
deux nœuds de même `cle` ; flèche vers un nœud absent ou depuis une issue que le type n'a pas ; un cycle
sans flèche à `max` (ou `max` hors 1–20) ; une flèche à `max` qui ne ferme aucun cycle ; une entrée
obligatoire ni saisie ni reliée ; une entrée ou une variable prise sur un nœud qui n'est **pas en amont**
(on ne lit pas une sortie qui n'a pas pu être produite — sauf une entrée **facultative** prise sur un nœud
atteint par une flèche de boucle, comme le verdict que les Tests corrigent : absente au premier tour) ; types incompatibles ; un Codage `suite`, un Diagnostic ou des Tests sans Codage en amont pour leur session ; une Review / Convergence dont le périmètre ne peut pas porter de
MR (aucun Codage avec MR, nœud Merge request « ouvrir » ni déclencheur portant une MR en amont) ; un champ invalide selon la déclaration
du type.

Avertissements — lançable : nœud inatteignable ; issue `échec` sans flèche sur un nœud qui écrit sur la
forge ; plus de 20 nœuds ; deux branches parallèles qui codent dans le même dépôt.

Chaque message porte la `cle` du nœud ou l'`id` de la flèche : l'éditeur pose la pastille dessus.

## Variables et expressions

**Variables** — `{{noeud.sortie}}` ou `{{noeud.sortie.champ}}`, dans tout champ de type `prompt`, `texte`
ou `branche`.

| Forme | Vaut |
|---|---|
| `{{depart.<champ du formulaire>}}` | ce qui a été saisi au lancement ; `{{depart.ticket.key}}`, `.summary`, `.context` |
| `{{<nœud>.<sortie>}}` | la sortie du **dernier passage terminé** de ce nœud |
| `{{<nœud>.tour}}`, `{{<nœud>.statut}}`, `{{<nœud>.lien}}` | sorties communes |
| `{{pipeline.nom}}`, `{{lancement.id}}`, `{{lancement.date}}` (jour local, `AAAA-MM-JJ`) | contexte |

Rendu selon le type : un `texte` tel quel ; un `nombre` en chiffres ; un `périmètre` en liste
`projet : base → head` ; un `verdict` en phrase suivie des tests cassés ; une liste (`verif.cassés`) en
puces. Pas de fonctions, pas de filtres, pas de calcul : `fillTemplate` étendu aux chemins pointés.
Une variable introuvable est une **erreur de validation**, jamais une chaîne vide envoyée à une IA.

Deux précautions :
- **Taille** : une sortie `texte` injectée est plafonnée (20 000 caractères, coupée par la fin avec la
  mention de la coupe) — un log entier dans un prompt n'aide personne.
- **Contenu non fiable** : un rapport, un log ou un ticket est du texte écrit par d'autres. Injecté dans
  un prompt, il passe par le même balisage « contenu non fiable » que le reste (`core/nonfiable.js`), et
  ne peut jamais devenir un nom de branche ou une ref sans passer `REF_SURE`.

**Conditions** — pas un langage : des lignes `gauche · opérateur · droite`, réunies en `tous` (ET) ou
`un` (OU), un seul niveau.

| Type de la sortie | Opérateurs |
|---|---|
| `nombre` | `=` `≠` `<` `≤` `>` `≥` |
| `texte` | `contient`, `ne contient pas`, `est vide`, `n'est pas vide` |
| `verdict` | `est vert`, `est rouge` |
| `statut` | `est` / `n'est pas` + une valeur de la liste |
| liste | `est vide`, `n'est pas vide`, `compte ≥ n` |

La boîte d'une Condition affiche sa règle en clair (« note ≥ 8 »). Une sortie absente au moment du test
(nœud sauté) rend la ligne **fausse**, et le journal du nœud le dit.

## Contrat des nœuds

Un adaptateur (`src/jobs/pipeline/noeuds/<type>.js`) exporte une **déclaration** et quatre fonctions :

```js
module.exports = {
  type: 'verification', famille: 'operation',
  champs: [...], entrees: [...], sorties: [...], issues: ['vert', 'branche_cassee', 'base_cassee', 'echec'],
  aide: { montage: [...], avant: ['codage'], guide: 'verification' },   // la fiche : le reste est en i18n
  ecritDehors: (params) => false,          // écrit sur la forge / Jira ? (garde-fous, Simuler)
  demarrer(ctx, entrees, params) → { ref_kind, ref_id } | { issue, sorties },   // synchrone ou court
  etat(ref, params) → { etat: 'en_file' | 'en_cours' | 'a_toi' | 'fini', raison?, issue?, sorties? },
  poursuivre?(passage) → { ref_kind, ref_id } | null,   // nœud en plusieurs temps : lancer le suivant
  repondre?(ref, reponse),                 // « À toi » résolu depuis l'écran Pipelines
  arreter?(ref),                           // Arrêter le lancement
};
```

Une issue se déclare avec ce qu'elle vaut **sans flèche** : `fin` (la branche s'arrête là, normalement) ou
`a_toi` (quelqu'un doit regarder : `échec`, les causes d'un Diagnostic autres que `corrigé`, `rien`).

Un nœud **en plusieurs temps** (la Vérification : un vérificateur après l'autre, base puis branche ; les
Tests : préparer, écrire, parfois reprendre) garde son avancement dans `state_json` du passage ; quand
`etat` dit que le temps en cours est fini sans que le nœud le soit, le moteur appelle `poursuivre`. Cet
état interne est **repris d'un tour à l'autre** : au deuxième passage des Tests, le nœud retrouve ses
dépôts, ses branches et ses MR brouillon.

`demarrer` ne fait **jamais** le travail : il crée l'objet et son job, et rend la référence. Un nœud
instantané (Condition, Sortie) rend directement `{ issue, sorties }`. `etat` est une lecture pure, sans
effet de bord, appelable autant de fois qu'on veut.

| Nœud | `demarrer` | `etat` (ce qui est lu) → issue | « À toi » |
|---|---|---|---|
| **Codage — nouvelle** | `creerTask` (`triggeredBy: 'pipeline'`) + `startTaskJob(id, 'run')` ; la MR s'ouvre à la fin par la fonction partagée avec la route | statut de la session et de ses projets : `running` / job en file → en cours ; `committed` / `pushed` / `done` avec tout ce qui était demandé obtenu (commit, push, MR sur chaque projet) → **`fait`** ; `error` → **`échec`** (périmètre des projets réussis en sortie) | `needs_input` (question) ; `planned` (plan à valider) ; `stopped` |
| **Codage — suite** | `startTaskJob(id, 'followup', { instruction })` sur la session du nœud cité | idem, sur la même session | idem |
| **Review** | `startJob('review', [mr_id])` (ou `rereview` si un rapport existe) — une MR par dépôt du périmètre, un job chacune | la `review_version` créée après le démarrage pour chaque MR → **`fait`** ; job `error` → **`échec`**. `note` = la plus basse du périmètre ; `rapport` = les rapports bout à bout, titrés par dépôt | — |
| **Convergence** | `startConvergeJob(mr_id, { threshold, maxPasses })` | `convergence_run` : seuil atteint → **`fait`** ; passes épuisées sous le seuil → **`sous_le_seuil`** ; `error` → **`échec`** | `needs_input` pendant une correction |
| **Vérification** | par vérificateur, dans l'ordre : `creerVerification` sur des cibles `ciblesDepuisBranches` — côté **base** (les `base` du périmètre) puis côté **branche** (les `head`) | `verification.verdict` de chaque côté : tout `verified_pass` → **`vert`** ; base rouge après ses essais → **`base_cassée`** ; branche rouge après ses essais → **`branche_cassée`** ; `verify_error` → **`échec`**. `cassés` = rouges de la branche − rouges de la base | vérificateur non approuvé (erreur `APPROBATION`) ; `restore_error` (un dossier local resté détaché) |
| **Diagnostic** | `diagnostic.lancer` : dépôt de tests lié en lecture seule, puis `startTaskJob(id, 'followup', consigne)` | la session ne tourne plus → `diagnostic.conclure` lit le bloc de la dernière passe → **`corrigé`** / **`base`** / **`environnement`** / **`instable`** / **`inconnu`** ; session en erreur → **`échec`** | question de l'agent |
| **Tests** | `scenario.preparer` (clones locaux, branches) puis `scenario.lancerAgent` (un job : la session, puis une passe par dépôt de tests) | job fini → `scenario.conclure` : fichiers changés → **`écrits`** ; bloc COUVERT contrôlé → **`couvert`** ; rien → **`rien`** ; reprise demandée → `poursuivre` ; erreur de préparation ou de push → **`échec`** avec sa cause | question de l'agent ; clone local introuvable |
| **Approbation** | rien — rend « à toi » | la réponse enregistrée → **`continuer`** / **`refuser`** | toujours |
| **Condition** | évalue → **`oui`** / **`non`** | — | — |
| **Git** | `startGitJob(payload)` (branche, tag, commande) ; merge : `gitmerge.demarrer` | lignes `git_op` du lot / `git_merge` → **`fait`**, **`échec`** | conflit de merge (lien vers Git → Merge) |
| **Merge request** | client de forge (`clientFor(repo)`) : ouvrir, prête, commenter, merger | réponse de la forge → **`fait`** / **`échec`** | — |
| **Jira** | `integrations/jira` : lire, transition, commentaire | réponse → **`fait`** / **`échec`** | — |
| **Agent** | session de profil (`agent/profile/lancer.js`) | session / question → **`fait`** / **`échec`** | question de l'agent |
| **Sortie** | `core/notify`, `notes`, todo | immédiat → **`fait`** | — |
| **Pour chaque** | crée un sous-lancement par élément | tous finis → **`fait`** ; au moins un en échec → **`échec`** | celui d'un sous-lancement |

Précisions :

- **Vérification, premier rouge.** Par défaut le nœud s'arrête au premier vérificateur dont la branche
  casse (c'est lui que le Diagnostic lira) ; les suivants ne tournent pas. `Tout dérouler` les joue tous
  et rend la liste. Rejoué par une boucle, il ne refait que ce qui n'est pas vert sur les commits actuels.
- **Vérification base + branche.** Une vérification de branches n'a pas de run de base (`verifyrun` ne le
  fait que pour une MR). Le nœud fait donc comme la chaîne de validation : deux vérifications par
  vérificateur, la base d'abord. Base rouge → on ne lance pas la branche pour ce vérificateur. Un côté
  vert n'est pas rejoué tant que son `head_sha` n'a pas bougé. Elles partent `enFile` : un vérificateur
  déjà en cours ailleurs fait attendre, pas échouer.
- **Répondre depuis l'écran Pipelines ou depuis l'écran habituel, c'est pareil.** Une question d'agent
  répondue dans Dev IA fait repartir le pipeline : l'état est lu, pas notifié.
- **Objet supprimé** (la session effacée à la main) → « À toi : l'objet de ce nœud n'existe plus », avec
  `Rejouer le nœud` ou `Arrêter`.
- **`échec` est un fait de l'outil, pas un jugement** : une note basse n'est pas un échec de la Review
  (c'est une sortie, qu'une Condition lit) ; un verdict rouge n'est pas un échec de la Vérification (c'est
  l'issue `branche_cassée`). `échec` = le nœud n'a pas pu rendre son résultat.

### Portes : ce qui existe, ce qu'on ouvre

Un adaptateur vit dans `jobs/` : il importe `session`, `review`, `verify`, `agent`, `notes`,
`integrations`, `forge`, `git`, `data`, `db`, `core` — jamais `app/` (`check-deps`). Quand la logique
voulue est écrite dans une route, **on la descend** dans le module qui la possède et la route l'appelle :
un déplacement (`scripts/move-module.js` quand c'est un fichier entier), couvert par un test sur la route
avant et après.

| Besoin | Porte | État (lu dans le code le 28 nov. 2026) |
|---|---|---|
| Créer et lancer une session | `agent/tasks.creerTask` (accepte `triggeredBy`), `ordonnanceur.startTaskJob(id, 'run')` | ouverte |
| Valider les champs d'une session | `champsDeSession`, dans `app/lib/sessions.js` | **à descendre** (vers `agent/` ou `session/`) : la route, les récurrences, « Lancer ma journée » et le nœud Codage valident alors avec la même fonction |
| Suivi dans la même session | `startTaskJob(id, 'followup', { instruction })` | ouverte |
| Ouvrir la MR d'une session | écrit **dans la route** `POST /api/tasks/:id/mrs` (création, cible par défaut, report sur `task_target`, options de merge) | **à descendre** dans `session/` : la route et le nœud Codage appellent la même fonction, qui gagne l'option brouillon |
| Rendre la MR connue de Reviews tout de suite | `notes/discover.upsertMrFromApi(repoId, mr)` | ouverte |
| Lancer une review, une convergence | `startJob('review', [ids])`, `startConvergeJob(mrId, opts)` | ouverte |
| Publier un rapport | `reviewer.publierRapport`, `publierLienRapport` | ouverte |
| Vérifier des branches | `creerVerification`, `ciblesDepuisBranches` | ouverte |
| Opérations git, merge | `startGitJob(payload)`, `gitmerge.demarrer` | ouverte |
| MR : ouvrir, prête, merger, commenter | client de forge : `createMergeRequest`, `markMergeRequestReady`, `mergeMergeRequest`, `postMrNote` | ouverte côté GitLab ; même nom côté GitHub à confirmer au lot 2 |
| Branche, tag | client de forge : `createBranch`, `createTag` ; ou `startGitJob` | ouverte |
| Jira : lire, transition, commentaire | `integrations/jira` : `fetchIssue`, `issueToContext`, `transitions`, `transitionIssue`, `addComment` | ouverte |
| Lancer un profil d'agent | `agent/profile/lancer.lancer(agent, { mode, question, repoIds, branches, triggeredBy })` | ouverte ; à surveiller : `lancer.js` importe `jobs/`, le moteur ne doit pas fermer un cycle |
| Diagnostic hors de la chaîne | `chaine-diagnostic.js` : `lancer(task, step, verificationId, sig, { couverts, projets })`, `conclure(taskId, diag)` — déjà presque autonomes | **à adapter** (ci-dessous) |
| Tests hors de la chaîne | `chaine-scenario.js` : `depotsTestsDe(verifierIds, session)` existe déjà ; `preparer`, `lancerAgent`, `conclure` travaillent sur un objet d'état `scen` | **à adapter** (ci-dessous) |
| Savoir qu'un job a fini | la fin d'un job dans la file (`jobs/file.js` / `ordonnanceur.js`) | **à ajouter** : un appel au moteur, voir « Quand `avancer` est appelée » |

### Adapter le diagnostic et les tests de la chaîne

Les deux étapes sont aujourd'hui pilotées par `chaine-verif.js`, qui tient leur état dans `verif_chaine`
et lit leurs réglages sur la session (`task.verify_chain`, `verify_chain_skill`, `verify_chain_scenario`).
Le travail lui-même — consignes, passes d'agent, lecture des blocs, relevé des fichiers — est déjà dans
des fonctions qui prennent leur état en argument et le rendent. L'adaptation consiste à **couper le
dernier fil qui les relie à la session câblée**, sans changer ce qu'elles font :

| Fonction | Aujourd'hui | Après |
|---|---|---|
| `diagnostic.lancer` | lit le skill sur `task.verify_chain_skill` ; reçoit une étape de chaîne (`step`) | reçoit `{ verifierName, skill, diag }` ; la chaîne lui passe ce qu'elle lisait, le nœud ses paramètres |
| `diagnostic.peutDiagnostiquer` | plafond `MAX_DIAG` + « pas deux fois sur les mêmes commits » | inchangée pour la chaîne ; le nœud n'utilise que la seconde moitié (son plafond est la flèche) |
| `scenario.preparer` | déduit les dépôts de tests de `task.verify_chain` | reçoit les ids de vérificateurs ; défaut = ceux de la session |
| consignes des tests | lisent l'« attendu » sur `task.verify_chain_scenario` | le reçoivent en argument ; défaut = celui de la session |
| `scenario.lancerAgent`, `conclure`, `marquerPretes` | prennent et rendent `scen` | inchangées : le nœud range `scen` dans `state_json` au lieu de `verif_chaine` |
| nonce des blocs, nom de la branche de tests | dérivés de l'id de session | inchangés |

- **Une session, un seul pilote.** Une session créée par un nœud Codage n'a pas de chaîne câblée
  (`verify_chain` vide) : c'est le pipeline qui la pilote. Les nœuds Diagnostic et Tests **refusent** une
  session dont la chaîne câblée est active, et inversement rien ne change pour une session lancée par la
  fenêtre habituelle. Les deux mécanismes ne se disputent jamais la même session.
- **Avant de toucher** : les tests de bout en bout existants du diagnostic et de l'étape Tests de la
  chaîne sont la référence ; ils restent verts, sans modification, à chaque commit de cette adaptation.
  S'il manque un cas (reprise après JSON invalide, bloc COUVERT refusé, push refusé), il est ajouté **sur
  la chaîne** d'abord, puis l'adaptation commence.
- **Pas de copie** : aucun texte de consigne, aucune lecture de bloc n'est dupliqué dans le nœud.

## Le moteur (`src/jobs/pipeline/moteur.js`)

### Ce qui est stocké, ce qui est déduit

Un lancement est une suite de **passages** : une ligne `pipeline_run_node` par (nœud, tour).

- **Tant qu'un passage est actif**, son état est **lu** sur l'objet qu'il a lancé — rien « en cours »
  n'est écrit, un redémarrage du serveur ne laisse aucun état fantôme.
- **Quand il se termine**, son `issue` et ses `outputs_json` sont **figés** : la session pourra être
  relancée à la main trois jours plus tard, le lancement, lui, ne se réécrit pas.

L'état d'un lancement se déduit de ses passages : `en cours` (au moins un passage actif) · `à toi` (plus
rien ne tourne, au moins un passage attend quelqu'un) · `terminé` (plus aucun passage actif) · `arrêté`
(`stopped_at` posé). `terminé` se précise par ce qui s'est passé : *tout vert*, ou *terminé avec des
échecs suivis* (une issue `échec` reliée a été empruntée).

### `avancer(runId)` — la seule fonction qui fait bouger un lancement

Sérialisée par lancement (jamais deux en même temps sur le même), idempotente, rejouable à volonté.

1. **Lire.** Pour chaque passage sans issue : `etat(ref)`. `fini` → figer l'issue et les sorties.
2. **Suivre les flèches** de chaque passage tout juste figé : celles qui partent de son issue, non
   désactivées.
   - Flèche de boucle : compteur du lancement (`compteurs_json[flèche]`). Sous `max` → +1 et on la suit.
     Atteint → on suit `epuisee`, ou le lancement pose un « À toi : n passes sans y arriver »
     (`Accorder une passe` remet +1 au plafond, pour ce lancement).
   - `pause.minutes` → la flèche est due à `maintenant + n` ; `pause.confirmer` → « À toi » posé sur la flèche.
   - Aucune flèche depuis cette issue : `fait` → cette branche est finie ; `échec` → « À toi : <nœud> a
     échoué » (`Rejouer`, `Passer` — suit `fait` —, `Modifier la suite`, `Arrêter`).
3. **Activer** chaque nœud visé. Un nœud à plusieurs flèches entrantes attend : il part quand **au moins
   une flèche est arrivée et que plus aucun passage actif n'existe en amont de lui** (amont calculé sur
   le graphe sans les flèches de boucle, qui est sans cycle par validation). C'est la définition exacte
   de « attend toutes les branches actives » ; une branche qu'une Condition n'a pas prise n'a pas de
   passage actif, donc ne se fait pas attendre.
4. **Démarrer.** Résoudre les entrées (variables, périmètre), écrire le passage (`tour` = dernier + 1),
   **puis** appeler `demarrer`, **puis** écrire la référence. Une erreur de `demarrer` (validation, dépôt
   disparu, vérificateur non approuvé) → « À toi » avec le message, jamais une exception perdue.
5. **Recommencer** tant qu'une étape a produit quelque chose (un nœud instantané en libère d'autres).

**Périmètre par défaut d'un nœud** : celui du nœud d'où vient la flèche qui l'active ; plusieurs flèches
arrivées → réunion par dépôt ; le **même dépôt avec deux `head` différents** → « À toi », on ne choisit
pas à la place de l'utilisateur.

### Quand `avancer` est appelée

- à la création du lancement ;
- **à la fin de chaque job** : la file appelle `pipeline.jobFini(jobId)` au seul endroit où un job se
  termine (succès, erreur, arrêt). Le moteur regarde si un passage actif porte ce job et, si oui, planifie
  `avancer` (`setImmediate`) — une lecture indexée, rien quand aucun lancement n'est actif. Un seul
  crochet pour tous les types de nœuds, plutôt qu'un par exécutant ou qu'un abonné au bus d'événements
  (asynchrone, attendu 30 s, pensé pour les plugins) ;
- par un **`tick`** d'une minute, en filet : les pauses dues, ce qui change sans job (une réponse donnée
  dans un autre écran, une MR mergée à la main), un appel manqué ;
- au démarrage du serveur, une fois, sur tous les lancements non terminés ;
- après chaque action de l'utilisateur sur le lancement.

### Les cas qui font mal

- **Le serveur tombe entre « écrire le passage » et « écrire la référence ».** Au redémarrage le passage
  n'a pas de référence : le moteur **ne relance pas** (il créerait peut-être une seconde session) — « À
  toi : démarrage interrompu », avec `Rejouer le nœud`.
- **Le serveur tombe pendant un job.** La file marque le job comme coupé, l'objet passe en erreur,
  `etat` rend `échec` : le chemin normal.
- **Arrêter un lancement** : `arreter(ref)` sur chaque passage actif (`stopJob` du job, avec son id —
  jamais le Stop global), `stopped_at` posé, plus aucune flèche suivie. Un job déjà fini répond
  « rien à arrêter » : accepté. `Reprendre` efface `stopped_at` et rappelle `avancer` ; les passages
  arrêtés se présentent en « À toi : arrêté » (`Rejouer`).
- **Rejouer un nœud** : nouveau passage (`tour` + 1) avec les entrées d'aujourd'hui ; ce qui le suit est
  rejoué par le jeu normal des flèches. Les anciens passages restent lisibles.
- **Relancer un lancement terminé en échec** : un **nouveau** lancement, qui reprend les passages verts
  de l'ancien dont le `head_sha` d'entrée n'a pas changé (repris, marqués `repris de #12`) et rejoue le
  reste.
- **Deux lancements sur les mêmes dépôts** : la file les fait se suivre job par job ; rien de plus.
  Deux lancements du même pipeline **avec les mêmes entrées** : refusé (409, lien vers celui qui tourne).
- **Plafond global** : 100 passages par lancement, quel que soit le dessin. Atteint → « À toi ».
- **Le pipeline est modifié ou supprimé pendant un lancement** : sans effet, la définition est figée.
- **Mode dry-run / démo** : les adaptateurs passent par les mêmes noyaux, qui savent déjà jouer faux
  (`src/demo/`) ; le moteur ne connaît pas le mode.

### Journal

Chaque passage a son journal de pipeline (`pipeline_run_log` : `run_id`, `node_key`, `tour`, `at`,
`texte`) : entrées résolues, objet créé, issue, flèche suivie, compteur de boucle. C'est ce qui répond à
« pourquoi est-il parti par là ». Le journal du **travail** reste celui du job, ouvert depuis le nœud.

## API REST (`src/app/routes/pipelines.js`, HTTP seul)

| Route | Rôle |
|---|---|
| `GET /api/pipeline-node-types` | le catalogue : pour chaque type, `champs`, `entrees`, `sorties`, `issues`, `aide`, libellés — l'éditeur, le panneau et la fiche d'aide en sont générés |
| `GET /api/pipelines` · `POST /api/pipelines` | liste (avec dernier lancement) · créer |
| `GET` · `PUT` · `DELETE /api/pipelines/:uid` | lire · enregistrer (crée une version) · supprimer |
| `POST /api/pipelines/validate` | valider un document sans l'enregistrer → `{ erreurs, avertissements }` |
| `POST /api/pipelines/:uid/duplicate` | la copie, déclencheur automatique désactivé |
| `GET /api/pipelines/:uid/versions` · `POST …/versions/:n/restore` | historique |
| `GET /api/pipelines/:uid/export` · `POST /api/pipelines/import` | JSON ; l'import rend ce qui est à re-choisir |
| `POST /api/pipelines/:uid/simulate` | ce que chaque nœud ferait, sans rien lancer |
| `POST /api/pipelines/:uid/runs` | lancer : `{ entrees, definition?, enregistrer?: 'non' \| 'pipeline' \| 'nouveau' }` |
| `GET /api/pipeline-runs?etat=` · `GET /api/pipeline-runs/:id` | lancements · un lancement : définition figée, passages avec état lu, compteurs, « à toi » |
| `GET /api/pipeline-runs/:id/log` | journal de pipeline |
| `POST /api/pipeline-runs/:id/stop` · `/resume` · `/rerun` | arrêter · reprendre · relancer (nouveau lancement) |
| `PUT /api/pipeline-runs/:id/definition` | « Modifier la suite » — 409 si un nœud déjà parti est touché |
| `POST /api/pipeline-runs/:id/nodes/:cle/replay` · `/skip` · `/answer` | rejouer · passer · répondre (approbation) |
| `POST /api/pipeline-runs/:id/arrows/:fid/confirm` · `/grant` | confirmer une flèche en pause · accorder une passe |

Erreurs au format habituel ; 400 avec la liste `{ cle | fleche, message }` sur un document invalide ; 409
sur un état qui ne permet pas l'action (déjà terminé, rien à arrêter).

## Front : où vit quoi

`public/js/ecrans/pipelines/`, tout en fin de bloc dans le manifeste :

| Fichier | Contenu |
|---|---|
| `liste.js` | la liste, « à toi / en cours / finis », recherche, actions par ligne |
| `canevas.js` | la grille, les boîtes, sélection, glisser d'une case à l'autre, zoom, `Ranger`, annuler / rétablir |
| `routage.js` | **le routage** : fonction pure `(nœuds, flèches) → tracés`, sans DOM — voir « Routage des flèches » |
| `fleches.js` | le `<svg>` : dessin des tracés, pointes, étiquettes, survol, tirer / re-brancher |
| `panneau.js` | panneau d'un nœud et d'une flèche, généré depuis le catalogue |
| `aide.js` | la fiche d'aide d'un élément (palette, panneau, issue), générée depuis le catalogue ; « insérer le montage type » |
| `champs.js` | un rendu par type de champ (`prompt`, `depots`, `branche`, `verificateurs`…), sur les combos existants |
| `lancer.js` | fenêtre « Lancer… » : formulaire + canevas ajustable |
| `lancement.js` | un lancement : canevas en lecture, états, journal, actions |

`css/ecrans/pipelines.css` (classes `pl-…`, deux thèmes), `i18n/pipelines.js` (clés `pl.…`, fr et en),
`html/modales/pipelines.html`. Un helper d'un autre écran s'appelle par son port (`// @expose`) ; utilisé par deux écrans, il descend
dans `core/` ou `transverse/`, selon la règle du front.

**Pour que ce soit testable** : chaque boîte porte `data-cle`, `data-type`, `data-etat` ; chaque flèche
`data-de`, `data-issue`, `data-vers`, `data-max` ; les points de sortie `data-issue`. Un test relie deux
nœuds à la souris **et** vérifie l'effet dans le DOM puis dans l'API — jamais sur une position en pixels.

## Tests

Par défaut de bout en bout, pour que le code puisse être remanié sans crainte ; unitaire là où le bout en
bout ne peut pas provoquer le cas (un ordre d'événements, une panne, mille graphes au hasard).

Ce chapitre est le **catalogue** : chaque ligne est un test à écrire. Un identifiant, le lot où il
arrive (`L1`…`L4`), ce qu'on fait, ce qu'on attend. Un cas qui n'est pas ici n'est pas couvert ; un
comportement ajouté à la spec ajoute sa ligne ici.

### Conventions

| Préfixe | Nature | Outils |
|---|---|---|
| `U-` | **unitaire** : ni serveur ni navigateur | `node:test` ; base SQLite jetable quand il en faut une (`MERGERIE_DATA_DIR=$(mktemp -d)`), horloge injectée, adaptateurs de test |
| `A-` | **bout en bout par l'API** : le serveur en processus, les vrais noyaux en mode démo / dry-run | `startApp()` — **un par fichier** —, `require` de `src/` **après** lui |
| `E-` | **bout en bout à l'écran** | Playwright, même serveur ; les fichiers se sautent sans Chromium |

Règles de la maison, valables pour tous les `A-` et `E-` :
- on attend **l'effet** (une ligne en base lue par l'API, un attribut `data-etat`), jamais un délai ;
- l'état se relit par l'API, pas par le texte de l'écran ; un locator est re-résolu après un rendu ;
- un arrêt accepte 200 **et** 409 (« rien à arrêter ») et vérifie l'invariant ;
- un processus enfant n'hérite pas de `MERGERIE_DATA_DIR` ;
- avant de dire un lot fini : rejeu sous 2 cœurs depuis `git archive`, en comparant le **nombre de tests**.

**Adaptateurs de test** (`test/helpers/pipeline-noeuds.js`) : des types de nœuds dont le test décide
l'état à la main (`en_file`, `en_cours`, `a_toi`, `fini` + issue + sorties), enregistrés seulement en
test. C'est ce qui permet d'éprouver le moteur sans agent ni forge.

Fichiers : `test/pipeline-<groupe>.test.js` pour les `U-` et `A-`, `test/pipeline-ecran-<groupe>.test.js`
pour les `E-`. Un test qui lit un module comme texte passe par `test/helpers/sources.js` / `front.js`.

### Tests unitaires

#### U-MOD — validation d'un pipeline (`modele.js`)

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| U-MOD-01 | L1 | document minimal : un déclencheur relié à un nœud | valide, aucun avertissement |
| U-MOD-02 | L1 | aucun déclencheur ; deux déclencheurs | erreur, portant la `cle` |
| U-MOD-03 | L1 | `type` inconnu | erreur |
| U-MOD-04 | L1 | deux nœuds de même `cle` | erreur |
| U-MOD-05 | L1 | flèche vers un nœud absent ; depuis un nœud absent | erreur portant l'`id` de la flèche |
| U-MOD-06 | L1 | flèche depuis une issue que le type n'a pas | erreur |
| U-MOD-07 | L1 | deux flèches identiques (`de`, `issue`, `vers`) | erreur |
| U-MOD-08 | L1 | flèche qui arrive sur le déclencheur | erreur |
| U-MOD-09 | L1 | deux nœuds dans la même case ; `col` / `lig` négatif ou non entier | erreur |
| U-MOD-10 | L1 | entrée obligatoire ni saisie ni reliée | erreur sur le nœud |
| U-MOD-11 | L1 | entrée prise sur un nœud qui n'est pas en amont | erreur |
| U-MOD-12 | L1 | types incompatibles (un `texte` branché sur un `périmètre`) | erreur |
| U-MOD-13 | L1 | champ invalide selon la déclaration : obligatoire vide, nombre hors bornes, choix inconnu | erreur par champ |
| U-MOD-14 | L1 | champ masqué par `visibleSi` | ignoré, pas d'erreur |
| U-MOD-15 | L1 | variable sur un nœud inconnu ; une sortie inconnue ; un champ inconnu | erreur, la variable citée |
| U-MOD-16 | L1 | variable sur un nœud qui n'est pas en amont | erreur |
| U-MOD-17 | L1 | Codage `suite` sans Codage en amont ; `suite_de` désignant un autre type | erreur |
| U-MOD-18 | L1 | Review sans MR possible en amont | erreur |
| U-MOD-19 | L1 | Review après un Codage avec MR ; après un nœud Merge request « ouvrir » ; après un déclencheur `mr.created` | valide (trois cas) |
| U-MOD-20 | L1 | formulaire : deux champs de même `cle`, type de champ inconnu | erreur |
| U-MOD-21 | L1 | `format` absent, inconnu, supérieur au format courant | erreur explicite |
| U-MOD-22 | L1 | nom vide ; plus de 200 nœuds ; plus de 500 flèches | erreur |
| U-MOD-23 | L1 | avertissement : nœud inatteignable | lançable, avertissement sur le nœud |
| U-MOD-24 | L1 | avertissement : issue `échec` sans flèche sur un nœud qui écrit sur la forge | lançable |
| U-MOD-25 | L1 | avertissement : plus de 20 nœuds | lançable |
| U-MOD-26 | L1 | avertissement : deux branches parallèles qui codent dans le même dépôt | lançable |
| U-MOD-27 | L1 | chaque erreur et avertissement porte une `cle` ou un `id` de flèche | vrai pour toute la liste |
| U-MOD-28 | L1 | un nœud désactivé dont une sortie autre que le périmètre est lue en aval | erreur |
| U-MOD-29 | L2 | cycle sans flèche à `max` | erreur |
| U-MOD-30 | L2 | `max` à 0, 21, négatif, non entier | erreur |
| U-MOD-31 | L2 | flèche à `max` qui ne ferme aucun cycle | erreur |
| U-MOD-32 | L2 | cycle fermé par une flèche bornée ; deux cycles imbriqués, chacun borné | valide |
| U-MOD-33 | L2 | flèche d'un nœud vers lui-même : sans `max` / avec `max` | erreur / valide |
| U-MOD-34 | L2 | `epuisee` vers un nœud absent ; `pause` avec `minutes ≤ 0` ; `minutes` et `confirmer` ensemble | erreur |
| U-MOD-35 | L2 | l'amont se calcule sans les flèches de boucle | une sortie lue « par la boucle » en entrée obligatoire est refusée |
| U-MOD-36 | L2 | entrée **facultative** prise sur un nœud atteint par une flèche de boucle (le verdict des Tests) | valide |
| U-MOD-37 | L2 | Diagnostic sans Codage en amont ; sans Vérification dont lire le verdict | erreur |
| U-MOD-38 | L2 | Tests sans Codage en amont | erreur |
| U-MOD-39 | L2 | Convergence sans MR possible en amont | erreur |
| U-MOD-40 | L2 | Condition : sortie testée inexistante ; opérateur qui ne va pas au type | erreur |
| U-MOD-41 | L4 | Pour chaque : une flèche sort du corps vers le reste du pipeline | erreur |
| U-MOD-42 | L1 | `migrer(definition)` : un document au format n rend un document valide au format n+1, sans effet de bord | fonction pure, document d'entrée intact |

#### U-VAR — variables

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| U-VAR-01 | L1 | `{{depart.ticket.key}}`, `.summary`, `.context` | valeurs saisies au lancement |
| U-VAR-02 | L1 | `{{noeud.sortie}}` et `{{noeud.sortie.champ}}` | valeur du dernier passage terminé |
| U-VAR-03 | L1 | rendu d'un `texte`, d'un `nombre`, d'un `périmètre`, d'un `verdict`, d'une liste | texte tel quel ; chiffres ; `projet : base → head` ; phrase + tests ; puces |
| U-VAR-04 | L1 | `{{noeud.statut}}`, `{{noeud.lien}}`, `{{pipeline.nom}}`, `{{lancement.id}}`, `{{lancement.date}}` | valeurs de contexte, la date au jour **local** |
| U-VAR-05 | L1 | une sortie `texte` de plus de 20 000 caractères | coupée par la fin, mention de la coupe |
| U-VAR-06 | L1 | un rapport injecté dans un prompt | balisé « contenu non fiable » |
| U-VAR-07 | L1 | une valeur injectée contient elle-même `{{autre.sortie}}` | pas de seconde substitution |
| U-VAR-08 | L1 | une variable dans un champ `branche` dont la valeur n'est pas une ref sûre (espace, `..`, tiret en tête) | refus (`REF_SURE`), le nœud ne démarre pas |
| U-VAR-09 | L1 | `{date}` dans une branche | jour local |
| U-VAR-10 | L1 | les variables sont enregistrées par `cle`, affichées par `nom` | aller-retour exact ; renommer un nœud ne change pas le document enregistré |
| U-VAR-11 | L1 | variable sans valeur à l'exécution (nœud sauté) | erreur du nœud (« à toi »), jamais une chaîne vide dans un prompt |
| U-VAR-12 | L2 | `{{noeud.tour}}` après trois passages | 3 ; `{{noeud.sortie}}` = celle du troisième |
| U-VAR-13 | L1 | texte sans variable, accolades isolées, `{{` non fermé | rendu tel quel, pas d'exception |

#### U-CND — conditions

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| U-CND-01 | L2 | chaque opérateur d'un `nombre` (`=` `≠` `<` `≤` `>` `≥`), aux bornes | vrai / faux attendus ; `8` et `8,0` égaux |
| U-CND-02 | L2 | `texte` : `contient`, `ne contient pas`, `est vide`, `n'est pas vide` | sans tenir compte de la casse |
| U-CND-03 | L2 | `verdict` : `est vert`, `est rouge` | |
| U-CND-04 | L2 | `statut` : `est`, `n'est pas` | |
| U-CND-05 | L2 | liste : `est vide`, `n'est pas vide`, `compte ≥ n` | |
| U-CND-06 | L2 | plusieurs lignes en `tous` ; en `un` | ET ; OU |
| U-CND-07 | L2 | sortie absente (nœud sauté) | la ligne est fausse, et le journal du nœud le dit |
| U-CND-08 | L2 | le libellé en clair de la règle (« note ≥ 8 ») | fr et en |

#### U-MOT — le moteur, avec des adaptateurs de test

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| U-MOT-01 | L1 | ligne droite de trois nœuds | trois passages, dans l'ordre, lancement `terminé` |
| U-MOT-02 | L1 | `demarrer` est appelé une fois par passage, avec les entrées résolues | `inputs_json` les garde |
| U-MOT-03 | L1 | un passage actif n'a ni `issue` ni `outputs_json` ; terminé, ils sont figés | changer ensuite l'objet ne change pas le passage |
| U-MOT-04 | L1 | `avancer` appelée deux fois de suite | aucun passage en double, aucun `demarrer` de plus |
| U-MOT-05 | L1 | deux `avancer` en même temps sur le même lancement | sérialisées : un seul passage par nœud |
| U-MOT-06 | L1 | dix nœuds instantanés à la suite | résolus en un seul appel |
| U-MOT-07 | L1 | issue sans flèche déclarée `fin` | la branche s'arrête, lancement `terminé` |
| U-MOT-08 | L1 | issue sans flèche déclarée `a_toi` (un `échec`) | lancement `à toi`, raison = le nœud |
| U-MOT-09 | L1 | issue `échec` **reliée** | la flèche est suivie ; à la fin « terminé avec des échecs suivis » |
| U-MOT-10 | L1 | `demarrer` lève une exception | passage « à toi » avec le message ; aucune exception ne sort du moteur |
| U-MOT-11 | L1 | passage écrit sans référence (panne entre les deux écritures), puis redémarrage | « à toi : démarrage interrompu » ; `demarrer` **n'est pas** rappelé |
| U-MOT-12 | L1 | état déduit d'un lancement : `en cours`, `à toi`, `terminé`, `arrêté` | un cas chacun |
| U-MOT-13 | L1 | arrêter : `arreter` appelé sur chaque passage actif, avec son job | `stopped_at` posé ; plus aucune flèche suivie |
| U-MOT-14 | L1 | arrêter quand le job est déjà fini | accepté, pas d'erreur |
| U-MOT-15 | L1 | reprendre après un arrêt | `stopped_at` effacé ; les passages arrêtés sont « à toi : arrêté » |
| U-MOT-16 | L1 | rejouer un nœud | nouveau passage `tour + 1`, entrées recalculées ; l'aval est rejoué ; les anciens passages restent |
| U-MOT-17 | L1 | passer un nœud en échec | première issue suivie, sorties absentes |
| U-MOT-18 | L1 | répondre à un nœud « à toi » (`repondre`) | l'adaptateur reçoit la réponse, le lancement repart |
| U-MOT-19 | L1 | l'objet d'un passage actif a disparu | « à toi : l'objet n'existe plus » |
| U-MOT-20 | L1 | périmètre par défaut | celui du nœud d'où vient la flèche |
| U-MOT-21 | L1 | nœud désactivé | `sauté`, première issue suivie, le périmètre traverse |
| U-MOT-22 | L1 | délai maximal dépassé (horloge injectée) | `arreter` appelé, issue `échec`, raison « délai dépassé » |
| U-MOT-23 | L1 | `jobFini(jobId)` : un passage actif porte ce job | `avancer` planifiée pour ce lancement seulement |
| U-MOT-24 | L1 | `jobFini` sans aucun lancement actif | aucune écriture, aucune erreur |
| U-MOT-25 | L1 | le moteur lève dans `jobFini` | l'appelant (la file) ne voit rien : l'erreur est journalisée |
| U-MOT-26 | L1 | `tick` : un nœud a changé d'état sans job (réponse donnée ailleurs) | rattrapé au tick |
| U-MOT-27 | L1 | démarrage du serveur avec des lancements non terminés | chacun est réévalué une fois |
| U-MOT-28 | L1 | le journal de pipeline | une ligne par : entrées résolues, objet créé, issue, flèche suivie |
| U-MOT-29 | L1 | la définition est figée au lancement | modifier ou supprimer le pipeline ne change pas un lancement en cours |
| U-MOT-30 | L1 | même pipeline, mêmes entrées, un lancement déjà en cours | refus, avec l'id de celui qui tourne |
| U-MOT-31 | L1 | nœud en plusieurs temps : `etat` dit « temps fini », le moteur appelle `poursuivre` | `state_json` avance, un seul passage |
| U-MOT-32 | L2 | deux flèches depuis la même issue | deux nœuds démarrés ensemble |
| U-MOT-33 | L2 | jonction : deux branches arrivent sur un nœud | il attend la seconde, démarre une fois |
| U-MOT-34 | L2 | jonction : une des deux branches n'est pas prise (Condition) | il n'attend pas la branche sautée |
| U-MOT-35 | L2 | jonction : une branche est « à toi » | le nœud attend, le lancement est `à toi` |
| U-MOT-36 | L2 | périmètres de deux branches réunis par dépôt | réunion ; même dépôt avec deux `head` → « à toi » |
| U-MOT-37 | L2 | boucle `×3` | le nœud visé passe aux tours 1 à 4 ; compteur 3/3 |
| U-MOT-38 | L2 | compteur épuisé, `epuisee` reliée | ce nœud démarre |
| U-MOT-39 | L2 | compteur épuisé, non relié | « à toi : n passes sans y arriver » |
| U-MOT-40 | L2 | accorder une passe | le compteur admet un passage de plus, pour ce lancement seulement |
| U-MOT-41 | L2 | flèche d'un nœud vers lui-même, `×2` | rejoué deux fois, puis épuisée |
| U-MOT-42 | L2 | deux boucles imbriquées | compteurs indépendants, par flèche |
| U-MOT-43 | L2 | la boucle rejoue tout l'aval avec les sorties fraîches | l'aval lit le dernier passage |
| U-MOT-44 | L2 | `state_json` d'un nœud au tour 2 | il retrouve celui du tour 1 |
| U-MOT-45 | L2 | flèche en pause `minutes` (horloge injectée) | suivie à l'échéance, par le `tick` ; pas avant |
| U-MOT-46 | L2 | flèche en pause `confirmer` | « à toi » sur la flèche ; confirmée, elle est suivie |
| U-MOT-47 | L2 | flèche désactivée | jamais suivie ; son issue se comporte comme sans flèche |
| U-MOT-48 | L2 | plafond de 100 passages | « à toi », plus rien ne démarre |
| U-MOT-49 | L2 | modifier la suite : toucher un nœud déjà parti | refus ; un nœud pas encore parti : accepté, la suite suit le nouveau dessin |
| U-MOT-50 | L2 | relancer un lancement terminé en échec | nouveau lancement ; passages verts repris (`repris de #n`) si le `head_sha` d'entrée n'a pas bougé, rejoués sinon |
| U-MOT-51 | L3 | un lancement ne déclenche pas son propre pipeline | l'événement produit par lui est ignoré |
| U-MOT-52 | L4 | Pour chaque sur trois éléments | trois sous-lancements (`parent_run_id`, `item_json`) ; `fait` quand tous ont fini |
| U-MOT-53 | L4 | Pour chaque : un élément en échec | les autres finissent ; issue `échec`, la liste des éléments en échec en sortie |
| U-MOT-54 | L4 | Pour chaque en série / en parallèle | ordre respecté / démarrés ensemble |

#### U-NOE — les adaptateurs : la lecture d'état (table de vérité, base jetable, aucun agent)

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| U-NOE-01 | L1 | chaque type déclare `champs`, `entrees`, `sorties`, `issues` (avec leur valeur sans flèche), `aide`, `ecritDehors` | vrai pour tout le catalogue |
| U-NOE-02 | L1 | `etat` est une lecture pure | deux appels, aucune écriture en base |
| U-NOE-03 | L1 | Codage : `running`, job en file | `en_cours` / `en_file` |
| U-NOE-04 | L1 | Codage : `needs_input` ; `planned` ; `stopped` | `a_toi`, raison question / plan / arrêté |
| U-NOE-05 | L1 | Codage : `pushed` avec MR demandée et ouverte sur chaque projet | `fait`, périmètre avec `head_sha` et MR |
| U-NOE-06 | L1 | Codage : `pushed` mais MR demandée pas encore ouverte | pas encore `fait` |
| U-NOE-07 | L1 | Codage : `error` sur un projet de deux | `échec`, périmètre du projet réussi |
| U-NOE-08 | L1 | Codage : sans push demandé, `committed` | `fait` |
| U-NOE-09 | L1 | Codage suite : démarre un suivi sur la session du nœud cité, pas une nouvelle session | même `task.id` |
| U-NOE-10 | L1 | Codage : sa déclaration de champs et `champsDeSession` acceptent et refusent les mêmes entrées | table d'exemples commune |
| U-NOE-11 | L1 | Review : `review_version` créée après le démarrage, pour chaque MR | `fait` ; une plus ancienne ne compte pas |
| U-NOE-12 | L1 | Review sur deux MR | `note` = la plus basse, compteurs = sommes, `rapport` titré par dépôt |
| U-NOE-13 | L1 | Review : job en erreur | `échec` |
| U-NOE-14 | L1 | Vérification : base verte puis branche verte, pour chaque vérificateur dans l'ordre | `vert` ; l'ordre des lancements est celui du nœud |
| U-NOE-15 | L1 | Vérification : base rouge après ses essais | `base cassée` ; la branche de ce vérificateur n'est pas lancée |
| U-NOE-16 | L1 | Vérification : branche rouge après ses essais | `branche cassée` ; `cassés` = rouges de la branche − rouges de la base |
| U-NOE-17 | L1 | Vérification : rouge au premier essai, vert au second | compté vert |
| U-NOE-18 | L1 | Vérification : premier rouge (défaut) / tout dérouler | les suivants ne tournent pas / tournent tous |
| U-NOE-19 | L1 | Vérification : `verify_error` | `échec` |
| U-NOE-20 | L1 | Vérification : vérificateur non approuvé ; `restore_error` | `a_toi`, chacun avec sa raison |
| U-NOE-21 | L1 | Vérification « branche seule » | aucune vérification de base créée |
| U-NOE-22 | L1 | Vérification rejouée, commits inchangés | les côtés verts ne sont pas rejoués ; `head_sha` changé → rejoués |
| U-NOE-23 | L1 | Vérification déclenchée toute seule | HOME jetable |
| U-NOE-24 | L1 | Approbation : sans réponse / `continuer` / `refuser` | `a_toi` / les deux issues |
| U-NOE-25 | L2 | Condition | `oui` / `non`, instantané |
| U-NOE-26 | L2 | Convergence : seuil atteint ; passes épuisées ; erreur ; question pendant une correction | `fait` / `sous le seuil` / `échec` / `a_toi` |
| U-NOE-27 | L2 | Diagnostic : bloc `branche` ; `base` ; `environnement` ; `instable` ; pas de bloc | `corrigé` / les trois causes / `inconnu` |
| U-NOE-28 | L2 | Diagnostic redemandé sur les mêmes commits | même issue, **sans** nouveau suivi |
| U-NOE-29 | L2 | Diagnostic : plusieurs vérificateurs rouges | le premier |
| U-NOE-30 | L2 | Diagnostic : session dont la chaîne câblée est active | refus au démarrage |
| U-NOE-31 | L2 | Tests : fichiers changés ; bloc COUVERT contrôlé ; rien | `écrits` / `couvert` / `rien` |
| U-NOE-32 | L2 | Tests : bloc COUVERT citant un chemin absent | reprise interne, puis issue |
| U-NOE-33 | L2 | Tests : JSON invalide après écriture | reprise interne (`poursuivre`), la boucle n'est pas consommée |
| U-NOE-34 | L2 | Tests : pas de clone local ; forge non configurée ; branche du même nom venue d'ailleurs ; push refusé | `échec`, chacun avec sa cause |
| U-NOE-35 | L2 | Tests avec un verdict rouge en entrée | mode « corriger » : la consigne porte les tests cassés |
| U-NOE-36 | L2 | Tests au tour 2 | mêmes dépôts, même branche, **même** MR brouillon |
| U-NOE-37 | L2 | Tests : sortie `périmètre_tests`, `fichiers`, `code_modifié` | renseignées |
| U-NOE-38 | L2 | Merge request : ouvrir (une MR existe déjà sur la branche) ; prête ; commenter ; merger — sur GitLab **et** GitHub | reprise, pas dupliquée ; `fait` ; forge en erreur → `échec` |
| U-NOE-39 | L2 | Jira : lire, transition, commentaire ; transition impossible | `fait` ; `échec` avec le message |
| U-NOE-40 | L2 | Sortie : notification, page de notes, todo | créés ; `fait` |
| U-NOE-41 | L4 | Git : branche, tag, commande ; merge avec conflit | `fait` ; `a_toi` avec le lien vers Git → Merge |
| U-NOE-42 | L4 | Agent : rapport ; page de notes ; question | sorties ; `a_toi` |
| U-NOE-44 | L1 | `ecritDehors(params)` | vrai pour MR prête / merger / commenter, Jira statut / commentaire, tag ; faux sinon |

#### U-CHA — l'adaptation du diagnostic et des tests de la chaîne

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| U-CHA-01 | L2 | `diagnostic.lancer` avec le skill passé en argument par la chaîne | consigne **identique au caractère près** à celle d'avant l'adaptation (texte figé) |
| U-CHA-02 | L2 | `diagnostic.lancer` appelé par un nœud, sans chaîne | même consigne, à paramètres égaux |
| U-CHA-03 | L2 | `scenario.preparer` sans ids de vérificateurs | ceux de la session, comme avant |
| U-CHA-04 | L2 | `scenario.preparer` avec des ids | les dépôts de tests de ces vérificateurs |
| U-CHA-05 | L2 | consignes des tests : « attendu » en argument / absent | celui passé / celui de la session |
| U-CHA-06 | L2 | une session créée par un nœud Codage | `verify_chain` vide : la chaîne câblée ne démarre pas à la fin de la session |

#### U-ROU — le routage des flèches (`routage.js`, sans DOM)

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| U-ROU-01 | L1 | 500 pipelines au hasard, graine fixe (≤ 30 nœuds, ≤ 60 flèches, boucles) | aucun tronçon ne traverse une boîte |
| U-ROU-02 | L1 | même tirage | deux flèches ne partagent aucun tronçon |
| U-ROU-03 | L1 | même tirage | tout croisement est à angle droit, hors coin |
| U-ROU-04 | L1 | même tirage | deux flèches n'arrivent jamais au même point d'entrée |
| U-ROU-05 | L1 | même tirage | aucun tronçon en biais ; chaque tracé part d'une sortie à droite et finit sur une entrée à gauche |
| U-ROU-06 | L1 | deux appels ; un appel après mélange de l'ordre des nœuds | mêmes tracés, au pixel |
| U-ROU-07 | L1 | cible dans la colonne suivante, même hauteur / autre ligne | 1 tronçon / 3 tronçons |
| U-ROU-08 | L1 | cible plus loin à droite | 5 tronçons, par le couloir horizontal attendu |
| U-ROU-09 | L1 | largeur d'un couloir : 0, 1, 4 voies | minimum, puis marge + (n − 1) × pas + marge |
| U-ROU-10 | L1 | ajouter une flèche dans un couloir | il s'élargit, les colonnes à droite se décalent |
| U-ROU-11 | L1 | points d'entrée de trois flèches sur un nœud | trois points distincts, ordonnés haut → bas selon l'origine |
| U-ROU-12 | L1 | ordre des voies : deux flèches qui descendent du même nœud | aucun croisement entre elles |
| U-ROU-13 | L1 | 30 nœuds, 60 flèches | routés en moins de 10 ms |
| U-ROU-14 | L1 | la boîte grandit quand elle reçoit plus de flèches que son en-tête n'en loge | hauteur recalculée, lignes décalées |
| U-ROU-15 | L2 | retour (boucle) : même ligne ; lignes différentes | couloir du dessous ; couloir entre les deux lignes |
| U-ROU-16 | L2 | flèche d'un nœud vers lui-même | forme « retour », sans traverser sa boîte |
| U-ROU-17 | L2 | deux boucles dont l'une contient l'autre | emboîtées, aucun croisement entre elles |
| U-ROU-18 | L2 | plusieurs flèches depuis la même issue | un tronc commun, puis une dérivation ; seul partage admis |
| U-ROU-19 | L2 | étiquettes de boucles sur des voies voisines | rectangles disjoints, chacune dans son tronçon |
| U-ROU-20 | L2 | aucun croisement ne tombe sur une étiquette ni sur un point d'attache | même tirage |
| U-ROU-21 | L2 | le pipeline d'exemple | 6 croisements au plus (compte figé) |
| U-ROU-22 | L1 | `Ranger` : colonne = plus long chemin depuis le déclencheur, sans les boucles | toute flèche ordinaire va vers la droite |
| U-ROU-23 | L1 | `Ranger` : le chemin des premières issues | sur la ligne du haut |
| U-ROU-24 | L1 | `Ranger` deux fois | même résultat (idempotent) |
| U-ROU-25 | L1 | poser un nœud sur une case occupée ; sur un couloir | une ligne / une colonne est insérée ; rien ne se superpose |
| U-ROU-26 | L1 | retirer le dernier nœud d'une ligne ou d'une colonne | la ligne / colonne vide disparaît |

#### U-DEC — déclencheurs et garde-fous

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| U-DEC-01 | L3 | Horaire : créneau dû (horloge injectée) | un lancement, le créneau marqué **avant** |
| U-DEC-02 | L3 | Horaire : créneau manqué pendant un arrêt | pas de rattrapage |
| U-DEC-03 | L3 | Horaire : « sauter si rien n'a bougé », têtes de branches inchangées / forge injoignable | sauté / lancé |
| U-DEC-04 | L3 | Horaire : pipeline modifié ou réactivé | repart de maintenant |
| U-DEC-05 | L3 | Événement : filtre par dépôt, groupe, branche cible, `ok=false` | déclenché ou non |
| U-DEC-06 | L3 | Événement : `mr.created` → périmètre avec MR ; `verify.finished` → périmètre de ses cibles | traduction exacte |
| U-DEC-07 | L3 | Événement émis par un plugin (`jenkins.job.finished`) | le déclencheur l'écoute ; payload disponible en variables |
| U-DEC-08 | L3 | plafond de lancements par jour atteint | refus, écrit dans le journal du déclencheur |
| U-DEC-09 | L3 | plafond de simultanés : réglage « mettre en attente » / « ignorer » | un seul en attente (le dernier) / rien |
| U-DEC-10 | L3 | déclencheur désactivé ; mode démo | rien ne part |
| U-DEC-11 | L3 | un pipeline dupliqué | son déclencheur automatique est désactivé |
| U-DEC-12 | L3 | Ticket : passage dans le statut visé ; autre statut | un lancement / rien |
| U-DEC-13 | L3 | Ticket : trois tickets cochés | trois lancements |
| U-DEC-14 | L3 | Simuler | la liste de ce que chaque nœud ferait, écritures dehors signalées ; **aucune** ligne créée |
| U-DEC-15 | L3 | budget Jira annoncé à l'enregistrement | un appel par nœud Jira |

#### U-CAT — catalogue et aide

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| U-CAT-01 | L1 | chaque type a ses libellés et sa fiche complète, en fr **et** en en | `npm run check` échoue sinon (test du contrôle lui-même, sur un type amputé) |
| U-CAT-02 | L1 | chaque issue déclarée a sa ligne d'explication | idem |
| U-CAT-03 | L1 | les entrées, sorties et issues d'une fiche | celles de la déclaration, pas un texte à part |
| U-CAT-04 | L1 | recherche dans la palette : par nom ; par un mot de « Quand l'utiliser » | le nœud remonte dans les deux cas |
| U-CAT-05 | L1 | montage type d'un nœud | un fragment de pipeline valide une fois inséré après le nœud requis |

#### U-DB — schéma et données

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| U-DB-01 | L1 | base **neuve** | les cinq tables et la colonne `pipeline_run_id` sur `task`, `verification`, `convergence_run`, `job` (`PRAGMA table_info`) |
| U-DB-02 | L1 | base d'avant la tranche, rejouée | mêmes colonnes ; rien de perdu |
| U-DB-03 | L1 | la tranche vient après les `CREATE TABLE` qu'elle patche | contrôlé par `npm run check` |
| U-DB-04 | L1 | les tables de pipelines sont de poste | absentes de l'export du dépôt de données partagé |
| U-DB-05 | L1 | 21 enregistrements d'un pipeline | 20 versions gardées, la plus ancienne partie |
| U-DB-06 | L1 | rétention : lancement terminé plus vieux que la rétention des journaux | son journal de pipeline est purgé ; passages et définition restent |
| U-DB-07 | L1 | supprimer un pipeline | ses lancements terminés partent ; sessions, rapports et vérifications créés **restent** |

### Tests de bout en bout par l'API

#### A-CRUD — pipelines

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| A-CRUD-01 | L1 | `GET /api/pipeline-node-types` | chaque type du lot, avec champs, entrées, sorties, issues, aide |
| A-CRUD-02 | L1 | créer, relire, lister | la liste porte le dernier lancement |
| A-CRUD-03 | L1 | créer un document invalide | enregistré en **brouillon**, non lançable ; 400 détaillé au lancement |
| A-CRUD-04 | L1 | `POST /api/pipelines/validate` | erreurs et avertissements, rien d'enregistré |
| A-CRUD-05 | L1 | nom vide ; nom déjà pris | 400 |
| A-CRUD-06 | L1 | enregistrer avec une version lue périmée | 409 « modifié ailleurs » |
| A-CRUD-07 | L1 | dupliquer | copie complète, « (copie) », déclencheur automatique désactivé, aucun lancement |
| A-CRUD-08 | L1 | supprimer avec un lancement en cours ; après arrêt | 409 ; 200 |
| A-CRUD-09 | L2 | versions : lister, restaurer | la définition restaurée est celle de la version ; une nouvelle version est créée |
| A-CRUD-10 | L2 | exporter, puis importer sur une base vierge | même pipeline ; dépôts et vérificateurs retrouvés par clé naturelle |
| A-CRUD-11 | L2 | importer avec un dépôt ou un vérificateur inconnu du poste | importé en brouillon, la liste « à re-choisir » rendue |
| A-CRUD-12 | L2 | importer un fichier qui n'est pas un pipeline ; un format trop récent | 400 explicite |

#### A-RUN — un lancement, de bout en bout

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| A-RUN-01 | L1 | Manuel → Codage (MR brouillon) → Review → Vérification, en démo | lancement `terminé` ; la session, les MR, le rapport, les vérifications existent dans **leurs** tables, avec `pipeline_run_id` |
| A-RUN-02 | L1 | les objets créés apparaissent dans leurs écrans habituels | `GET /api/tasks`, `/api/mrs`, `/api/verifications` les rendent |
| A-RUN-03 | L1 | `GET /api/pipeline-runs/:id` pendant le lancement | passages avec état **lu**, définition figée |
| A-RUN-04 | L1 | `GET /api/pipeline-runs/:id/log` | le chemin suivi, dans l'ordre |
| A-RUN-05 | L1 | Codage suite | un suivi dans la **même** session ; la MR se met à jour, pas de seconde MR |
| A-RUN-06 | L1 | variables : le prompt du Codage reçoit le contexte du ticket ; la suite reçoit le rapport | lus dans la session créée |
| A-RUN-07 | L1 | lancer un pipeline en brouillon | 400, erreurs par nœud |
| A-RUN-08 | L1 | lancer deux fois avec les mêmes entrées | 409, l'id du premier |
| A-RUN-09 | L1 | ajuster avant de lancer (`definition` dans la requête), `enregistrer: 'non'` | le lancement suit l'ajustement ; le pipeline enregistré est **inchangé** ; `adjusted = 1` |
| A-RUN-10 | L1 | `enregistrer: 'pipeline'` ; `'nouveau'` | le pipeline est mis à jour (nouvelle version) ; un second pipeline naît |
| A-RUN-11 | L1 | nœud désactivé pour ce lancement | `sauté`, la suite continue |
| A-RUN-12 | L1 | Codage en erreur, issue `échec` sans flèche | lancement `à toi` |
| A-RUN-13 | L1 | Vérification : `base cassée` ; `branche cassée` (vérificateurs de démo scriptés) | l'issue attendue, `cassés` renseignés |
| A-RUN-14 | L1 | deux lancements sur le même dépôt | leurs jobs se suivent, jamais deux dans le même clone |
| A-RUN-15 | L1 | supprimer le pipeline pendant qu'un lancement est arrêté, puis relire le lancement | lisible, définition figée |

#### A-ATOI — ce qui attend quelqu'un

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| A-ATOI-01 | L1 | question d'agent, répondue par `POST /api/pipeline-runs/:id/nodes/:cle/answer` | le lancement repart |
| A-ATOI-02 | L1 | la même question, répondue par la route **habituelle** de la session | le lancement repart aussi |
| A-ATOI-03 | L1 | plan à valider (Codage « plan d'abord »), approuvé par la route habituelle | idem |
| A-ATOI-04 | L1 | Approbation : `continuer` ; `refuser` | chaque issue |
| A-ATOI-05 | L1 | vérificateur non approuvé, puis approuvé, puis `replay` | le nœud repart et finit |
| A-ATOI-06 | L1 | `skip` sur un nœud en échec | première issue suivie |
| A-ATOI-07 | L1 | `replay` sur un nœud en échec après correction de son prompt (`PUT …/definition`) | nouveau passage, avec le nouveau prompt |
| A-ATOI-08 | L1 | la session d'un nœud est supprimée à la main | « à toi : l'objet n'existe plus » |
| A-ATOI-09 | L1 | notification : un « à toi » d'approbation | une notification ; une question d'agent n'en produit **pas** une seconde |
| A-ATOI-10 | L1 | notification de fin de lancement | une, verte ou « avec échecs » |
| A-ATOI-11 | L2 | flèche en pause « demander confirmation » | « à toi » ; `arrows/:fid/confirm` la fait passer |

#### A-CTRL — arrêter, reprendre, relancer

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| A-CTRL-01 | L1 | arrêter un lancement pendant un job | seul **ce** job est arrêté ; 200 ou 409 acceptés ; `arrêté` |
| A-CTRL-02 | L1 | un autre job (hors pipeline) tourne pendant l'arrêt | il continue |
| A-CTRL-03 | L1 | reprendre | le nœud arrêté est « à toi », `replay` le relance |
| A-CTRL-04 | L1 | agir sur un lancement terminé (stop, resume, answer) | 409 |
| A-CTRL-05 | L1 | redémarrer le serveur au milieu d'un lancement | il reprend où il en était, sans passage en double |
| A-CTRL-06 | L2 | `PUT …/definition` : modifier un nœud déjà parti | 409 ; un nœud pas encore parti : 200, et la suite s'y conforme |
| A-CTRL-07 | L2 | ajouter, puis supprimer un nœud pas encore parti dans un lancement arrêté | pris en compte à la reprise |
| A-CTRL-08 | L2 | `rerun` d'un lancement terminé en échec | nouveau lancement, passages verts repris |
| A-CTRL-09 | L2 | « Relancer avec modifications » : `rerun` avec une définition | les entrées et ajustements de ce lancement-là servent de base |

#### A-BCL — boucles et embranchements

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| A-BCL-01 | L2 | Review → Condition → Codage suite ↺ ×3, notes de démo 6,8 puis 7,6 puis 8,4 | deux tours de boucle, puis `oui` ; compteur 2/3 |
| A-BCL-02 | L2 | la note ne monte jamais | épuisée → « à toi : 3 passes sans y arriver » |
| A-BCL-03 | L2 | `arrows/:fid/grant` | une passe de plus, puis épuisée de nouveau |
| A-BCL-04 | L2 | `epuisee` reliée à une Approbation | elle démarre |
| A-BCL-05 | L2 | deux branches parallèles sur deux dépôts, puis une jonction | les deux tournent en même temps ; le nœud de jonction démarre une fois |
| A-BCL-06 | L2 | deux branches parallèles sur le **même** dépôt | leurs jobs se suivent |
| A-BCL-07 | L2 | Condition sur `verif.verdict`, sur `review.bloquants` | l'aiguillage attendu |
| A-BCL-08 | L2 | Convergence : seuil atteint ; sous le seuil | les deux issues ; la boucle est visible dans Reviews |

#### A-DIAG, A-TST — Diagnostic et Tests

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| A-DIAG-01 | L2 | Vérification rouge → Diagnostic `corrigé` ↺ → Vérification verte | la session a commité et poussé ; lancement vert |
| A-DIAG-02 | L2 | Diagnostic `base` ; `environnement` ; `instable` ; `inconnu`, non reliés | « à toi », le diagnostic dans le nœud |
| A-DIAG-03 | L2 | Diagnostic qui ne corrige jamais, boucle `×2` | épuisée après deux tours |
| A-DIAG-04 | L2 | le dépôt de tests devient un projet lié en lecture seule de la session | lu sur la session |
| A-TST-01 | L2 | Tests `écrits` → Vérification (périmètre + périmètre_tests) verte → MR prête | la MR de tests passe de brouillon à prête |
| A-TST-02 | L2 | Tests `couvert` | chemins contrôlés ; aucune MR de tests |
| A-TST-03 | L2 | Tests `rien`, non relié | « à toi » |
| A-TST-04 | L2 | Tests → rouge → Tests (corrige) ↺ → vert | une seule MR brouillon sur les deux tours |
| A-TST-05 | L2 | pas de clone local du dépôt de tests | `échec`, cause dite ; les clones sont où on les a trouvés |
| A-TST-06 | L2 | chaque clone local revient sur sa branche d'origine après la passe, même en erreur | constaté dans les dossiers |
| A-CHA-01 | L2 | la chaîne câblée d'une session classique : diagnostic et étape Tests | **ses tests existants, inchangés, verts** |
| A-CHA-02 | L2 | une session de pipeline et une session classique en parallèle | chacune pilotée par son mécanisme, sans interférence |

#### A-EXT — nœuds qui écrivent ailleurs

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| A-EXT-01 | L2 | Merge request : prête ; commenter (texte à variables) ; merger — fausse forge GitLab et GitHub | l'appel reçu par la forge, le périmètre à jour |
| A-EXT-02 | L2 | Review avec « publier le rapport » | un commentaire sur la MR, une fois |
| A-EXT-03 | L2 | Jira : transition et commentaire (faux Jira) | appels reçus ; un appel par nœud |
| A-EXT-04 | L2 | Sortie : page de notes complétée, todo créé | lus par leurs API |
| A-EXT-05 | L4 | Git : merge `develop → release` sur trois dépôts, puis tag | `git_op` par dépôt ; périmètre à jour |
| A-EXT-06 | L4 | Git : conflit de merge | « à toi », résolu dans Git → Merge, le lancement repart |
| A-EXT-07 | L4 | Agent : *incident investigator* → rapport → Sortie | le rapport en variable |
| A-EXT-08 | L4 | Pour chaque sur trois tickets | trois sous-lancements, trois sessions |

#### A-DEC — déclencheurs automatiques

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| A-DEC-01 | L3 | une MR découverte (`mr.created`) sur un dépôt filtré | un lancement, périmètre = cette MR |
| A-DEC-02 | L3 | la même sur un dépôt hors filtre | rien |
| A-DEC-03 | L3 | horaire (horloge avancée) | un lancement par créneau, pas deux |
| A-DEC-04 | L3 | plafond par jour ; simultanés | refus ou mise en attente, visible dans le journal du déclencheur |
| A-DEC-05 | L3 | un lancement dont un nœud émet l'événement écouté | ne se relance pas lui-même |
| A-DEC-06 | L3 | écriture dehors dans un pipeline déclenché tout seul, non cochée | refus à l'activation du déclencheur |
| A-DEC-07 | L3 | `simulate` | réponse complète ; aucune session, MR ni vérification créée |
| A-DEC-08 | L3 | mode démo | aucun déclencheur ne part |

#### A-NRG — non-régression de l'existant

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| A-NRG-01 | tous | la suite existante | verte ; aucun test existant modifié pour accepter un autre comportement |
| A-NRG-02 | L1 | `POST /api/tasks/:id/mrs` avant et après la descente de sa logique | mêmes MR, mêmes colonnes, mêmes erreurs |
| A-NRG-03 | L1 | validation d'une session par la route, par une récurrence, par « Lancer ma journée », après la descente de `champsDeSession` | mêmes acceptations, mêmes refus |
| A-NRG-04 | tous | une session lancée par la fenêtre habituelle, de bout en bout | mêmes objets, mêmes états ; `pipeline_run_id` nul partout |
| A-NRG-05 | tous | une récurrence, une préparation de Git → Vérificateur | idem |
| A-NRG-06 | L1 | le crochet de fin de job, moteur rendu défaillant exprès | le job finit normalement, son statut est correct |
| A-NRG-07 | L1 | `POST /api/jobs/stop` sans argument pendant un lancement | tout s'arrête comme avant ; le lancement passe « à toi : arrêté » |
| A-NRG-08 | L1 | Cockpit : sans aucun lancement | réponse identique à celle d'avant |
| A-NRG-09 | L1 | démo : `scripts/demo-seed.js` lancé sans `MERGERIE_DATA_DIR` hérité | trois pipelines et leurs lancements seedés, dans chaque état |
| A-NRG-10 | tous | `npm run check` | vert : couches, manifeste du front, i18n, plugins |

### Tests de bout en bout à l'écran

#### E-LST — la liste

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| E-LST-01 | L1 | Dev IA → Pipelines | sous-onglet présent ; « à toi », « en cours », « finis », pipelines |
| E-LST-02 | L1 | recherche d'un pipeline | filtre qui masque |
| E-LST-03 | L1 | badge du menu et du sous-onglet | = nombre de « à toi », mis à jour quand on répond |
| E-LST-04 | L1 | répondre à une approbation depuis la liste | la carte disparaît, le lancement repart (lu par l'API) |
| E-LST-05 | L1 | ligne compacte d'un lancement | les nœuds parcourus, dans l'ordre |
| E-LST-06 | L1 | `Dupliquer` | l'éditeur s'ouvre sur la copie |
| E-LST-07 | L1 | `Supprimer` | confirmation qui dit le nombre de lancements ; refus si l'un tourne |
| E-LST-08 | L1 | Finis sous leur pipeline : plus de 10 | 10 affichés une fois déplié, la suite ouvre l'historique de ce pipeline, avec filtre |
| E-LST-09 | L1 | liste vide | état vide avec « Nouveau pipeline » et les modèles à dupliquer |
| E-LST-10 | L2 | `Importer` un fichier ; `Exporter` | pipeline créé ; fichier téléchargé |

#### E-EDT — l'éditeur

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| E-EDT-01 | L1 | glisser un nœud de la palette sur le canevas | une boîte (`data-cle`, `data-type`), dans une case |
| E-EDT-02 | L1 | tirer une flèche d'une issue vers un nœud | une flèche (`data-de`, `data-issue`, `data-vers`) ; relue par l'API après enregistrement |
| E-EDT-03 | L1 | cliquer un nœud | son panneau, généré du catalogue : les champs du type |
| E-EDT-04 | L1 | modifier un champ, enregistrer, recharger | la valeur est là (lue par l'API, puis à l'écran) |
| E-EDT-05 | L1 | chaque type de champ : `prompt` (plein écran, insertion de variable), `depots`, `branche`, `verificateurs` (filtre, ordre), `case`, `choix`, `nombre` | saisie et relecture |
| E-EDT-06 | L1 | le champ de recherche de chaque sélecteur de dépôts, branches, vérificateurs | présent ; filtre sans décocher |
| E-EDT-07 | L1 | entrée d'un nœud : « sortie de… » | ne propose que des nœuds en amont, du bon type |
| E-EDT-08 | L1 | renommer un nœud | la boîte et les variables affichées suivent |
| E-EDT-09 | L1 | supprimer un nœud au milieu d'une chaîne | les deux flèches sont raccordées |
| E-EDT-10 | L1 | supprimer un nœud cité par une variable | pastille d'erreur sur les nœuds concernés ; enregistrable en brouillon, `Lancer` désactivé |
| E-EDT-11 | L1 | dupliquer un nœud (`Ctrl+D`) ; copier-coller une sélection, y compris vers un autre pipeline | nœuds et flèches internes copiés |
| E-EDT-12 | L1 | changer de type | flèches dont l'issue existe gardées, les autres retirées après confirmation |
| E-EDT-13 | L1 | annuler / rétablir (`Ctrl+Z`) sur poser, relier, supprimer, déplacer | état exact retrouvé |
| E-EDT-14 | L1 | glisser un nœud vers une autre case | il s'y aimante ; `col` / `lig` enregistrés |
| E-EDT-15 | L1 | lâcher un nœud sur une case occupée ; sur un couloir | une ligne / colonne s'insère ; rien ne se recouvre |
| E-EDT-16 | L1 | `Ranger` | tout va de gauche à droite ; annulable |
| E-EDT-17 | L1 | zoom, déplacement, « tout voir » | le dessin tient ; le zoom est gardé pour le poste, pas dans le pipeline |
| E-EDT-18 | L1 | tout refaire **sans souris** : poser, relier (« Ensuite → »), régler, supprimer | mêmes effets en base |
| E-EDT-19 | L1 | quitter avec des changements non enregistrés | confirmation ; réduire la fenêtre garde les changements |
| E-EDT-20 | L1 | deux onglets sur le même pipeline | le second enregistrement annonce « modifié ailleurs » |
| E-EDT-21 | L1 | un pipeline livré par défaut | non modifiable : `Dupliquer` proposé |
| E-EDT-22 | L1 | nœud désactivé | dessiné en pointillé |
| E-EDT-23 | L2 | tirer une flèche qui ferme un cycle | la question du nombre ; la flèche devient pointillée, `data-max` posé |
| E-EDT-24 | L2 | refuser de donner un nombre | la flèche n'est pas créée |
| E-EDT-25 | L2 | double-clic sur une flèche | un nœud s'insère au milieu |
| E-EDT-26 | L2 | Condition : composer une règle | affichée en clair sur la boîte |
| E-EDT-27 | L2 | `Historique` : voir une version, la restaurer | le canevas la montre |
| E-EDT-28 | L1 | 25 nœuds | avertissement, pas de refus ; pas de débordement horizontal de la page |

#### E-FLE — les flèches et leur tracé

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| E-FLE-01 | L1 | les tracés exposés (`data-points`) du pipeline d'exemple | les garanties U-ROU-01 à 05, relues à l'écran |
| E-FLE-02 | L1 | après avoir déplacé un nœud | mêmes garanties |
| E-FLE-03 | L1 | cliquer une flèche | elle est sélectionnée, son panneau s'ouvre |
| E-FLE-04 | L1 | changer l'issue de départ ; l'arrivée (liste, puis en glissant la pointe) | la flèche est re-branchée, relue par l'API |
| E-FLE-05 | L1 | `Suppr` ; `Inverser` | retirée ; retournée |
| E-FLE-06 | L1 | survol d'une flèche ; d'une issue | la flèche s'allume sur toute sa longueur, les autres s'estompent |
| E-FLE-07 | L1 | sélection d'un nœud | ses flèches restent pleines |
| E-FLE-08 | L1 | une issue sans flèche | point de sortie creux |
| E-FLE-09 | L2 | panneau d'une boucle : changer le nombre | l'étiquette `↺ ×n` suit |
| E-FLE-10 | L2 | « une fois épuisée » : choisir un nœud | la flèche `épuisée` est dessinée |
| E-FLE-11 | L2 | pause : attendre ; demander confirmation | enregistré, marqué sur la flèche |
| E-FLE-12 | L2 | désactiver une flèche | grisée, toujours dessinée |
| E-FLE-13 | L2 | deux étiquettes de boucles voisines | leurs rectangles ne se recouvrent pas |
| E-FLE-14 | L2 | plusieurs flèches depuis la même issue | un tronc commun et un point de dérivation |

#### E-AID — l'aide

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| E-AID-01 | L1 | chaque élément de la palette | un bouton `?`, focusable, libellé « À quoi sert … ? » |
| E-AID-02 | L1 | ouvrir une fiche | les rubriques dans l'ordre ; entrées, sorties, issues = celles du catalogue |
| E-AID-03 | L1 | `Échap` ; la croix ; un clic ailleurs ; ouvrir une autre fiche | fermée ; fermée ; fermée ; remplacée |
| E-AID-04 | L1 | focus | pris par la fiche à l'ouverture, rendu au bouton à la fermeture |
| E-AID-05 | L1 | ouvrir une fiche ne change ni la sélection ni le canevas | inchangés |
| E-AID-06 | L1 | `+ Ajouter au canevas` | le nœud est posé à droite de la sélection |
| E-AID-07 | L1 | `Insérer le montage type` | nœuds **et** flèches posés (relus par l'API) |
| E-AID-08 | L1 | montage type sans le nœud requis en amont | la fiche le dit, rien n'est inséré |
| E-AID-09 | L1 | le `?` du panneau d'un nœud posé | la même fiche |
| E-AID-10 | L1 | recherche « tests cassés » dans la palette | Diagnostic remonte (dès qu'il existe : L2) |
| E-AID-11 | L1 | fiche d'un nœud qui écrit ailleurs | la rubrique « Ce qu'il écrit ailleurs » est là |
| E-AID-12 | L2 | survol long d'une issue | l'explication de cette issue |

#### E-LAN — « Lancer… »

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| E-LAN-01 | L1 | `Lancer…` | le formulaire du déclencheur et le canevas |
| E-LAN-02 | L1 | champ obligatoire du formulaire vide | `Lancer` refusé, le champ désigné |
| E-LAN-03 | L1 | recherche de dépôts et de branches dans le formulaire | présente |
| E-LAN-04 | L1 | modifier un nœud dans la fenêtre | marqué « modifié », listé dans les ajustements |
| E-LAN-05 | L1 | `Rétablir` un ajustement | le nœud revient, la ligne disparaît |
| E-LAN-06 | L1 | `Lancer` après ajustements | le lancement suit l'ajustement ; rouvrir l'éditeur : pipeline **inchangé** |
| E-LAN-07 | L1 | `Lancer et enregistrer dans le pipeline` ; `…comme nouveau pipeline` | l'effet de chacun, lu par l'API |
| E-LAN-08 | L1 | « Ce lancement va… » | dit les sessions, MR, vérificateurs et les écritures sur la forge |
| E-LAN-09 | L1 | `Maj+clic` sur « Lancer… » d'un pipeline sans champ obligatoire | part sans fenêtre |
| E-LAN-10 | L1 | ajouter et supprimer un nœud dans la fenêtre | pris en compte pour ce lancement seulement |
| E-LAN-11 | L2 | changer le `×n` d'une boucle pour ce lancement | étiquette marquée ; compteur du lancement sur le nouveau nombre |
| E-LAN-12 | L2 | `Relancer avec modifications` depuis un lancement passé | la fenêtre préremplie de **ce** lancement |

#### E-RUN — l'écran d'un lancement

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| E-RUN-01 | L1 | suivre un lancement | les boîtes passent par `data-etat` en cours → fait, sans recharger |
| E-RUN-02 | L1 | la flèche empruntée | marquée ; les autres non |
| E-RUN-03 | L1 | bandeau « à toi » : `Continuer` | le bandeau disparaît, le nœud suivant démarre |
| E-RUN-04 | L1 | cliquer un nœud | état, durée, sorties, journal du job |
| E-RUN-05 | L1 | `Ouvrir` sur un nœud | l'objet dans son écran habituel |
| E-RUN-06 | L1 | journal du pipeline | une ligne par étape, dans l'ordre |
| E-RUN-07 | L1 | `Arrêter`, puis `Reprendre` | états attendus, lus par l'API |
| E-RUN-08 | L1 | `Rejouer ce nœud` | un nouveau passage ; l'ancien reste consultable |
| E-RUN-09 | L1 | le canevas d'un lancement n'est pas éditable | aucun geste ne modifie le dessin |
| E-RUN-10 | L1 | nœud sauté ; nœud à venir | dessinés distinctement |
| E-RUN-11 | L2 | boucle en cours | compteur `↺ 2/3` sur la flèche |
| E-RUN-12 | L2 | « à toi : n passes sans y arriver » : `Accorder une passe de plus` | le lancement repart |
| E-RUN-13 | L2 | `Modifier la suite` | les nœuds partis sont verrouillés, les autres éditables ; `Reprendre` |
| E-RUN-14 | L2 | passages d'un nœud rejoué par une boucle | les tours 1, 2, 3 consultables |

#### E-INT — avec le reste de l'application

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| E-INT-01 | L1 | Cockpit pendant un lancement | une ligne pour le lancement ; les lignes de session inchangées |
| E-INT-02 | L1 | Cockpit : un « à toi » de pipeline | dans la colonne « à toi », avec sa réponse |
| E-INT-03 | L1 | carte d'une session née d'un pipeline | badge `pipeline · <nom>` qui ramène au lancement |
| E-INT-04 | L1 | carte d'une session classique | aucun badge |
| E-INT-05 | L1 | répondre à une question d'agent dans Dev IA | l'écran du lancement repart sans action de plus |
| E-INT-06 | L1 | palette de commandes (`Ctrl+K`) | « Pipelines » et le nom d'un pipeline y mènent |
| E-INT-07 | L1 | réduire la fenêtre « Lancer… » dans le dock, y revenir | champs et ajustements retrouvés |
| E-INT-08 | L1 | rouvrir l'application | elle revient sur Pipelines si on l'y avait laissée |

#### E-THM — thèmes, langues, accessibilité

| ID | Lot | Cas | Attendu |
|---|---|---|---|
| E-THM-01 | L1 | chaque écran en thème sombre et en thème clair | aucune couleur en dur : les états, les flèches et le fond suivent le thème |
| E-THM-02 | L1 | chaque écran en français et en anglais | aucune clé brute, aucun texte de l'autre langue |
| E-THM-03 | L1 | l'état d'un nœud et le style d'une flèche | portés aussi par un libellé, un pointillé ou une épaisseur — jamais par la seule couleur |
| E-THM-04 | L1 | contraste des puces d'état et des étiquettes dans les deux thèmes | ≥ 4,5:1 |
| E-THM-05 | L1 | parcours au clavier : liste → éditeur → panneau → enregistrer | possible sans souris, focus toujours visible |
| E-THM-06 | L1 | fenêtre étroite (1 280 px) | la palette et le panneau restent utilisables, le canevas défile |

### Ce que chaque partie de la spec a comme tests

| Partie | Tests |
|---|---|
| Types de valeurs, variables | U-VAR, U-MOD-12/15/16, A-RUN-06 |
| Chaque nœud : entrées, sorties, issues, « à toi » | U-NOE, A-RUN, A-ATOI, A-BCL, A-DIAG, A-TST, A-EXT |
| Flèches, boucles, jonctions | U-MOD-29→36, U-MOT-32→47, A-BCL, E-FLE, E-EDT-23/24 |
| Format et validation | U-MOD, A-CRUD-03/04 |
| Moteur : état déduit, pannes, arrêt, reprise | U-MOT, A-CTRL |
| Éditeur, panneaux | E-EDT, E-FLE |
| Routage des flèches | U-ROU, E-FLE-01/02/13/14 |
| Aide de la palette | U-CAT, E-AID |
| Dupliquer, modifier, ajuster avant de lancer | A-CRUD-07/09, A-RUN-09→11, A-CTRL-06→09, E-LAN, E-RUN-13 |
| Écrans, Cockpit, badges | E-LST, E-RUN, E-INT |
| Déclencheurs, garde-fous, Simuler | U-DEC, A-DEC |
| Adaptation de la chaîne (diagnostic, tests) | U-CHA, A-CHA |
| Données, rétention, démo | U-DB, A-NRG-09 |
| Notifications | A-ATOI-09/10 |
| Non-régression de l'existant | A-NRG, A-CHA-01 |
| Thèmes, langues, accessibilité | E-THM, U-CAT-01/02 |

**Ce qui n'est pas testé automatiquement**, et le reste à la main avant chaque lot : la lisibilité d'un
dessin chargé (on mesure les croisements, pas le confort), la qualité des textes d'aide, et un pipeline
joué avec un **vrai** agent sur un vrai dépôt — les tests passent tous par le mode démo.

## Notifications, démo, rétention

- **Notifications bureau** (canal existant, `core/notify`) : « À toi » d'un lancement (avec sa raison),
  fin d'un lancement (vert / avec échecs). Rien pour chaque nœud. Les notifications propres aux objets
  (question d'agent, verdict rouge) continuent de partir comme aujourd'hui — pour une question d'agent
  on ne double pas : le « à toi » du pipeline ne notifie pas quand l'objet l'a déjà fait.
- **Mode démo** : trois pipelines seedés (« Ticket → MR prête », « Nouvelle MR → review + vérif »,
  « Release nocturne »), et des lancements dans chaque état : en cours, à toi (approbation), boucle à
  `2/3`, terminé vert, terminé avec échec, arrêté.
- **Rétention** : un lancement terminé suit la rétention des journaux de jobs déjà réglée (lecture du
  réglage existant, pas de nouveau champ) : au-delà, son journal de pipeline est purgé, ses passages et
  sa définition figée restent tant que le pipeline existe ; pipeline supprimé → ses lancements terminés
  sont purgés avec lui, après confirmation qui en dit le nombre. Supprimer un pipeline ou un lancement ne
  supprime **jamais** les sessions, rapports et vérifications qu'il a créés.

## Découpage

1. **Lot 1 — le moteur, en ligne droite.** Déclencheur Manuel ; nœuds Codage (nouvelle + suite, MR comprise), Review,
   Vérification, Approbation ; flèches `fait` / `échec` sans boucle ; **le canevas** (poser, relier,
   régler, ranger, ajouter / supprimer / dupliquer un nœud ; grille et **routage des flèches** ;
   **fiche d'aide** de chaque élément de la palette, exigée dès le premier nœud) ; dupliquer un pipeline ; ajuster avant de
   lancer ; écran de lancement sur le même dessin ; liste « à toi / en cours / finis » et ligne dans le Cockpit. Prouve la monnaie commune, l'état
   déduit et l'éditeur. Commence par descendre les deux logiques de route (voir « Portes »).
2. **Lot 2 — embranchements et boucles.** Condition, issues multiples, flèches de boucle `↺ ×n` avec
   leur issue `épuisée`, jonctions de branches parallèles, `Relancer avec modifications`, `Modifier la suite` d'un lancement
   arrêté, historique des versions, export / import, Convergence,
   **Diagnostic et Tests** (après adaptation de `chaine-diagnostic.js` et `chaine-scenario.js`),
   Merge request, Jira, Sortie. Le pipeline « ticket → MR prête » devient exprimable.
3. **Lot 3 — déclencheurs automatiques.** Horaire, Événement, Ticket, plafonds, anti-emballement, Simuler.
4. **Lot 4 — Git, Agent, Pour chaque.**
5. **Lot 5 — mise à l'épreuve.** Pas de code neuf : on utilise les pipelines au quotidien, à côté du
   déroulé câblé, et on corrige. Ce qu'on fait de l'existant se décide après, hors de cette spec.

Les lots 1 à 4 sont tous à faire : la fonctionnalité est livrée entière avant la mise à l'épreuve.
Chaque lot : **tous les cas du catalogue « Tests » marqués de ce lot**, README, PLAN, guide, CHANGELOG, démo — et la non-régression de l'existant rejouée (A-NRG).

## Décisions

| Sujet | Décision |
|---|---|
| Rapport avec l'existant | **Une fonctionnalité de plus** : les autres restent et continuent de marcher ; le code existant se modifie librement, sous non-régression. Pas de lot de remplacement |
| Nom | **Pipelines** (onglet Dev IA → Pipelines). Le rail du Cockpit garde son nom ; dans les textes, « pipeline CI » pour Jenkins |
| Éditeur | **Canevas à flèches** ; les boucles sont des flèches bornées |
| Aide | **Un `?` par élément de la palette**, fiche générée depuis la déclaration du nœud ; pas de nœud sans mode d'emploi (`npm run check`) |
| Placement et tracé | **Nœuds sur une grille, flèches routées automatiquement** dans des couloirs, une voie par tronçon ; rien n'est tracé ni réglé à la main |
| Review sans merge request | **Non** : la Review ne traite que des merge requests |
| Partage d'équipe | **Non** : les pipelines sont de poste ; export / import pour les passer à un collègue |
| Nœuds déclarés par un plugin | **Reporté**, hors de cette spec : catalogue de nœuds fermé, tenu par le cœur |
| Codage hors dépôt (`local_task`) | **Reporté**, hors de cette spec : le nœud Codage ne travaille que sur des dépôts suivis |
| Diagnostic, Tests | **Deux nœuds**, sur le code de la chaîne de validation adapté pour ne plus dépendre de la session câblée ; la chaîne continue de marcher à l'identique |
| Condition sur une flèche | **Non** : le nœud Condition et les issues |
| Jonction | attend **toutes** les branches actives ; pas de mode « première arrivée » |

## Écarts entre cette spec et l'implémentation

Ce que le code fait autrement que ce qui est écrit plus haut — c'est le code qui fait foi.

| Sujet | Dans la spec | Dans le code |
|---|---|---|
| Règle d'une Condition | `params: { tous: […] }` | le champ `regle` : `params: { regle: { tous: […] } }` (ou `{ un: […] }`) |
| Budget Jira | un nœud = un appel | lire = 2 (le ticket, ses commentaires), statut = 2 (les transitions, le passage), commenter = 1 |
| Horaire manqué | « perdu, comme les récurrences » | un créneau passé depuis plus de 10 minutes est perdu, et c'est écrit dans le journal du déclencheur |
| « Écrit ailleurs » | MR, Jira, tag | Merge request prête / commenter / merger, Review avec « publier », Jira statut / commentaire, Git tag, merge **et commande**, et tout ce qui **pousse sur une branche** : Codage (sauf push décoché sans MR), Convergence, Tests, Diagnostic — sous un déclencheur Événement, la branche peut être celle d'un collègue ; ouvrir une MR par le nœud Merge request et créer une branche ne se cochent pas. Un Agent en mode code commite sans pousser : il ne se coche pas |
| Variables du départ dans un prompt | ce que l'utilisateur a saisi est le sien | seul le formulaire d'un lancement **manuel** l'est : ce qu'un déclencheur automatique pose au départ (titre d'une MR…) est balisé « donnée », comme le résumé d'un ticket |
| Pipelines livrés | « ne se modifient pas : on les duplique » | ce sont des **modèles** (`GET /api/pipeline-models`), pas des lignes : `POST /api/pipelines { modele }` en crée une copie, à compléter |
| Relance : « passages verts » | statut `fait` | terminé sur la **première issue** de son type : une branche cassée, un « non », un refus se rejouent |
| Tests et Diagnostic sans Codage en amont | refusés à la validation | acceptés : le nœud ouvre une **session porteuse** sur le périmètre reçu (la merge request d'un autre, des dépôts avec leur branche), sans passe de codage. Dépôt de tests séparé renseigné → les branches reçues sont en lecture seule (Tests ne lance que les passes des dépôts de tests ; Diagnostic constate, issue `branche`). Aucun dépôt de tests renseigné → Tests et Diagnostic y commitent et poussent. Tests compte comme source de merge request pour un nœud Merge request « prête » |
| Variables dans un prompt | tout texte venu d'ailleurs est balisé | sauf un identifiant court sans espace (clé de ticket, nom de branche), écrit tel quel |
| Routage, liaison directe | 1 tronçon à la même hauteur | toujours 3 : les entrées sont dans l'en-tête, les sorties dans les issues |
| Dictionnaire | `i18n/pipelines.js` (`pl.`) | trois fichiers : `pipelines.js` (`pl.`, le catalogue et le serveur), `pipelines-editeur.js` (`pled.`), `pipelines-ecran.js` (`plui.`) |
| Cockpit | « une ligne dans le Cockpit » | l'écran lit `GET /api/pipeline-runs` ; la route `/api/cockpit` n'est pas touchée |
| Journal du déclencheur | — | `pipeline_run_log` avec `run_id` nul et `pipeline_uid` ; `GET /api/pipelines/:uid/trigger-log` |
| Routes en plus | — | `GET /api/pipeline-models`, `GET /api/pipeline-origins` (badge des cartes), `POST /api/pipelines/:uid/tickets` (tickets cochés), `POST /api/pipeline-runs/:id/advance` |

## Questions ouvertes

Aucune. Les quatre dernières ont été tranchées le 28 nov. 2026 (voir « Décisions ») : pas de partage
d'équipe, pas de review sans merge request, nœuds de plugin et codage hors dépôt reportés (les nœuds de
plugin livrés depuis, §12).
