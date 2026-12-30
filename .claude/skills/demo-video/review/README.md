# Film « Review » — lancer une review et lire son rapport (français, ~3 min 25)

Sortie : `demo-review-fr.mp4` à la racine (non versionné). Tourné sur la DÉMO de Mergerie, semée à neuf : la file
« À reviewer », « Voir le diff », « Reviewer », puis la lecture — note, pastille de verdict, badges (vérification, CI,
« base ✗ · branche ✓ »), les trois zones du rapport sur !240 (prête), !241 (bloquée), !242 (base rouge, branche verte)
et !243 (à décider), les constats, les onglets, « Ouvrir le code », les gestes.

```bash
cd .claude/skills/demo-video/review
python3 synthese.py          # la voix (edge-tts) → travail/review/voix, durees.json
./relance.sh                 # la démo du film, port 4343, données dans travail/review/donnees
RAPIDE=1 node parcours.mjs   # contrôle des sélecteurs, une capture par étape (travail/review/etapes/) — puis ./relance.sh
node parcours.mjs            # le tournage
python3 montage.py           # image + voix → mp4 1080p
```

- Le parcours MODIFIE la démo (il lance une review) : `./relance.sh` avant chaque tournage.
- `relance.sh` arrête par PORT (4343), jamais par nom de processus : l'instance réelle (4319) ne doit pas être touchée.
- `narration.mjs` et `parcours.mjs` se comptent : la Nième phrase est dite pendant le Nième `dit()`. Changer une
  phrase = supprimer son clip dans `travail/review/voix/`.
- Les merge requests !240 à !243 viennent du bloc `poserDecision` de `scripts/demo-seed.js`.
