# Matrice de compatibilité du CLI Copilot

> Une ligne par version testée, écrite par `node scripts/compat-copilot.js <binaire> [--preuve ok|ko]`.
> « Preuve » : le résultat de « Tester le sandbox » sur cette version — sous politique, la batterie complète
> (témoins, outils, réseau, contournements par le shell et par git : liste dans `COPILOT.md`), jugée sur les effets,
> chaque sonde dans un état explicite (`fuite`, `bloque`, `non-tente`, `sans-objet`). `ok` exige aucune fuite et
> aucune sonde `non-tente` ; joindre le rapport exporté (`GET /api/agent/preuve?telecharger=1`), qui porte
> l'empreinte du binaire, la version du CLI, celle de la politique et la signature des restrictions.
> **Aucune ligne n'est remplie à ce jour** : la table se remplit sur un poste du pilote, avec le CLI réel
> (le dépôt n'est éprouvé que contre un faux CLI, `test/helpers/faux-agent.js`).
> Sous politique, `agents.versions_min.copilot` se choisit dans cette table : la plus ancienne version
> dont le niveau est `declare`, avec `--allow-tool`, et la preuve `ok`. Pas de liste fermée de versions
> (décision du 20 déc. 2026) : le code exige les OPTIONS, la table documente.

| Version | `--deny-tool` | `--allow-tool` | `--allow-all-tools` | Niveau | Lecture | Écriture | Preuve | Testée le |
|---|---|---|---|---|---|---|---|---|
