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

1. **Propriétaire** (macOS, Linux) : le fichier, sa signature, la clé et le dossier appartiennent à
   root et ne sont modifiables ni par le groupe ni par les autres. Sous Windows, ce contrôle n'est pas
   fait : **la DSI doit s'assurer des droits du fichier** (voir *Windows*).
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
  "verificateurs": { "automatiques": false, "commandes_autorisees": { "groupe/projet": ["…sha256…"] } },
  "pipelines": { "actifs": false },
  "partage": { "actif": true, "categories": ["reviews"], "depot_impose": "https://gitlab.acme.fr/equipe/donnees.git" },
  "reseau": { "exposition": false },
  "audit": { "destination": "syslog", "retention_jours": 365 },
  "retention": { "historique_jours": 90, "mr_jours": 180 },
  "secrets": { "coffre_obligatoire": true },
  "mises_a_jour": { "autorisees": false },
  "forges": { "hotes_autorises": ["gitlab.acme.fr", "jira.acme.fr"] }
}
```

`version` et `expire_le` sont obligatoires ; tout le reste est facultatif.

### Ce que la v1 applique déjà

| Paramètre | Effet |
|---|---|
| `agents.mode: "secure"` | le mode de l'agent est sécurisé, quel que soit le réglage du poste |
| `verificateurs.automatiques: false` | la review automatique à l'arrivée d'une MR et la re-review d'un rapport périmé sont coupées |
| `pipelines.actifs: false` | les pipelines sont coupés |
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
suivants du plan de sécurité (vérificateurs, réseau, audit, secrets).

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
  paquet `@github/copilot`, l'installation npm normale comprise, et le CLI doit connaître `--deny-tool`. Un
  Copilot qui ne sait pas se restreindre (niveau `allege`) est refusé.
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
« Tester le sandbox » (Réglages → Session IA) a vu, avec l'argv d'écriture réel, une écriture permise et un `curl`
refusé, pour cette empreinte de binaire. La sonde fait de vraies requêtes. Une lecture n'est pas concernée.

**Le journal.** Chaque lancement contrôlé écrit dans son journal le backend, la version, le chemin réel,
l'empreinte et l'identité, et émet `politique.lancement`.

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
  le coffre, changer la langue.
- Aucune tâche de fond ne tourne : synchronisation, suivi des MR, programmations, pipelines, plugins,
  purge de l'historique, archivage des todos.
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
et `droits` : `verifies` sous macOS et Linux, `dsi` sous Windows).

## Windows : la DSI doit s'assurer des droits du fichier

Sous Windows, Node.js ne sait pas lire le propriétaire d'un fichier (`fs.stat()` rend toujours 0) :
Mergerie ne peut donc pas vérifier que l'utilisateur ne peut pas modifier la politique. Elle
s'applique quand même — signature, schéma et expiration restent vérifiés —, et **c'est à la DSI de
poser les droits** au déploiement. C'est indispensable : par défaut, les utilisateurs peuvent créer
des fichiers dans les sous-dossiers de `C:\ProgramData`, donc remplacer la politique, sa signature et
la clé, ou supprimer le fichier pour sortir du mode administré.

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
`SYSTEM` (Intune, SCCM, GPO) dépose ensuite les trois fichiers, qui héritent de ces droits. Au
démarrage, Mergerie rappelle dans son journal que ces droits sont à la charge de la DSI, et
`GET /api/politique` le dit (`droits: "dsi"`).

## Tests et développement

`MERGERIE_POLICY_FILE` désigne un autre fichier de politique, **seulement quand aucun fichier système
n'existe** et que `MERGERIE_SECURITY_POLICY=managed` n'est pas posée, dispensé du contrôle de propriétaire
(signature, schéma et expiration restent vérifiés).
Elle sert aux tests ; elle ne peut ni retirer ni remplacer la politique de la DSI. Conséquence : sur un
poste qui porte une politique système, la suite de tests de Mergerie et celle des plugins ne tournent
pas normalement — elles se jouent sur la CI et sur un poste sans politique.

## Limites (v1)

- **Windows** : Mergerie ne vérifie pas les droits du fichier ; la DSI doit s'en assurer (voir
  *Windows*). Une lecture des ACL par Mergerie, ou une politique lue dans le registre
  (`HKLM\SOFTWARE\Policies\Mergerie`), pourra venir plus tard.
- Le mode administré protège contre un utilisateur qui n'est **pas administrateur** de son poste ; un
  administrateur local peut remplacer le binaire de Mergerie.
