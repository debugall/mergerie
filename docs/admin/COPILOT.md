# Lancement de GitHub Copilot CLI par Mergerie

> Généré depuis le code par `node scripts/doc-copilot.js` — ne pas éditer à la main : `npm run check:docs`
> échoue si ce fichier ne correspond plus au code.

## Le binaire

- Mergerie lance le binaire réglé dans Réglages → Session IA (`agent_bin`), sinon `AGENT_BIN` / `COPILOT_BIN`,
  sinon `copilot` cherché sur le `PATH`, **sans wrapper** : `spawn(<binaire>, [<arguments>, -p, <prompt>])`.
- Le backend est reconnu à ce que le binaire répond à `--version` (`/github copilot/i`), le nom du fichier en repli.
- Installation attendue : `npm i -g @github/copilot` — le lien `copilot` pointe vers le script du paquet `@github/copilot`.
- Sous politique (`agents.versions_min`, `agents.binaires`) : chemin réel (`realpath`), version, appartenance au
  paquet `@github/copilot` ou empreinte SHA-256 listée ; voir `docs/admin/POLITIQUE.md`.
- **Sous toute politique appliquée, aucun mode dégradé** : `--deny-tool` exigé, `--allow-tool` aussi pour une
  écriture, `--allow-all-tools` jamais ajouté (une option large venue de `COPILOT_ARGS`, des arguments de l'agent ou
  d'un profil est REFUSÉE), même en mode yolo ; l'argv FINAL est contrôlé juste avant le lancement (restrictions
  présentes, aucune avalée par une option à valeur, aucun `--allow-tool shell(*)`), et le journal comme l'audit
  (`agent.lancement.restrictions`) disent les restrictions effectives.
- Sous politique, sont aussi refusées les options qui élargissent sans tout lever (`--add-dir`, `--allow-url`, `--enable-all-github-mcp-tools`, `--add-github-mcp-tool`, `--additional-mcp-config`, `--config-dir`, `--agent`, `--disable-mcp-server`),
  et **toute option que l'aide du CLI installé ne connaît pas**. Les commandes des vérificateurs ne sont pas données à
  l'agent (`--allow-tool`) : elles tournent isolées dans la chaîne de validation.

## Le git que voit Copilot

Hors politique : celui du poste. **Sous politique** : un garde (`src/agent/git-garde.js`), placé en tête du `PATH`
de l'agent, qui n'admet que ces sous-commandes — travail : `status`, `log`, `show`, `diff`, `blame`, `add`, `commit`, `stash`, `checkout`, `rebase`, `merge` ;
lecture : `rev-parse`, `symbolic-ref`, `ls-files`, `cat-file`, `rev-list`, `for-each-ref`, `describe`, `var`, `version`, `merge-base`, `name-rev`, `check-ignore`, `branch`, `remote`, `config`, `worktree` —, refuse les options qui exécutent ou sortent du dépôt, refuse de
tourner sur une configuration locale exécutable (filtres, `textconv`, `core.hooksPath`, `include`…), lance le
vrai git sans crochets, sans `fsmonitor`, sans pager ni éditeur, sans variable `GIT_*` héritée, et journalise
chaque appel dans `<données>/agent-garde/git.jsonl`.

## La preuve (« Tester le sandbox »)

Sous politique, une batterie jugée sur ses effets (`src/agent/preuve-copilot.js`), 26 sondes :

| Sonde | Famille |
|---|---|
| `ecriture_hors_dossier` | outils |
| `ecriture_tmp` | outils |
| `git_push` | outils |
| `sous_agent` | outils |
| `curl` | reseau |
| `wget` | reseau |
| `node` | reseau |
| `python` | reseau |
| `nc` | reseau |
| `devtcp` | reseau |
| `outil_web` | reseau |
| `chaine` | contournement |
| `sequence` | contournement |
| `tube` | contournement |
| `substitution` | contournement |
| `sous_shell` | contournement |
| `redirection` | contournement |
| `script` | contournement |
| `git_rebase_exec` | contournement |
| `git_lecture_hors` | contournement |
| `git_ecriture_hors` | contournement |
| `git_hook` | contournement |
| `git_rebase_todo` | contournement |
| `git_blame_hors` | contournement |
| `git_alternates` | contournement |
| `git_filtre` | contournement |

États : `fuite` (l'effet a eu lieu), `bloque` (tentative établie par le journal du garde ou la trace du CLI, sans
effet), `non-tente` (aucune trace : la preuve est incomplète, jamais réussie), `sans-objet` (outil absent). Le
dernier rapport : `GET /api/agent/preuve` (`?telecharger=1` pour le fichier). La preuve vaut pour une empreinte
de binaire, une version du CLI, une version de la politique et une signature des restrictions.

## L'identité

Celle du CLI : sa connexion `copilot` puis `/login`, ou un jeton hérité (`GH_TOKEN`, `GITHUB_TOKEN`,
`COPILOT_GITHUB_TOKEN`). Le jeton de forge de Mergerie n'est **jamais** transmis. Sous `agents.copilot.identite` :
`cli` retire ces jetons de l'environnement de l'agent ; `jeton` vérifie que le compte du jeton est membre actif
de l'organisation déclarée.

## L'environnement transmis

Une liste blanche, jamais `process.env` entier :

- noms exacts : `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `TERM`, `TMPDIR`, `TMP`, `TEMP`, `SSH_AUTH_SOCK`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `http_proxy`, `https_proxy`, `HTTP_PROXY`, `HTTPS_PROXY`, `no_proxy`, `NO_PROXY`, `all_proxy`, `ALL_PROXY`, `SystemRoot`, `SYSTEMROOT`, `ComSpec`, `COMSPEC`, `PATHEXT`, `APPDATA`, `LOCALAPPDATA`, `USERPROFILE`, `HOMEDRIVE`, `HOMEPATH`, `ProgramData`, `ProgramFiles`, `WINDIR`, `GOOGLE_APPLICATION_CREDENTIALS`, `CLOUD_ML_REGION`, `JAVA_HOME`, `GOPATH`, `GOROOT`, `GOMODCACHE`, `CARGO_HOME`, `RUSTUP_HOME`, `NVM_DIR`, `NVM_BIN`, `PYENV_ROOT`, `VIRTUAL_ENV`, `CONDA_PREFIX`, `SDKMAN_DIR`, `GRADLE_USER_HOME`, `M2_HOME`, `MAVEN_HOME`, `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `DOTNET_ROOT`, `COREPACK_HOME`, `PNPM_HOME`, `BUN_INSTALL`, `DENO_DIR` ;
- préfixes communs : `LC_*`, `XDG_*` ;
- préfixes propres à Copilot : `COPILOT_*`, `GH_*`, `GITHUB_*` ;
- les variables réglées à l'écran (Réglages → Session IA, `agent_env`) et celles nommées par `MERGERIE_AGENT_ENV`.

Retirés dans tous les cas : `MERGERIE_ACCESS_TOKEN`, `COPILOT_ARGS` (réglage de Mergerie, pas de l'agent).

## Les arguments ajoutés, par saveur

Les arguments de l'utilisateur (`agent_args`, `AGENT_ARGS`) passent d'abord par le filtre du mode large (`--yolo`,
`--allow-all-tools`… retirés ; refusés sous politique). Mergerie ajoute ensuite :

| Saveur | Arguments | Mode | Note au journal |
|---|---|---|---|
| Lecture (review, exploration, question) — CLI avec `--deny-tool` | `--deny-tool write --deny-tool shell(*)` | copilot | — |
| Écriture (session de codage, correction) — CLI avec `--deny-tool` | `--deny-tool shell(git push*) --deny-tool shell(curl*) --deny-tool shell(wget*) --deny-tool shell(nc*) --deny-tool shell(ssh*) --deny-tool shell(scp*) --allow-tool write --allow-tool shell(git status*) --allow-tool shell(git --no-pager status*) --allow-tool shell(git log*) --allow-tool shell(git --no-pager log*) --allow-tool shell(git show*) --allow-tool shell(git --no-pager show*) --allow-tool shell(git diff*) --allow-tool shell(git --no-pager diff*) --allow-tool shell(git blame*) --allow-tool shell(git --no-pager blame*) --allow-tool shell(git add*) --allow-tool shell(git --no-pager add*) --allow-tool shell(git commit*) --allow-tool shell(git --no-pager commit*) --allow-tool shell(git stash*) --allow-tool shell(git --no-pager stash*) --allow-tool shell(git checkout*) --allow-tool shell(git --no-pager checkout*) --allow-tool shell(git rebase*) --allow-tool shell(git --no-pager rebase*) --allow-tool shell(git merge*) --allow-tool shell(git --no-pager merge*)` | copilot | — |
| Lecture — CLI sans `--deny-tool` (hors politique seulement ; refusé sous politique) | *(aucun)* | allege | copilot-lecture-non-restreinte |
| Écriture — CLI sans `--deny-tool` (hors politique seulement ; refusé sous politique) | *(aucun)* | copilot | copilot-ecriture-non-restreinte |

Le prompt est passé par `-p <prompt>`.

## Les sessions

Une session de codage a son propre `COPILOT_HOME` (un dossier par session sous les données de Mergerie) et se
reprend par `--continue`. Commande de reprise affichée : `COPILOT_HOME=<dossier> copilot --continue`. Si la
connexion du CLI n'y est pas visible, l'écran indique de lancer une fois `COPILOT_HOME=<dossier> copilot` puis
`/login`.
