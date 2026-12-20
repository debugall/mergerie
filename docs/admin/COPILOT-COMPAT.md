# Matrice de compatibilité du CLI Copilot

> Une ligne par version testée, écrite par `node scripts/compat-copilot.js <binaire> [--preuve ok|ko]`.
> « Preuve » : le résultat de « Tester le sandbox » (écriture permise, `curl` refusé) sur cette version.
> Sous politique, `agents.versions_min.copilot` se choisit dans cette table : la plus ancienne version
> dont le niveau est `declare` et la preuve `ok`.

| Version | `--deny-tool` | `--allow-tool` | `--allow-all-tools` | Niveau | Lecture | Écriture | Preuve | Testée le |
|---|---|---|---|---|---|---|---|---|
