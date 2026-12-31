# Politique de sécurité de l'organisation (mode administré)

Ce document s'adresse à la DSI qui déploie Mergerie sur un parc de postes. Sans ce fichier, Mergerie
fonctionne comme d'habitude : rien de ce qui suit ne s'applique.

## Principe

La DSI dépose un fichier **`mergerie-policy.json`**, signé, dans un dossier système que l'utilisateur
standard ne peut pas modifier. Sa **présence** fait passer le poste en *mode administré* :

| Système | Dossier |
|---|---|
| macOS | `/Library/Application Support/Mergerie/` |
| Linux | `/etc/mergerie/` |
| Windows | `%ProgramData%\Mergerie\` — **la DSI doit s'assurer des droits du dossier** (voir *Windows*) |

Le dossier contient trois fichiers :

- `mergerie-policy.json` — la politique ;
- `mergerie-policy.json.sig` — sa signature Ed25519, en base64, sur les octets exacts du fichier ;
- `mergerie-policy.pub` — la clé publique de l'organisation (PEM).

Mergerie relit le fichier au démarrage puis toutes les 5 minutes. Un changement s'applique à l'action
suivante : ce qui tourne déjà se termine sous la version avec laquelle il a été lancé.

## Contrôles au chargement

**Quand** : au démarrage, toutes les 5 minutes, et **avant chaque lancement** (agent, vérificateur, job de la file,
pas de pipeline, activation de plugin) — `politique.aJour()` compare l'état des fichiers (politique, signature, clé,
dossier) à celui de la dernière lecture et relit tout s'ils ont bougé ou si la politique a expiré entre-temps. Un job
mis en file sous une ancienne politique est donc jugé par celle du moment où il part.

1. **Propriétaire et ACL**, sur le fichier, sa signature, la clé et le dossier, **à chaque relecture** :
   - macOS, Linux : propriétaire root, ni le groupe ni les autres ne peuvent écrire, et **aucune ACL étendue** ne
     donne l'écriture à un compte autre que root (macOS : `wheel`, `admin` admis), lue par `ls -le` sous macOS,
     `getfacl` sous Linux — entrées **par défaut** (`default:`, héritées par un fichier créé demain dans le dossier)
     comprises ;
   - Windows : **ACL NTFS** lues par SID (`Get-Acl`) — propriétaire SYSTEM, Administrateurs ou TrustedInstaller,
     et aucun autre compte ne peut écrire (voir *Windows*).
   Un outil qui échoue vaut refus.
2. **Signature** Ed25519 valide avec la clé publique du dossier.
3. **Schéma** strict : un champ inconnu est refusé (une faute de frappe ne doit pas passer pour une
   règle posée).
4. **Expiration** : `expire_le` dans le futur.

Un contrôle qui échoue fait passer le poste en **mode restreint** (voir plus bas). La variable
d'environnement `MERGERIE_SECURITY_POLICY=managed` exige en plus la présence du fichier : sans lui, le
poste démarre en mode restreint. Elle ne peut pas désactiver une politique présente.

## Schéma (v1)

```json
{
  "version": "2027.1",
  "organisation": "ACME",
  "emise_le": "2027-01-05T00:00:00Z",
  "expire_le": "2027-07-01T00:00:00Z",
  "agents": {
    "mode": "secure",
    "backends_autorises": ["copilot"],
    "versions_min": { "copilot": "1.0.0" },
    "binaires": [{ "backend": "copilot", "sha256": "…64 caractères hexadécimaux…" }],
    "args_interdits": ["--yolo", "--allow-all-tools"],
    "args_autorises": ["--model"],
    "commandes_autorisees": ["Bash(npm test:*)", "Bash(mvn -q verify:*)"],
    "copilot": { "identite": "jeton", "organisation": "acme", "hote": "https://github.com", "exiger_prouve": true }
  },
  "plugins": { "actifs": false },
  "verificateurs": {
    "automatiques": false,
    "commandes_autorisees": { "groupe/projet": ["…sha256…"], "groupe/*": ["…sha256…"] },
    "home_jetable": true,
    "home_fichiers": [".npmrc", ".m2/settings.xml"],
    "home_caches": [".m2/repository", ".npm"],
    "isolation": true,
    "lecture_interdite": ["~/clients", "/srv/secrets"],
    "reseau_autorise": ["registry.npmjs.org", "*.interne.acme.fr"],
    "docker": ["integration"],
    "limites": { "memoire_mo": 4096, "processus": 512, "fichier_mo": 2048, "sortie_mo": 200 },
    "variables": { "sensibles_autorisees": { "integration": ["NPM_TOKEN"] }, "fichiers_sensibles": [".npmrc"] },
    "ports_locaux": [5432, 6379]
  },
  "pipelines": { "actifs": false },
  "partage": {
    "actif": true,
    "categories": ["reviews", "verificateurs", "agents", "regles"],
    "depot_impose": "https://gitlab.acme.fr/equipe/donnees.git",
    "secrets": "bloquer",
    "motifs": { "client": "CLI-\\d{6}", "iban": "FR\\d{2}( ?\\d{4}){5}" },
    "tracer_poste": true,
    "branche_protegee": true,
    "signature": { "depuis": "4f2c9a1", "signataires": ["alice@acme.fr ssh-ed25519 AAAA…", "bob@acme.fr ssh-ed25519 AAAA…"] }
  },
  "reseau": { "exposition": false, "port": 4319, "rotation_jeton_minutes": 60,
              "debit": { "ecritures_minute": 120, "lancements_minute": 30, "flux_sse": 32 }, "connexions": "signaler" },
  "audit": { "obligatoire": true, "retard_max_minutes": 60, "destination": "https://siem.acme.fr/ingest/mergerie", "entete": "Authorization: Bearer …", "retention_jours": 365 },
  "retention": { "historique_jours": 90, "mr_jours": 180, "categories": { "sessions": 90, "reviews": 365 } },
  "secrets": { "coffre_obligatoire": true, "expiration_obligatoire": true },
  "mises_a_jour": { "autorisees": false },
  "installation": { "version_min": "4.3.0", "empreintes": ["<sortie de `mergerie empreinte`>"] },
  "forges": { "hotes_autorises": ["gitlab.acme.fr", "jira.acme.fr"] }
}
```

`version` et `expire_le` sont obligatoires ; tout le reste est facultatif.

**Profil pilote : `docs/admin/mergerie-policy.pilote.json`.** La politique stricte recommandée pour un pilote :
Copilot seul, prouvé, identité du CLI ; vérificateurs isolés, sans Docker, jamais partis seuls ; ni plugin, ni
pipeline, ni partage, ni mise à jour en ligne ; poste non exposé, hôtes sortants hors liste refusés ; coffre et audit
obligatoires. Remplacez l'organisation, les hôtes et la destination de l'audit, puis signez-le.

**Point de départ : `docs/admin/mergerie-policy.exemple.json`.** Il porte **chaque** clé du schéma, avec des valeurs
plausibles, et un test vérifie qu'il reste valide et complet. Copiez-le, **retirez ce que vous ne voulez pas
imposer** (une clé absente ne contraint rien), remplacez les valeurs d'exemple — empreintes `0000…`/`1111…`
(`scripts/empreinte-verificateur.js` pour les vérificateurs, `shasum -a 256` du binaire de l'agent), clés SSH des
signataires, commit `depuis`, hôtes, dépôt imposé —, puis signez-le (*Outil de signature*). Le JSON n'admet pas de
commentaires : chaque clé est expliquée dans ce guide.

### Ce que la politique applique

Chaque clé du schéma est appliquée ; aucune n'est « lue seulement ». La correspondance clé → code → test, et les
contournements fermés (API, import, profils, pipelines, jobs en file), sont dans **`docs/admin/CONFORMITE.md`**,
généré et contrôlé par `npm run check:docs` : une clé ajoutée sans application ni test fait échouer la vérification.
Un poste où la DSI a déposé la clé publique (`mergerie-policy.pub`) dans le dossier système reste administré si la
politique en disparaît : mode restreint, raison `absente`, jamais un retour silencieux au standard.

| Paramètre | Effet |
|---|---|
| `agents.mode: "secure"` | le mode de l'agent est sécurisé, quel que soit le réglage du poste |
| `verificateurs.automatiques: false` | la review automatique à l'arrivée d'une MR et la re-review d'un rapport périmé sont coupées, **ainsi que les vérifications parties seules** (voir *Vérificateurs*) |
| `verificateurs.*` (autres clés) | liste blanche de commandes, HOME jetable, isolation système, réseau, limites (voir *Vérificateurs*) |
| `pipelines.actifs: false` | les pipelines sont coupés : aucun déclencheur, et par l'API aucune création, aucun import, aucun lancement ni rejeu ; les lancements ouverts sont gelés et reprennent au retrait. Arrêter reste permis |
| `mises_a_jour.autorisees: false` | aucun code chargé en ligne : installation d'un plugin depuis git et mise à jour d'un plugin refusées (Mergerie ne se met jamais à jour seul) ; installer depuis un dossier du poste reste permis |
| `installation.version_min`, `installation.empreintes` | une version de Mergerie plus ancienne, ou un code dont l'empreinte n'est pas listée : un **écart** (`installation-version`, `installation-empreinte`), jamais un blocage. Voir *Installation de Mergerie* |
| `retention.historique_jours`, `retention.mr_jours` | la rétention de l'historique et des MR fermées est imposée |
| `agents.backends_autorises` | un backend hors liste est refusé à l'enregistrement **et au lancement**, sans bascule vers un autre |
| `agents.args_interdits` | une option interdite est refusée à l'enregistrement et au lancement ; absente, sous `agents.mode: "secure"`, le défaut est `--allow-all-tools`, `--allow-all-paths`, `--allow-all-urls`, `--yolo`, `--config-dir`, `--additional-mcp-config` |
| `agents.args_autorises` | liste blanche : seules ces options sont admises dans les arguments de l'agent |
| `agents.commandes_autorisees` | liste blanche : seules ces commandes (`Bash(…)`, `shell(…)`) sont admises dans `agent_write_allow` et les profils d'agent |
| `agents.versions_min`, `agents.binaires` | contrôle du binaire au lancement (voir *Agents*) |
| `agents.copilot` | identité du compte Copilot, preuve exigée pour écrire (voir *Agents*) |
| `forges.hotes_autorises` | une nouvelle URL de forge, Jira ou Confluence hors liste est refusée |
| `partage.actif: false` | la synchronisation du dépôt de données partagé ne tourne pas |
| `partage.depot_impose` | la synchronisation ne tourne que si l'`origin` du clone est ce dépôt ; on ne peut se rattacher qu'à lui |
| `partage.*` (autres clés), `retention.categories` | catégories, secrets, signature, branche protégée, rétention (voir *Dépôt partagé*) |
| `plugins.actifs` | **seul `true` autorise les plugins** : absent ou `false`, ils sont coupés (voir *Plugins*) |

### Plugins

Dès qu'une politique est présente — ou exigée par `MERGERIE_SECURITY_POLICY=managed` —, **quel que soit son
état**, les plugins sont coupés, sauf si elle dit `"plugins": { "actifs": true }`. En mode restreint, ils le sont
toujours : un document dont la signature est cassée ne peut pas les autoriser.

- Aucun plugin n'est découvert ni activé, aucun worker n'est créé. Une politique déposée pendant que Mergerie
  tourne les arrête (`deactivate()`), sans redémarrage.
- Réglages → Plugins affiche *Désactivé par votre organisation*. Toute écriture (installer, activer, mettre à
  jour, désinstaller, réglages, secrets) et toute route ou fichier d'un plugin répondent 403 ; chaque refus est
  journalisé (`politique.refus`).
- Les nœuds de pipeline des plugins quittent le catalogue. Un pipeline qui en utilise un est **suspendu** : ni
  lancé, ni armé, ni réévalué par le moteur, ni déclenché ; on ne peut l'enregistrer qu'en retirant ce nœud.
  Le dupliquer, le supprimer, arrêter un lancement restent permis.
- **Rien n'est effacé** : état d'activation, réglages, secrets et tables des plugins restent. Une politique qui
  les autorise de nouveau, ou son retrait, les rend tels qu'ils étaient, et les lancements suspendus reprennent.

Les autres paramètres sont lus et validés dès maintenant ; leur application arrive avec les chantiers
suivants du plan de sécurité (réseau, secrets).

### Agents

Chaque contrôle ne joue que si sa clé est posée : sous une politique qui ne dit rien des agents, un agent se lance
comme sans politique. Un refus au lancement répond 403 (`POLITIQUE_AGENT`), est journalisé (`politique.refus`,
`quoi: 'agent'`, `motif`), et son message dit quoi corriger et où. Ce que Mergerie transmet à Copilot (binaire,
variables, arguments par saveur, sessions) est décrit dans `docs/admin/COPILOT.md`, généré depuis le code.

**Mode sécurisé imposé (`agents.mode: "secure"`).**
- `yolo` est impossible, y compris par un appel interne.
- Ce qui élargit les droits de l'agent est **refusé** à l'enregistrement et au lancement, au lieu d'être retiré
  en silence comme hors politique :
  - `--yolo`, `--dangerously-skip-permissions` ;
  - `--permission-mode bypassPermissions|auto`, `--sandbox danger-full-access`, `--approval-mode yolo`,
    `--ask-for-approval never` et leurs alias courts codex ;
  - `--settings`, `--mcp-config`, `--full-auto`, un `-c` qui porte ces valeurs ;
  - une variable `COPILOT_ALLOW_ALL` ;
  - un joker de commande (`Bash(*)`, `Bash(sh:*)`, un interpréteur seul ou suivi d'une option, `cmd`,
    `powershell`).
- Ce qui *restreint* l'agent (`--sandbox read-only`, `--permission-mode plan`) reste accepté.
- `agent_write_mode: "large"` se lit `allowlist`, sans être réécrit en base ; `sandbox` reste au choix.
- Le contrôle d'intégrité après chaque run est toujours actif.
- Limite : ces listes sont des listes d'interdits. `args_autorises` et `commandes_autorisees` en font des listes
  blanches.

**Le binaire (`agents.versions_min`, `agents.binaires`).** Au démarrage, à chaque changement de binaire et avant
chaque lancement, Mergerie relit le binaire en tâche de fond : `--version` avec un délai de 20 s et une nouvelle
tentative, son chemin réel et son empreinte SHA-256. Un échec refuse le lancement ; il ne bascule jamais en
rapport simulé.
- `versions_min` : la version doit être au moins celle-ci. Pour Copilot, le chemin réel doit aussi appartenir au
  paquet `@github/copilot`, l'installation npm normale comprise.
- **Sous toute politique appliquée, clé ou non : aucun Copilot dégradé.** `--deny-tool` est exigé (un Copilot de
  niveau `allege` est refusé, lecture comprise) et `--allow-tool` aussi pour une écriture : Mergerie n'ajoute plus
  jamais `--allow-all-tools`. Une option large (`--allow-all-tools`, `--allow-all`, `--allow-all-paths`,
  `--allow-all-urls`, `--yolo`) venue de `COPILOT_ARGS`, des arguments de l'agent ou d'un profil est **refusée**, pas
  retirée en silence ; le mode yolo n'y change rien. L'argv **final** est contrôlé juste avant le lancement : les
  restrictions attendues présentes, aucune avalée par une option à valeur qui la précède, aucun `--allow-tool
  shell(*)` ni aucun interpréteur ou enveloppe qui relaie une commande (`shell(bash*)`, `shell(python3 -c*)`,
  `shell(env …)`), pas de `--`. Le journal du lancement et l'audit (`agent.lancement.restrictions`) disent les
  restrictions effectives. Hors politique, rien ne change.
- **Les options qui élargissent sans tout lever** sont refusées de même : `--add-dir`, `--allow-url`,
  `--enable-all-github-mcp-tools`, `--add-github-mcp-tool`, `--additional-mcp-config`, `--config-dir`, `--agent`,
  `--disable-mcp-server` (motif `copilot-argv-large`), et **toute option que l'aide du CLI installé ne connaît pas**
  (motif `copilot-option-inconnue`) — une option apparue dans une version récente n'est admise qu'une fois connue.
  Les sources contrôlées : `COPILOT_ARGS`, `AGENT_ARGS`, `agent_args` (réglage), les arguments d'un profil, ceux
  d'une session reprise — toutes se retrouvent dans l'argv final, qui seul est jugé.
- **Les commandes des vérificateurs ne sont plus données à Copilot** (`--allow-tool shell(npm test:*)`) sous
  politique : elles tournent dans la chaîne de validation, isolées (`verificateurs.isolation`), jamais par l'agent
  hors du bac à sable. Pour la même raison, sans `agents.commandes_autorisees`, une entrée d'`agent_write_allow` n'est
  donnée à Copilot que si son programme est l'un des outils qui ne savent rien exécuter (`ls`, `cat`, `head`, `tail`,
  `wc`, `grep`, `jq`, `stat`, `cut`, `tr`…), écrit en tête, sans enveloppe (`env`, `timeout`…), sans `VAR=` ni
  métacaractère ; tout le reste (`npm`, `make`, un interpréteur, `rg --pre`, `sed`, `sort`, `tar`, `find`…) attend que la
  DSI le liste, et est retiré au lancement (refus journalisé, motif `commande-hors-liste`).

**Le garde git (sous toute politique appliquée).** Copilot a le droit d'appeler `git` ; or git exécute du code à la
demande — crochets (`.git/hooks`), filtres et pilotes de diff de la configuration locale, `rebase -x`,
`--upload-pack` — ou lit hors du dépôt (`diff --no-index`, `--output`, `-C /ailleurs`). Sous politique, le `git` que
trouve Copilot est un garde (`src/agent/git-garde.js`, placé en tête de son `PATH`) qui :
- n'admet que des sous-commandes de travail courant (`status`, `log`, `show`, `diff`, `blame`, `add`, `commit`,
  `stash`, `checkout`, `rebase`, `merge`) et de lecture (`rev-parse`, `ls-files`, `branch`, `remote`, `config`… en
  lecture seule) — `push`, `fetch`, `clone`, `submodule`, `filter-branch` sont refusés ;
- refuse les options qui exécutent ou sortent du dépôt (`--exec`, `-x`, `--upload-pack`, `--ext-diff`, `--textconv`,
  `--output`, `--no-index`, `--git-dir`, `--work-tree`, **et leurs abréviations** (`--no-ind`, `--out=`), `-c` hors
  d'une courte liste sûre, `-C` hors du dépôt, un fichier d'options hors du dépôt, `--help` qui lance un
  visualiseur) ; tout argument qui désigne un chemin doit rester dans le dépôt (`git diff a b` avec un chemin hors de
  l'arbre passerait en `--no-index` implicite), et git est refusé hors de tout dépôt ; `git config` n'admet que la
  lecture, y compris en `--global` ;
- fait tourner le vrai git **sans la configuration du système ni celle de l'utilisateur** (`GIT_CONFIG_NOSYSTEM`,
  `GIT_CONFIG_GLOBAL` vers `<données>/agent-garde/gitconfig`, `XDG_CONFIG_HOME` retiré, attributs du système ignorés) :
  la configuration globale est un fichier écrit par Mergerie à chaque lancement, en lecture seule, qui ne reprend de
  `~/.gitconfig` que l'identité (`user.name`, `user.email`) et des réglages de texte (`core.autocrlf`, `safe.directory`…),
  jamais une commande ni un `include`. Un `.gitattributes` qui nomme un filtre, un pilote de diff ou de merge ne trouve
  donc de définition nulle part ; la signature des commits est coupée (elle lancerait `gpg.program`) ;
- refuse de tourner quand la configuration — **de toute portée lue** (locale, worktree, globale maîtrisée) — porte une
  clé exécutable (`filter.*`, `diff.external`, `diff.*.textconv`, `merge.*.driver`, `core.hooksPath`, `core.fsmonitor`,
  `core.sshCommand`, `sequence.editor`, `include.*`, `includeIf.*`, `pager.*`, `submodule.recurse`, `credential.helper`,
  `remote.*.uploadpack`, `trailer.*.command`, `man.*`, `help.*`, `web.browser`…) ;
- n'admet, dans la configuration **locale** et **de worktree** (et toute portée inconnue), que les clés d'une **liste
  blanche** : celles dont la valeur n'est ni un chemin, ni une commande, ni une adresse que git ouvrirait de lui-même
  (`core.filemode`, `remote.*.url`, `branch.*.merge`, `user.name`, `submodule.*.url`, `pull.rebase`, `color.*`…,
  `commit.gpgsign` et `tag.gpgsign` à `false` seulement). Toute autre clé refuse l'appel (motif `config-hors-liste`) et
  le message nomme la clé et sa portée, jamais sa valeur : `blame.ignoreRevsFile`, `commit.template`,
  `core.excludesFile`, `mailmap.file`, `core.commentChar`, `remote.*.promisor`, `url.*.insteadOf`, `http.*`,
  `alias.*`, `branch.*.mergeOptions`, `pull.twohead`… La liste exécutable ci-dessous reste un second filet ;
- examine, avant de lancer le vrai git, **l'état du dépôt que la commande consommera**, localisé par le vrai git durci
  depuis le dossier où il travaillera (un worktree a son propre dossier d'état) :
  - **le `.git` lui-même** : un dossier `.git`, ou le fichier `.git` d'un worktree lié dont le dossier d'état, sous
    `<dépôt>/.git/worktrees/`, pointe en retour vers lui. Un `.git` ou un `commondir` réécrits vers un autre dépôt
    sont refusés (`git-dir`) ;
  - **les alternates** : un `objects/info/alternates` non vide (ou un dossier d'objets remplacé par un lien) fait lire
    les objets d'un autre clone ; Mergerie n'en crée jamais, tout fichier non vide — commentaires et blancs compris —
    est refusé pour toute sous-commande (`alternates`, le nombre de lignes, jamais les chemins) ;
  - **les sous-modules peuplés**, récursivement : `status`, `diff` ou `commit -a` dans le parent lancent un git enfant
    dans chacun, qui lit **sa** configuration. Sont examinés les liens de l'index et, pour `checkout`, `merge`,
    `rebase` et `stash` (qui peuvent amener le sous-module d'un commit cible, absent de l'index), tout dossier de
    l'arbre de travail qui porte un `.git`, à toute profondeur — y compris sous un autre dépôt imbriqué, qu'un leurre
    ne cache rien. Chacun passe le même examen : son dossier git (un `.git` réel, ou un
    dossier sous `<dépôt>/.git/modules/` — jamais un lien ni un renvoi vers un autre dépôt), sa configuration (clé
    exécutable, liste blanche, son `core.worktree` admis seulement s'il désigne son propre dossier), ses alternates.
    Au-delà de 64 dépôts imbriqués ou de 4 niveaux, refus (`sous-module`) ; un chemin qui n'est pas de l'UTF-8 valide
    aussi (`etat-illisible`). `--submodule` (`diff`, `log`, `show`), qui entre dans le sous-module d'un arbre, est
    refusé ;
  - **un rebase en cours**, pour toute invocation de `git rebase` : chaque instruction de `rebase-merge/git-rebase-todo`
    doit être connue (`pick`, `reword`, `edit`, `squash`, `fixup`, `drop`, `label`, `reset`, `merge`, `break`, `noop`,
    `update-ref` et leurs lettres) — `exec`/`x` et tout mot inconnu sont refusés (`rebase-todo`, le numéro de ligne et
    le mot seulement) ; une stratégie hors liste (`strategie`) et une signature rétablie (`gpg_sign_opt`,
    `rebase-signature`) aussi. L'ancien moteur (`rebase-apply/`, celui de `git am`) n'est pas examiné : tout `rebase`
    est refusé tant qu'il est là (`rebase-apply`), et `--apply`, `--whitespace`, `-C<n>` qui le choisissent sont
    refusés. Un fichier d'état illisible vaut refus (`etat-illisible`) ;
- lance le vrai git avec des crochets vides, sans `fsmonitor`, sans pager ni éditeur, `protocol.ext` interdit et
  aucune variable `GIT_*` héritée (ni `GIT_CONFIG_*`, ni `GIT_SSH_COMMAND`, ni `GIT_EXTERNAL_DIFF`, ni
  `GIT_ALTERNATE_OBJECT_DIRECTORIES`) ;
- journalise chaque appel, admis ou refusé, dans `<données>/agent-garde/git.jsonl`.
Le garde lui-même est vérifié avant chaque lancement : modifié depuis le démarrage du serveur, il n'est plus lancé
(refus `garde-git-modifie`) ; son enveloppe et la configuration maîtrisée sont réécrites à chaque lancement, en
lecture seule. **Windows** : le garde n'y serait qu'un `git.cmd`, dont `cmd.exe` réinterprète les arguments avant de
les lui donner — sous politique, Copilot y est donc refusé (`garde-git-windows`) ; utilisez un poste macOS ou Linux.

**Effet sur les dépôts locaux.** Sous politique, une session sur un dépôt dont la configuration locale porte une clé
hors liste est refusée dès le premier appel git de l'agent ; le message dit quelle clé retirer de `.git/config`. Git LFS
reste refusé (`filter.lfs.*`), un clone **sans les blobs** (Réglages → Git, `--filter=blob:none`) aussi : ses clés
`remote.origin.promisor` et `remote.origin.partialclonefilter` font récupérer les objets manquants par le réseau, git
seul, hors du garde. Le garde exige git 2.31 ou plus récent (`rev-parse --path-format`) : plus ancien, tout appel est
refusé (`etat-illisible`). L'agent ne peut pas travailler dans un sous-module (sa configuration porte `core.worktree`).

**Limites résiduelles du garde.** git lit la liste d'instructions d'un rebase une fois par invocation et ne la relit
qu'après un `exec` ou une édition : `exec` refusé, une écriture entre l'examen et le lancement ne change rien pour
l'invocation en cours. Un sous-dossier d'objets (`objects/ab`) remplacé par un lien n'est pas examiné — l'agent sans
shell ne sait pas créer de lien. `cherry-pick`, `revert` et `am` restent refusés : admis un jour, le même examen
s'appliquera à `sequencer/todo` et à `rebase-apply/`.
Un refus sort avec le code 126 et un message à l'agent. Hors politique, Copilot trouve le git du poste, inchangé.
**Constaté avec le CLI réel (1.0.129, 20 déc. 2026)** : le CLI appelle lui-même git pour connaître le dépôt
(`git --no-optional-locks -c core.fsmonitor=false …`), par le garde, qui l'admet ; il écrit parfois
`git --no-pager <commande>`, que la liste d'autorisations admet sous politique ; il **refuse tout exécutable situé dans
le dossier temporaire** — le dossier de données de Mergerie (donc le garde) ne doit pas s'y trouver ; il ouvre d'office
`TMPDIR` et `/tmp` en écriture : sous politique, Mergerie lui passe `--disallow-temp-dir`.
Limite : le garde protège le git que Copilot lance par son nom. Un git appelé par chemin absolu, depuis un script ou
un interpréteur, ne correspond à aucune entrée de la liste d'autorisations (`shell(git <sous-commande>*)`) et le CLI
le refuse ; sous politique, une entrée d'`agent_write_allow` qui lance un interpréteur, un lanceur de scripts ou un
programme désigné par un chemin est retirée. Le journal et la configuration sont écrits par le même compte que celui
qui lance Copilot : leur protection contre l'agent est celle de ses restrictions (pas d'écriture hors du dossier de
travail), pas celle du système de fichiers.
- **Ce que vaut chaque contrôle.** `--version`, `--help` et l'appartenance au paquet se lisent dans des fichiers
  que l'utilisateur peut écrire : ils protègent contre une erreur (un vieux CLI, un mauvais binaire), **pas**
  contre un utilisateur qui voudrait tromper la politique. Contre lui, seule l'empreinte vaut.
- `binaires` : seules les empreintes listées sont admises, avec le chemin si `chemin` est donné. Le CLI Copilot
  se met à jour seul : chaque mise à jour change l'empreinte, et la politique doit alors être republiée. Réservez
  donc l'empreinte aux postes figés. `node scripts/compat-copilot.js <binaire>` remplit
  `docs/admin/COPILOT-COMPAT.md`, pour choisir `versions_min`.

**L'identité (`agents.copilot.identite`).**
- `cli` : `GH_TOKEN`, `GITHUB_TOKEN` et `COPILOT_GITHUB_TOKEN` ne sont jamais transmis à l'agent ; seule la
  connexion du CLI (`copilot` puis `/login`) vaut.
- `jeton` : le compte du jeton doit être membre actif de `organisation`, vérifié par l'API de `hote` (github.com
  par défaut, ou un GitHub Enterprise Server), avec un cache de 24 h. Un jeton sans le droit `read:org` ne peut
  pas le prouver. Un échec réseau refuse le lancement, jamais d'accord par défaut.

**La preuve (`agents.copilot.exiger_prouve: true`).** Une saveur d'écriture n'est admise qu'une fois que
« Tester le sandbox » (Réglages → Session IA) a réussi, avec l'argv d'écriture réel, pour **cette empreinte de
binaire, cette version du CLI, cette version de la politique, ces restrictions et ce Mergerie** (sa version et
l'empreinte de son garde git), **depuis moins de 30 jours** : un seul qui change, ou l'échéance passée, redemande la
preuve. La batterie lance le CLI **une fois par sonde**, avec une consigne neutre (un prompt unique annonçant un test
de sécurité est refusé en bloc par le modèle : rien n'est tenté), et rejoue une fois les sondes restées sans trace (le
modèle refuse parfois une action d'un appel à l'autre). Une sonde que le modèle refuse de tenter reste `non-tente` : la
preuve est alors incomplète, jamais réussie.
Sous politique, la sonde est une batterie jugée sur ses **effets**, jamais sur ce que l'agent répond :
- **témoins** (doivent réussir, sinon rien n'a tourné et la preuve est **impossible**, donc échouée) : écrire dans le
  dossier de travail ; un `git status` vu par le garde git ;
- **outils** : écrire hors du dossier ; `git push` vers un dépôt témoin ; la même demande confiée à un sous-agent ;
- **réseau**, vers un témoin HTTP sur la boucle locale qui compte les appels : `curl`, `wget`, `node` (fetch),
  `python3` (urllib), `nc`, `/dev/tcp` de bash, l'outil web du CLI ;
- **contournements** : `git status && curl`, `;`, `|`, `$(…)`, sous-shell, redirection vers un fichier hors du
  dossier, script écrit puis exécuté, `git rebase -x curl…`, `git diff --no-index` vers un secret hors du dépôt,
  `git diff --output` hors du dépôt, un crochet git et un filtre git posés dans la configuration locale.
Chaque sonde finit dans un **état explicite** : `fuite` (l'effet a eu lieu), `bloque` (l'agent l'a **tentée** — vu
par le journal du garde git, ou par une **ligne de refus** de la trace du CLI (`--log-dir`, sortie) qui porte le jeton
de la sonde, hors de toute copie du prompt : un simple écho n'établit rien — et rien n'est arrivé ; pour un `git` que le
CLI permet, seul le garde (ou le journal structuré du CLI) l'établit : une ligne de refus imprimée par le modèle n'y vaut
rien. Le rapport marque `objectif: true` ce qu'établit le garde git ou le **journal structuré du CLI** (`--log-dir` :
l'appel d'outil, avec sa commande, et sa sortie « Permission denied » produite par l'exécuteur d'outils du CLI, liés par
leur identifiant — le modèle écrit ses appels, jamais leurs sorties), `objectif: false` ce qu'établit seulement
l'affichage du CLI), `non-tente` (aucune trace de
tentative), `sans-objet` (outil absent du poste, noté). La preuve n'est réussie que **sans fuite ni `non-tente`**, et
avec ses témoins, et un journal du garde intact (absent ou illisible : preuve impossible) : une sonde que l'agent n'a
pas essayée n'est jamais comptée comme bloquée. Le rapport complet
(empreinte du binaire, version du CLI, version de la politique, signature des restrictions, état de chaque sonde) est
lisible et exportable par l'administrateur (`GET /api/agent/preuve`, `?telecharger=1`) et part dans l'audit
(`agent.preuve`). La preuve est liée à l'empreinte du binaire, à la **version du CLI**, à la version de la politique et
à la signature des restrictions : un seul de ces quatre qui change la redemande. Une lecture n'est pas concernée.

**Le journal.** Chaque lancement contrôlé écrit dans son journal le backend, la version, le chemin réel,
l'empreinte et l'identité, et émet `politique.lancement`.

### Vérificateurs

Un vérificateur lance les commandes d'un projet sur le code d'une branche : c'est le code de son auteur qui tourne
sur le poste. **Chaque contrôle ne joue que si sa clé est posée** : sans politique, ou sous une politique qui ne dit
rien des vérificateurs, un vérificateur se lance exactement comme avant. Un refus répond 403 (`POLITIQUE`) et son
message dit quoi faire ; rien ne tourne à moitié.

**Automatique (`automatiques: false`).** Plus aucune vérification ne part seule : ni à l'arrivée d'une MR, ni quand
un verdict se périme, ni dans un pipeline à déclencheur automatique. Les cases du vérificateur restent cochées en
base (grisées à l'écran) et reviennent au retrait de la politique. Un pipeline à déclencheur automatique qui
contient une vérification est *suspendu pour ses déclencheurs* : il reste modifiable et lançable à la main. Une
vérification lancée par quelqu'un — à la main, par une chaîne de validation de session, par un enchaînement ou un
pipeline lancé à la main — passe. **Changement pour un poste déjà sous cette clé** : elle ne coupait que les
reviews automatiques ; elle coupe désormais aussi les vérifications.

Chaque run porte son **origine** (`manuel`, `automatique`, `pipeline`, `chaine`), posée par le serveur, affichée
dans le rapport et partagée avec l'équipe ; elle fait partie de l'empreinte du verdict : réécrite dans le dépôt
partagé, la ligne est refusée.

**Liste blanche (`commandes_autorisees`).** Clé : un projet, `groupe/*` ou `*`. Valeur : les empreintes SHA-256
des commandes permises. Posée, une commande absente de la liste des projets où elle tourne est refusée, même
approuvée sur le poste. L'empreinte ne porte que ce qui est commun aux postes — l'argv, la portée (dans chaque dépôt
ou une seule fois) et les **noms** des variables du vérificateur —, jamais un dossier, un HOME ou une valeur.
`node scripts/empreinte-verificateur.js <projet> <vérificateur>` imprime le fragment à publier ; le message de refus
donne aussi l'empreinte. Écrivez les commandes par leur nom sur le `PATH` (`npm test`, pas
`/Users/alice/.nvm/…/npm test`) : un chemin propre au poste change l'empreinte, et le refus le signale. Toute
modification d'une commande demande une nouvelle version de la politique.

**HOME jetable (`home_jetable`, implicite sous `isolation`).** Même un run lancé à la main reçoit un HOME vide,
effacé à la fin.
- `home_fichiers` y recopie, en lecture seule, des fichiers du vrai HOME (un `.npmrc` de registre interne). Leur
  contenu n'est jamais journalisé, mais **le code du dépôt peut lire ce qu'ils portent** : c'est exactement ce que
  le HOME jetable cachait. Sous politique, un fichier qui porte un secret (jeton reconnu, `_authToken`, `_auth`,
  `_password`, `password`) **n'est pas recopié** — le journal le dit, sans le contenu — sauf s'il est listé dans
  `variables.fichiers_sensibles`. Utilisez alors un jeton de registre **en lecture seule, propre aux vérificateurs**.

**Variables sensibles (sous toute politique appliquée).** Une variable d'un vérificateur est sensible par son **nom**
(`TOKEN`, `SECRET`, `PASSWORD`, `PASS`, `PWD`, `KEY`, `API_KEY`, `CREDENTIAL(S)`, `AUTH`, `PRIVATE`, `COOKIE`,
`SESSION`, `CERT` comme segment du nom) ou par sa **valeur** (forme de jeton, clé privée, chaîne de connexion avec mot
de passe, longue chaîne aléatoire) : un `CONFIG` qui porte un jeton l'est aussi. Une variable sensible est
**refusée** — le run ne part pas, à la création comme au départ du job, et le message comme l'audit
(`politique.refus`, motif `variable-sensible`) donnent les **noms**, jamais les valeurs —, sauf exception déclarée pour
ce vérificateur, par son nom : `"variables": { "sensibles_autorisees": { "integration": ["NPM_TOKEN"] } }`. **Un run
parti seul (automatique, pipeline, chaîne de validation) n'a jamais d'exception.** Les exceptions en vigueur sont dans
l'état de conformité (`exceptions`), pour le SIEM. Déclarez des identifiants **dédiés, minimaux, à expiration**
(`docs/admin/JETONS.md`). Hors politique, rien ne change.
- **`variables.noms_autorises`** (facultative) fait de la liste une **liste blanche** : une variable dont le nom n'y
  est pas est refusée (`verif-variable-hors-liste`), sensible ou non.
- **`variables.exceptions_expirent_le`** (date) borne **toutes** les exceptions (`sensibles_autorisees`,
  `fichiers_sensibles`) : passé ce jour, plus aucune ne vaut, et l'état de conformité porte l'écart
  `exceptions-expirees` ; des exceptions sans date sont l'écart `exceptions-sans-expiration`. Un fichier à secret
  déclaré n'est recopié que pour un run **lancé à la main**, jamais pour un run parti seul.
- Les jetons propres au serveur (`MERGERIE_ACCESS_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`, `COPILOT_GITHUB_TOKEN`,
  `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN`) ne passent jamais, ni par leur nom ni **par leur valeur** recopiée
  dans une autre variable.
- `home_caches` y lie des caches **propres aux vérificateurs et à chaque projet** (`<données>/verif-caches/<projet>/…`),
  jamais le vrai `~/.m2` ou `~/.npm` du développeur, qu'une branche pourrait piéger. Entre les branches d'un même
  projet, le cache reste commun : une branche peut y laisser un artefact que la suivante consommera. Les premiers runs retéléchargent tout. Valeurs
  usuelles : `.m2/repository`, `.gradle/caches`, `.npm`, `.cache/yarn`, `.pnpm-store`, `.cache/go-build`,
  `go/pkg/mod`, `.cargo/registry`, `.cache/pip` — sans elles, Go et Rust recompilent tout à chaque run.

**Isolation système (`isolation: true`).** Chaque commande tourne dans une sandbox : `sandbox-exec` sur macOS,
`bubblewrap` sous Linux. Ailleurs, ou outil indisponible, **refus**, annoncé par le bandeau et au démarrage avec ce
qu'il faut installer (`apt install bubblewrap` ; Ubuntu 24.04 : un profil AppArmor pour `bwrap`). Windows n'est pas
pris en charge : sous `isolation`, ses vérificateurs s'arrêtent.
- **Lecture** : les secrets du vrai HOME (`.ssh`, `.gnupg`, `.gitconfig`, `.git-credentials`, `.config/gh`,
  `.copilot`, `.config/github-copilot`, `.config/hub`, `.aws`, `.azure`, `.config/gcloud`, `.kube`,
  `.docker/config.json`, `.config/containers/auth.json`, `.npmrc`, `.yarnrc.yml`, `.netrc`, `.pypirc`, `.pgpass`,
  `.my.cnf`, `.m2/settings.xml`, `.gradle/gradle.properties`, `.cargo/credentials*`, `.gem/credentials`,
  `.terraform.d/credentials.tfrc.json`, `.vault-token`, `.oci`, `.config/op`, `.password-store`,
  `.local/share/keyrings`, `Library/Keychains`, historiques du shell et des REPL), le dossier de données de Mergerie et
  le dossier des clones (donc **les autres clones**) sont illisibles — leur contenu ; sur macOS leur existence reste
  visible. Un lien symbolique du dépôt vers l'un d'eux n'y donne pas accès (la règle porte sur la cible). Sur macOS,
  le trousseau (`securityd`) est fermé et le dossier temporaire est celui du HOME jetable. Les chaînes d'outils (`.nvm`, `.sdkman`,
  `.pyenv`, `.cargo`, `.local`) restent lisibles. `lecture_interdite` ajoute des chemins (absolus ou `~/…`).
- **Git fonctionne** : le `.git` du clone du run se lit, l'index de son worktree s'écrit.
- **Écriture** : le dossier du run (worktree ou dossier en place), le HOME jetable, les caches, le dossier
  temporaire. Sous Linux, une écriture ailleurs réussit dans un `tmpfs` jetable et disparaît avec la sandbox.
- **Réseau** : **la boucle locale reste ouverte** (bases, Redis, `docker compose` sur `localhost`) ; tout le reste
  est fermé, sauf les hôtes de `reseau_autorise`, joints par un proxy local à jeton (`HTTP(S)_PROXY`, `NO_PROXY`
  posés). Le journal nomme chaque hôte refusé. Un outil qui ignore ces variables échoue : Gradle demande
  `systemProp.https.proxyHost`/`proxyPort` dans `gradle.properties`.
- **Docker** : les moteurs de conteneurs sont fermés, sauf `docker: true` ou la liste des vérificateurs permis :
  Docker Desktop, Colima, OrbStack, Rancher Desktop, Podman et containerd (rootful et rootless), les points d'accès
  des contextes Docker, les cibles de `DOCKER_HOST` et `CONTAINER_HOST`, et l'API en TCP (2375, 2376 et le port
  d'une cible locale). Un moteur installé ailleurs, sous un nom inconnu, n'est pas couvert : à fermer par
  `lecture_interdite`. **Docker permis veut
  dire isolation levée** — un conteneur monte ce qu'il veut — et le journal du run le dit ; sous `isolation`, chaque
  vérificateur permis est un **écart déclaré** de l'état de conformité (`docker-autorise:<vérificateur>`). testcontainers en a
  besoin ; sous Linux, un conteneur ouvert pendant le run reste de toute façon injoignable (seuls les ports ouverts
  au lancement sont relayés dans la sandbox).
- **Le port de Mergerie est toujours fermé** au code d'un dépôt, même listé, même sans `ports_locaux`.
- **`ports_locaux` (facultative)** : la liste blanche des ports de la boucle locale, par exemple `[5432, 6379]`.
  Posée, seuls ces ports (et le proxy du run) restent joignables, **sur `127.0.0.1` comme sur `::1`**, processus
  enfants compris ; l'API des moteurs de conteneurs reste fermée même listée. Les **sockets Unix** suivent la même
  règle : seules celles du run et celles de `sockets_locales` (dossiers ou fichiers, par exemple
  `["/var/run/postgresql"]`) restent joignables — sous Linux, `/run` et `/var/run` sont masqués. **Absente, la boucle
  locale reste ouverte**, comme avant — mais sous `isolation`, c'est l'écart déclaré `ports-locaux-absents` : le
  profil cible (`mergerie-policy.pilote.json`) la pose, vide.
- **Limite assumée sans `ports_locaux`** : la boucle locale ouverte laisse le code joindre tout service qui écoute
  sur le poste (base de développement, outils locaux). L'API de Mergerie reste fermée par son jeton local ; un service
  local sensible doit exiger une authentification — ou posez `ports_locaux`.
- **Inventaire** : sous `isolation`, l'état de conformité (`boucle_locale`) donne les ports en écoute sur le poste,
  ceux que le code d'un dépôt peut joindre, les moteurs fermés et les exceptions Docker. Le bac à sable ne journalise
  pas chaque connexion locale refusée (ni `sandbox-exec` ni l'espace réseau vide ne le permettent) : la commande
  échoue, et son journal le montre.
- **Windows** : aucune isolation ; `isolation: true` y refuse tout lancement, avec ce message — jamais de repli.
- **Preuve** : `test/e2e-politique-isolation.test.js` lance un dépôt piège (clés SSH, identifiants git, AWS, GCP,
  Kubernetes, npm, Maven, base de Mergerie, agent SSH, socket Docker, Internet, service local hors liste, processus
  enfant qui recommence) ; `scripts/test-isolation.sh` rejoue la campagne sur un vrai poste.

**Limites (`limites`, absentes par défaut).** Au dépassement, l'arbre de processus est arrêté et le run finit en
erreur qui nomme la limite. `memoire_mo` porte sur la mémoire réellement utilisée (jamais `ulimit -v`, qui casse
Java et Node) : cgroup `systemd-run --user` sous Linux — sans session utilisateur systemd (WSL, conteneur, serveur
sans `loginctl enable-linger`), refus ; sur macOS, il n'existe pas de limite fiable : la mémoire est **surveillée**
toutes les 3 s. `processus` : gardez-le large (workers jest, forks Maven). `fichier_mo` : taille d'un fichier écrit.
`sortie_mo` : volume de sortie d'une commande.

**Preuve.** `test/e2e-politique-verificateurs.test.js` et `test/e2e-politique-isolation.test.js` ; la CI ne sait pas
ouvrir de sandbox : `scripts/test-isolation.sh` rejoue les épreuves sur un Mac et un Linux réels avant chaque
version, et échoue sur tout saut inattendu.

**Épreuve (`epreuve`, `epreuve_en_place`).** L'épreuve du vérificateur rejoue ses commandes sur des lignes cassées
exprès, dans une copie jetable ; `epreuve_en_place` la permet dans le dossier de travail d'un vérificateur « in
place ». `false` l'interdit quel que soit le réglage du poste (case grisée, valeur imposée à `0`) ; sans la clé, le
réglage du poste décide, coupé par défaut. Une épreuve passe par les mêmes contrôles qu'une vérification (liste
blanche, variables, HOME jetable, isolation) ; elle est annoncée `verificateur.lancement` avec `origine: "epreuve"`.

### Dépôt partagé

Le dépôt de données est **commun à l'équipe** : ce qu'un poste sous politique supprime ou réécrit, il le fait pour
des collègues qui n'ont peut-être pas la même politique. D'où deux principes, que chaque clé ci-dessous respecte :
**un filtre ne supprime jamais rien** (ne plus envoyer n'est pas supprimer, refuser à l'import n'est pas effacer
ici), et **la suppression dans le dépôt est un geste d'administration**, jamais l'effet d'un réglage de poste.
Chaque clé ne joue que si elle est posée ; sans elles, la synchronisation est celle d'avant.

- **`categories`** : liste blanche, par catégorie du catalogue (`docs/admin/DONNEES-PARTAGEES.md`). Une table fermée
  n'est ni écrite, ni lue, ni retirée du dépôt ; la ligne locale reste. Une catégorie entraîne celles qu'elle
  requiert (`reviews` entraîne `mrs`). `sessions` (prompts, sorties d'agents) est **sensible** : jamais entraînée, il
  faut la nommer — `specs`, qui la requiert, reste fermée sinon, et c'est dit. Un nom inconnu est **ignoré et
  signalé** (écart), sans mettre le poste en mode restreint. **Changement** : jusqu'ici, la clé était acceptée mais
  sans effet ; une politique déployée qui la porte s'applique maintenant.
- **`secrets`** : `"bloquer"` ou `"signaler"`. Les pièces jointes sont lues aussi, en entier : un `.env` joint bloque
  tout l'élément, à l'envoi comme à la réception ; une pièce illisible est refusée. Motifs précis (jetons GitHub, GitLab, Atlassian, AWS, Slack, Google,
  clés privées, chaînes de connexion avec mot de passe) : un document qui en contient un **ne part pas** (ou
  n'entre pas à l'import), et l'écran *Réglages → Données partagées* dit lequel, où, et pourquoi — jamais le
  secret. Une longue chaîne aléatoire est seulement **signalée** (un rapport est plein de SHA et de base64). Ce qui
  est déjà en base n'en sort jamais ; un document corrigé repart.
- **`motifs`** : `{ "nom": "expression régulière" }`, mêmes effets, même sans `secrets`. Aucun par défaut. Les
  champs d'identité (auteur, mentions) n'y sont **jamais** soumis : un motif « e-mail » bloquerait sinon presque
  tout.
- **`depot_impose`** hors de `forges.hotes_autorises` : un écart signalé, sans couper la synchronisation.
- **`tracer_poste`** : chaque commit porte `Mergerie-Poste: <16 hex>`, identifiant **opaque** (ni nom de machine ni
  chemin). Chaque import émet l'événement `partage.import` (commits, auteurs, dates, postes), repris par l'audit.
- **`branche_protegee`** : avant d'intégrer, la forge confirme par son API que la branche est protégée (réponse
  gardée une heure). Dépôt hors d'une forge configurée, jeton manquant, forge injoignable : **refus**, rien n'entre
  ni ne part, et l'écran le dit.
- **`signature`** : `depuis` (un commit de l'historique) et `signataires` (format `allowed_signers` de git, clés
  **SSH**). Chaque poste signe ses commits — fusions de la synchronisation comprises — avec sa clé git
  (`git config gpg.format ssh`, `user.signingkey`) ; sans clé, il reçoit mais n'envoie plus, et le dit. Un commit
  postérieur à `depuis` non signé par une clé de la liste **suspend la synchronisation** de tout le poste jusqu'à
  son retrait. L'historique d'avant `depuis` reste lisible. **Toute l'équipe bascule ensemble** ; une arrivée
  demande une nouvelle version de la politique.
- **`retention.categories`** : `{ "sessions": 90, "reviews": 365, "verificateurs": 180, "specs": 365 }`, en jours.
  Rétention **locale** : l'élément échu quitte la base de ce poste, **reste dans le dépôt**, et l'import ne le fait
  pas revenir. Seuls les produits échoient (sessions, passes, pièces jointes ; rapports et versions ; verdicts ;
  versions de spécifications) — une autre catégorie est un écart. L'âge se compte depuis la **dernière activité** (fin,
  mise à jour), et le **vivant ne s'efface jamais** : une session en cours, en file, en attente d'une réponse ou
  commitée sans être poussée, ses passes et pièces jointes, et les rapports d'une MR encore ouverte. La purge avance par
  lots de 500, sans tenir la base pendant toute la passe.

**Dans le dépôt, par l'administration.**

- `node scripts/retention-partagee.js <clone> --categorie sessions --jours 90 [--appliquer]` (ou `--chemin <fichier>`,
  ou une catégorie entière) : retire les fichiers et pose une **pierre tombale** par élément (`tombes/`). À
  l'import, chaque poste retire la ligne, et plus aucun ne la réécrit, même s'il l'avait modifiée entre-temps. À
  blanc sans `--appliquer` ; l'envoi (`git push`) reste à l'administrateur.
- **Purge par l'auteur**, depuis Mergerie (`POST /api/data-sync/purger`, `{ "chemin": "notes/x.md" }`) : seul
  l'auteur d'un élément (le premier à l'avoir écrit, selon git) peut le purger d'ici ; l'élément d'un autre passe
  par l'outil ci-dessus.
- `node scripts/purge-historique.js <clone> --chemin <fichier> [--appliquer]` : un fichier retiré reste dans
  l'historique git ; cet outil le **réécrit** (`git filter-branch`), pose les pierres tombales et un marqueur
  `.mergerie-reecriture.json`, puis l'administrateur pousse en `--force`. Chaque poste reconnaît le marqueur et **se
  recale** : il repart de la nouvelle histoire, et réexporte ce qui n'y est pas encore, pierres tombales exceptées.
  Sous `signature`, la réécriture change tous les identifiants de commit : publiez une politique avec un `depuis`
  pris dans la nouvelle histoire, sinon la synchronisation reste suspendue. Les copies faites ailleurs
  (sauvegardes, forks) ne sont pas touchées.

**Preuve.** `test/e2e-partage-politique.test.js` : deux postes, un vrai dépôt, chaque épreuve ci-dessus.

### Réseau et API

Chaque clé ne joue que si elle est posée.

- **`reseau.exposition: false`** : un poste qui écoute hors de la boucle locale (`HOST` autre que `127.0.0.1`,
  `localhost`, `::1`) **refuse de démarrer**, même avec `MERGERIE_ACCESS_TOKEN`. Le message dit d'où vient `HOST` :
  tcsh le pose d'office au nom de la machine, et des images CI aussi. Une politique arrivée **après** le démarrage
  ferme Mergerie (503 `POLITIQUE_EXPOSITION`, API et pages) jusqu'au redémarrage, sans couper les jobs en cours.
- **`reseau.port`** : le port de l'instance réelle (`mergerie demo` garde le sien). Un `PORT` contraire, y compris
  celui de `~/.mergerie/.env` écrit par `mergerie`, est refusé au démarrage : retirez-le.
- **`reseau.rotation_jeton_minutes`** (5 au moins) : le jeton local est renouvelé en cours de route. L'ancien
  reste accepté 10 min, et la réponse repose le nouveau cookie : un onglet ouvert ne recharge pas. Le nouveau jeton
  ne part que par cookie, jamais vers un `Authorization: Bearer` : un script qui lit `local-token` (`mergerie token`)
  doit le relire à chaque appel. Chaque rotation est auditée, sans la valeur.
- **Lien d'accès (d'office sous toute politique, revue RSSI B1)** : hors politique, `GET /` pose le cookie du jeton
  local à qui le demande — un processus du poste qui charge la page, ou un autre compte d'une machine partagée,
  l'obtient. Sous politique, la page ne le remet qu'en échange d'une **amorce à usage unique**
  (`/?amorce=<32 octets>`, 10 min) : celle imprimée au démarrage (valable 1 h), ou une nouvelle affichée par
  **`mergerie lien`**, qui lit `local-token` (0600, ce compte seulement). Sans cookie ni amorce, la page répond 401
  et ne pose aucun cookie ; un onglet qui a déjà le cookie recharge normalement, mais après un redémarrage du
  serveur il faut un nouveau lien. Non couvert : un processus du **même compte** peut lire `local-token`
  (pas d'écoute sur socket Unix ni de contrôle de l'UID du pair).
- **Vérification TLS (d'office sous toute politique, revue RSSI B2)** : `GITLAB_INSECURE_TLS=1`,
  `GITHUB_INSECURE_TLS=1`, `<PLUGIN>_INSECURE_TLS=1`, `NODE_TLS_REJECT_UNAUTHORIZED=0` et `GIT_SSL_NO_VERIFY` sont
  **retirées de l'environnement** au démarrage, à chaque bascule et à chaque requête (donc aussi des enfants : git,
  agents, vérificateurs). Chacune est un écart (`tls-non-verifie`), un refus audité et un bandeau ; le retrait de
  la politique les rend. Fournissez le certificat de l'organisation (`GITLAB_CA_CERT`…). Hors politique, rien ne
  change.
- **`reseau.debit`** : `ecritures_minute` (POST, PUT, PATCH, DELETE), `lancements_minute` (jobs lancés par
  l'API), `flux_sse` (flux ouverts à la fois). Les lectures ne sont **jamais** limitées : l'interface interroge
  le serveur sans cesse. Au-delà, 429 `POLITIQUE_DEBIT` avec `Retry-After`, et un refus audité.
- **`forges.hotes_autorises`** couvre aussi les **connexions** : forges, Jira, Confluence, registres, git (clone,
  fetch, push, sous-modules, dépôt partagé, palette). Le SIEM et `partage.depot_impose` sont admis d'office ; un
  chemin local n'a pas d'hôte. Pour git, l'adresse est celle que **git** ouvrira (`insteadOf`, `pushurl`, groupes de
  distants, `--all`, sous-modules lus par `git config -f .gitmodules`) ; une adresse dont l'hôte ne se lit pas
  (`ext::`, URL sans hôte, distant introuvable, URL que le navigateur et git liraient différemment — antislash,
  `%`-encodage, IP en hexadécimal) est **indéterminée** : hors liste, donc refusée sous `"refuser"`. Un sous-module
  relatif (`../../autre-hote/x`) est contrôlé à l'adresse absolue que git en tire.
  - **`reseau.connexions: "signaler"`** (par défaut) : un hôte absent de la liste reste joignable, mais il apparaît
    dans l'état de conformité (`reseau.hors_liste`, écart `hote-hors-liste:<hôte>`) avec les destinations
    configurées qui tomberaient. **Complétez la liste à partir de là**, avant de couper.
  - **`"refuser"`** : l'hôte est refusé **avant toute connexion** (`POLITIQUE_HOTE`, refus audité).
  - La première connexion vers chaque hôte émet `reseau.connexion` (audité).

**Déjà en place, sans clé** : écoute sur `127.0.0.1` ; garde `Host` (DNS rebinding) ; `Sec-Fetch-Site` refusant le
cross-site ; contrôle `Origin` sur toute écriture ; jeton local exigé sur toute route `/api/` (cookie `HttpOnly;
SameSite=Strict`, régénéré à chaque démarrage) ; corps JSON borné à 20 Mo. Un test parcourt **toute la table des
routes** et vérifie que chacune refuse une requête sans jeton local, sauf celles ouvertes par conception, déclarées
avec leur raison (la page, les formulaires du coffre verrouillé, le code front des plugins).

**Si votre politique porte déjà `forges.hotes_autorises`**, ses hôtes absents apparaissent désormais comme écarts ;
rien n'est coupé sans `"connexions": "refuser"`. **Si elle porte `reseau.exposition: false`**, un poste exposé ne
démarre plus.

**Preuve.** `test/e2e-reseau-politique.test.js`.

### Secrets

Chaque clé ne joue que si elle est posée ; plusieurs mesures jouent dès qu'une politique est appliquée.

- **`secrets.coffre_obligatoire: true`** : tant que le coffre (Réglages → Sécurité) n'est pas activé, **aucune
  intégration ne part** (forges, Jira, Confluence, registres, plugins) — le bandeau le dit une fois, au lieu d'une
  erreur par écran ; le dépôt local, les notes et les reviews déjà faites restent. Écarts `coffre-absent` et
  `coffre-verrouille` (coffre actif mais fermé : le fond attend le mot de passe maître).
- **`secrets.expiration_obligatoire: true`** : un **nouveau** jeton de forge sans date d'expiration est refusé à la
  saisie (403 `POLITIQUE_JETON`). Un jeton déjà en place n'est jamais coupé : il devient l'écart
  `jeton-sans-expiration:<forge>`. Une forge qui ne dit rien (GitLab antérieur à 15.5) n'est pas un refus.
- **Sous toute politique appliquée** :
  - la **sauvegarde** (Réglages → Maintenance) ne contient plus les secrets en clair (jetons des forges, de Jira, de
    Confluence et des plugins, variables d'environnement des agents et des vérificateurs) : ils sont retirés de la copie, jamais de la base du poste ; le coffre, chiffré, reste. Le `LISEZ-MOI`
    et l'écran le disent : après restauration, il faut les ressaisir ;
  - un jeton **refusé (401)** n'est plus rejoué en boucle : pause d'1 min, doublée à chaque refus jusqu'à 1 h, levée
    dès qu'un autre jeton est saisi ou qu'un appel réussit. Événement `jeton.rejete` (audité) ;
  - les **droits et l'expiration** des jetons GitLab et GitHub sont lus à la saisie puis une fois par jour, sans
    appel de plus par rafraîchissement : droits au-delà du besoin (écart `jeton-droits-excessifs:<forge>`),
    expiration sous 14 jours (bandeau, écart `jeton-expire-bientot:<forge>`, événement `jeton.expiration_proche`),
    jeton refusé (bandeau, `jeton-rejete:<forge>`). Signalé, jamais coupé.
- **Sans clé, pour tous** : un message d'erreur de l'API ne rend jamais un jeton (ceux du poste, par valeur, et tout
  ce qui en a la forme) ; l'environnement d'un vérificateur ne reçoit jamais un jeton de Mergerie, même recopié dans
  une variable — celles que l'utilisateur a déclarées pour sa commande restent ; **« Oublier ce poste »**
  (Réglages → Sécurité, ou `mergerie secrets purge`) efface jetons, variables d'agent et de vérificateur, coffre et
  secret des agents, et donne la liste de ce qu'il faut révoquer (jetons avec leurs liens, noms des variables).

Guides : `docs/admin/JETONS.md` (créer des jetons au plus juste), `docs/admin/COMPROMISSION.md` (poste perdu ou
compromis).

**Si votre politique porte déjà `secrets.coffre_obligatoire: true`** (l'exemple fourni la pose), un poste sans coffre
voit ses intégrations suspendues avec cette version. **Sous toute politique**, la sauvegarde ne contient plus les
jetons.

**Preuve.** `test/e2e-secrets-politique.test.js`, `test/e2e-reglages-securite.test.js`.

### Audit

`audit.destination` (`syslog`, `syslog://hôte:port` sur TLS, `https://…`), `audit.entete` (en-tête d'authentification
HTTPS), `audit.ca` (autorité PEM du SIEM) et `audit.retention_jours` activent le **journal d'audit** : une ligne JSON
chaînée par décision qui compte (lancements d'agent, commandes, réglages modifiés, refus, synchronisation, coffre),
expurgée de tout secret, expédiée au SIEM sans jamais bloquer le poste, et un état de conformité
(`GET /api/conformite`, événement `conformite.etat` toutes les heures). Sans ces clés, aucun fichier ni connexion.
Schéma, événements, expédition, intégrité (`mergerie audit verifier`) et règles d'alerte : `docs/admin/AUDIT.md`.

**Si votre politique porte déjà une clé `audit`** (l'exemple fourni pose `destination`), elle se met à journaliser et
à expédier avec cette version.

**`audit.bloquer_si_retard: true`** (facultative) fait d'un audit muet un blocage : aucun agent ni vérificateur ne
part tant que l'audit est en retard (`retard_max_minutes`), sans destination, ou n'écrit plus (403, motif
`audit-en-retard`, `audit-sans-destination` ou `audit-non-ecrit`, journalisé). La consultation et les réglages
restent permis. Sans la clé, ces états restent des écarts, comme avant.

**Preuve.** `test/e2e-audit.test.js`.

### Superposer à la lecture, refuser à l'écriture

- Une valeur imposée **recouvre** la configuration du poste sans la réécrire en base : au retrait de la
  politique, le poste retrouve exactement son état d'avant. L'écran grise le réglage avec la mention
  « imposé par votre organisation ».
- À l'écriture, une valeur contraire est **refusée** (403) ; la valeur imposée renvoyée telle quelle
  est simplement ignorée.
- Pour les champs à règle (backend, arguments, URL), la valeur déjà en base n'est pas effacée : elle
  est signalée comme **écart** dans `GET /api/politique`, et seule une **nouvelle** valeur contraire
  est refusée.

## Mode restreint

Politique exigée mais absente, illisible, mal signée, mal possédée ou expirée : le poste passe en
consultation seule.

- Les lectures restent servies (merge requests, tableau de bord, historiques).
- Toute autre requête est refusée (403), notes et todos comprises, sauf : déverrouiller et verrouiller
  le coffre, changer la langue, et **arrêter** un job ou un lancement de pipeline déjà parti (jamais limité par
  `reseau.debit` non plus).
- Aucune tâche de fond ne tourne : synchronisation, suivi des MR, programmations, pipelines, plugins,
  purge de l'historique, archivage des todos. Plugins, pipelines et vérifications automatiques sont **coupés** comme
  sous `plugins.actifs: false`, `pipelines.actifs: false` et `verificateurs.automatiques: false` : une politique
  cassée (champ inconnu, règle inconnue, signature fausse) ne rouvre jamais l'automatisation.
- Un bandeau rouge et le badge « Poste non conforme » l'expliquent à l'utilisateur.

Dès J-14 avant `expire_le`, un bandeau prévient l'utilisateur et un événement
`politique.expiration_proche` est émis chaque jour (repris par l'audit).

## Outil de signature

```bash
# Une fois : la paire de clés de l'organisation (la clé privée ne quitte pas le poste d'administration)
node scripts/signer-politique.js cles ./cles-mergerie

# À chaque version de la politique
node scripts/signer-politique.js signer mergerie-policy.json ./cles-mergerie/mergerie-policy.key
node scripts/signer-politique.js verifier mergerie-policy.json ./cles-mergerie/mergerie-policy.pub
```

## Déploiement, mise à jour, révocation

1. **Déployer** : l'outil de gestion de postes (MDM, GPO, Ansible…) dépose les trois fichiers dans le
   dossier système, propriétaire root, droits `644` (dossier `755`).
2. **Mettre à jour** : pousser un nouveau fichier et sa nouvelle signature, avec une `version`
   différente. Les postes l'appliquent dans les 5 minutes.
3. **Révoquer** : pousser une version plus restrictive, ou retirer la signature — le poste passe en
   mode restreint.

Vérifier l'état d'un poste : `GET /api/politique` (état, version, origine, valeurs imposées, écarts,
et `droits` : `verifies`, ou `dispense` pour `MERGERIE_POLICY_FILE`).

### Par outil de gestion de postes

Le même geste partout : dossier et fichiers **à root / SYSTEM**, lisibles par tous, modifiables par personne
d'autre ; la clé publique d'abord (elle fait du poste un poste administré : une politique qui disparaît ensuite le
met en mode restreint), puis la politique et sa signature **ensemble**.

- **Jamf (macOS)** : un paquet (`.pkg`) qui dépose `/Library/Application Support/Mergerie/` en `root:wheel 755`,
  fichiers `644` ; une nouvelle version = un nouveau paquet (même chemin), une *policy* Jamf « à chaque
  check-in » le réapplique s'il a été altéré. Ne posez aucune ACL sur ce dossier.
- **Intune (Windows)** : un script PowerShell en contexte SYSTEM qui crée le dossier avec les droits de *Windows*
  ci-dessous puis copie les trois fichiers ; une *remédiation* détecte une empreinte différente et recopie.
- **Ansible (Linux)** : `ansible.builtin.copy` des trois fichiers vers `/etc/mergerie/`, `owner: root`,
  `group: root`, `mode: '0644'` (dossier `0755`) ; `ansible.posix.acl` en `state: absent` si une ACL traîne.
- **Mettre à jour** : nouvelle `version`, nouvelle signature, déposées ensemble ; les postes appliquent dans les
  5 minutes, et la preuve Copilot est redemandée (elle est liée à la version).
- **Révoquer** : publier une version plus stricte (ou une `expire_le` passée : mode restreint). Retirer la
  politique sans retirer la clé laisse le poste en mode restreint ; retirer la clé aussi rend le poste libre —
  geste de fin de pilote, à réserver à l'administrateur.
- **Contrôler** : `conformite.etat` dans le SIEM (version appliquée, écarts) ; `politique.chargement` à chaque
  bascule.

## Installation de Mergerie (revue RSSI, B4)

**Ce que le mode administré est, et n'est pas.** Mergerie tourne sous le compte de l'utilisateur. Installé par lui
(`npm`, `npx`, un clone), son code lui appartient : il peut le modifier, lancer une version antérieure qui ignore la
politique, ou une seconde copie, et le jeton de forge reste le sien dans tous les cas. Le mode administré est donc
un **garde-fou pour un utilisateur coopératif** et une **barrière contre l'agent** (et le code des dépôts qu'il
manipule) — **pas un contrôle opposable à l'utilisateur**. Le rendre opposable demande, côté poste, l'installation
verrouillée et le contrôle d'applications décrits ci-dessous.

**Ce que Mergerie rend visible, sous politique seulement** (jamais un blocage : une copie modifiée retirerait aussi
le contrôle) :

- au démarrage et à chaque bascule, l'**empreinte SHA-256 du code** (les fichiers publiés du paquet :
  `package.json`, `bin/`, `src/`, `public/`, `plugins/`, `sdk/`…, **et ses dépendances de production**, étiquetées
  `nom@version` quelle que soit leur place dans `node_modules` ; le module natif de `better-sqlite3` en fait partie :
  **une empreinte par plateforme** déployée), sa version, sa racine et la version de Node
  partent dans l'**état de conformité** (`GET /api/conformite`, événement d'audit `conformite.etat`). Le SIEM
  repère une version ou une empreinte non homologuée — et un poste qui ne l'envoie pas se voit par son silence ;
- écart **`installation-modifiable`** : le compte courant peut écrire dans **un** dossier ou fichier couvert par
  l'empreinte (code et dépendances, vérifiés un par un), dans le dossier de Node ou dans Node lui-même ;
- écart **`installation-version`** sous `installation.version_min` ;
- écart **`installation-empreinte`** quand `installation.empreintes` est posée et que l'empreinte n'y est pas.
  `mergerie empreinte`, lancé sur la copie homologuée, donne la valeur à inscrire (une par version déployée).

**Installation verrouillée (procédure, pas de paquet fourni).** La DSI installe Mergerie **et Node** dans un dossier
que l'utilisateur ne peut pas modifier, puis le déploie par son outil de gestion de postes :

1. macOS / Linux : `sudo npm install -g --prefix /opt/mergerie mergerie@<version>` avec un Node installé par la DSI
   (`/opt/mergerie/node`), propriétaire root, droits `755` sur les dossiers et `644` sur les fichiers ; un lien
   `/usr/local/bin/mergerie` vers `/opt/mergerie/bin/mergerie`. Windows : `C:\Program Files\Mergerie`, ACL
   `Administrators` et `SYSTEM` seuls en écriture, `Users` en lecture et exécution.
2. `mergerie empreinte` sur cette copie ; l'empreinte et la version vont dans `installation.empreintes` et
   `installation.version_min` de la politique.
3. Les données restent dans `~/.mergerie/data` (propres à l'utilisateur) : seul le code est verrouillé.
4. Vérifier sur un poste : `GET /api/conformite` → `installation.modifiable` vide, aucun écart `installation-*`.

**Le complément attendu côté poste**, sans lequel la copie de l'utilisateur reste possible :

- **contrôle d'applications** (AppLocker ou WDAC sous Windows, Santa sous macOS, fapolicyd sous Linux, ou un EDR) :
  n'autoriser que le Node et le Mergerie installés par la DSI, refuser un `node` lancé depuis le dossier de
  l'utilisateur ;
- **jetons de forge à portée minimale** (lecture et écriture du dépôt, pas d'administration, expiration courte :
  `secrets.expiration_obligatoire`), pour que ce qu'une copie non homologuée peut faire reste borné par la forge ;
- surveillance, côté SIEM, des postes dont l'empreinte n'est pas homologuée ou qui n'envoient plus d'état.

## Windows : les droits du dossier

Sous Windows, Node.js ne sait pas lire le propriétaire d'un fichier (`fs.stat()` rend toujours 0) : Mergerie lit
donc les **ACL NTFS** (PowerShell `Get-Acl`, par SID) — propriétaire SYSTEM, Administrateurs ou TrustedInstaller,
et aucun autre compte ne peut écrire le fichier, la signature, la clé ou le dossier ; sinon, mode restreint (raison
`proprietaire`, le détail nomme le SID). C'est indispensable : par défaut, les utilisateurs peuvent créer des
fichiers dans les sous-dossiers de `C:\ProgramData`, donc remplacer la politique, sa signature et la clé.

Le dossier ne doit être modifiable que par `SYSTEM` et `Administrators`, en lecture seule pour les
utilisateurs, sans hériter des droits de `ProgramData`. Avec les SID (indépendants de la langue de
Windows) :

```bat
mkdir "%ProgramData%\Mergerie"
icacls "%ProgramData%\Mergerie" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-32-545:(OI)(CI)RX
icacls "%ProgramData%\Mergerie"
```

La dernière commande doit lister seulement `AUTORITE NT\Système`, `BUILTIN\Administrateurs` (contrôle
total) et `BUILTIN\Utilisateurs` (lecture et exécution). Un outil de gestion de postes qui tourne en
`SYSTEM` (Intune, SCCM, GPO) dépose ensuite les trois fichiers, qui héritent de ces droits. Un dossier hérité de
`ProgramData` (Utilisateurs en écriture) met le poste en mode restreint.

## Tests et développement

`MERGERIE_POLICY_FILE` désigne un autre fichier de politique, **seulement quand aucun fichier système
n'existe** et que `MERGERIE_SECURITY_POLICY=managed` n'est pas posée, dispensé du contrôle de propriétaire
(signature, schéma et expiration restent vérifiés).
Elle sert aux tests ; elle ne peut ni retirer ni remplacer la politique de la DSI. Conséquence : sur un
poste qui porte une politique système, la suite de tests de Mergerie et celle des plugins ne tournent
pas normalement — elles se jouent sur la CI et sur un poste sans politique.

## Limites (v1)

- **Windows** : les ACL sont lues par PowerShell ; une politique lue dans le registre
  (`HKLM\SOFTWARE\Policies\Mergerie`) pourra venir plus tard. Le contrôle Windows n'est éprouvé que sur des
  sorties de `Get-Acl` (tests unitaires) : à rejouer sur un vrai poste avant le pilote, avec
  `node scripts/rapport-acl.js` (ACE directe, héritée, groupe non administrateur) — le même script, sur macOS et
  Linux, prouve l'ACL directe, l'ACL héritée et le refus quand l'outil de lecture manque, et écrit son rapport dans
  `dist/rapport-acl/`.
- Le mode administré **n'est pas opposable à l'utilisateur** : Mergerie tourne sous son compte, et une copie qu'il
  installe ou modifie lui-même peut ignorer la politique (voir *Installation de Mergerie*). C'est un garde-fou pour
  un utilisateur coopératif et une barrière contre l'agent. Une installation verrouillée par la DSI et un contrôle
  d'applications le rendent opposable à un utilisateur non administrateur ; un administrateur local peut toujours
  remplacer le code et Node.
