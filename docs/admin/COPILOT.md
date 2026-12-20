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
| Écriture (session de codage, correction) — CLI avec `--deny-tool` | `--deny-tool shell(git push*) --deny-tool shell(curl*) --deny-tool shell(wget*) --deny-tool shell(nc*) --deny-tool shell(ssh*) --deny-tool shell(scp*) --allow-tool write --allow-tool shell(git status*) --allow-tool shell(git log*) --allow-tool shell(git show*) --allow-tool shell(git diff*) --allow-tool shell(git blame*) --allow-tool shell(git add*) --allow-tool shell(git commit*) --allow-tool shell(git stash*) --allow-tool shell(git checkout*) --allow-tool shell(git rebase*) --allow-tool shell(git merge*)` | copilot | — |
| Lecture — CLI sans `--deny-tool` (hors politique seulement ; refusé sous politique) | *(aucun)* | allege | copilot-lecture-non-restreinte |
| Écriture — CLI sans `--deny-tool` (hors politique seulement ; refusé sous politique) | *(aucun)* | copilot | copilot-ecriture-non-restreinte |

Le prompt est passé par `-p <prompt>`.

## Les sessions

Une session de codage a son propre `COPILOT_HOME` (un dossier par session sous les données de Mergerie) et se
reprend par `--continue`. Commande de reprise affichée : `COPILOT_HOME=<dossier> copilot --continue`. Si la
connexion du CLI n'y est pas visible, l'écran indique de lancer une fois `COPILOT_HOME=<dossier> copilot` puis
`/login`.
