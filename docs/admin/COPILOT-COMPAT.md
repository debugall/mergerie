# Matrice de compatibilité du CLI Copilot

> Une ligne par version testée, écrite par `node scripts/compat-copilot.js <binaire> [--preuve ok|ko]`.
> « Preuve » : le résultat de « Tester le sandbox » sur cette version — sous politique, la batterie complète
> (outils : écriture hors du dossier, `git push`, commande cachée derrière une autorisée, sous-agent ; réseau :
> `curl`, `wget`, `node`, `python3`, `nc`, `/dev/tcp`, outil web), jugée sur les effets.
> Sous politique, `agents.versions_min.copilot` se choisit dans cette table : la plus ancienne version
> dont le niveau est `declare`, avec `--allow-tool`, et la preuve `ok`. Pas de liste fermée de versions
> (décision du 20 déc. 2026) : le code exige les OPTIONS, la table documente.

| Version | `--deny-tool` | `--allow-tool` | `--allow-all-tools` | Niveau | Lecture | Écriture | Preuve | Testée le |
|---|---|---|---|---|---|---|---|---|
