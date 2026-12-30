# Film « Stats » — lire les graphes de l'onglet Statistiques (~5 min 10, français et anglais)

Sortie : `demo-stats-fr.mp4` / `demo-stats-en.mp4` à la racine (non versionnés). Tourné sur la DÉMO de Mergerie, semée
à neuf : les quatre sous-onglets (Vue d'ensemble, Flux, Qualité, Coût), une tuile-porte vers Reviews, « En faire une
règle » jusqu'au formulaire pré-rempli, le filtre par dépôt.

```bash
cd .claude/skills/demo-video/stats      # préfixer chaque commande de LANGUE=en pour l'anglais
python3 synthese.py          # la voix (edge-tts) → travail/stats/voix, durees.json
./relance.sh                 # la démo du film, port 4344, données dans travail/stats/donnees-<langue>
RAPIDE=1 node parcours.mjs   # contrôle des sélecteurs, une capture par étape (travail/stats/etapes/)
node parcours.mjs            # le tournage
python3 montage.py           # image + voix → mp4 1080p
```

- `relance.sh` arrête par PORT (4344), jamais par nom de processus : l'instance réelle (4319) ne doit pas être touchée.
- `narration.mjs` porte les deux langues, même compte, même ordre : la Nième phrase est dite pendant le Nième `dit()`.
  Changer une phrase = supprimer son clip dans `travail/stats/voix/` (ou `stats-en`).
- Les cartes sont retrouvées par leur TITRE (`carteDe`), dans les deux langues : un titre renommé casse le parcours.
- À l'échec, `travail/stats/echec.png` montre l'écran tel qu'il était.
- La carte « Top 5 — activité récente » est vide en démo (pas de forge) : le film ne la commente pas.
