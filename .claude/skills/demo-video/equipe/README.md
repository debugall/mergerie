# Film « Session d'équipe » (français, ~5 min 40)

Sortie : `demo-session-equipe-fr.mp4` à la racine (non versionné). Trois personnes — Léa, Claire, Ali — du ticket
Jira au merge, chacune sur SON instance de Mergerie.

```bash
cd .claude/skills/demo-video/equipe
python3 synthese.py          # la voix (edge-tts, même voix que les films longs) → travail/equipe/voix, durees.json
./relance.sh                 # le plateau : 3 instances (4331, 4332, 4333), fausse forge + Jira, dépôt de données commun
RAPIDE=1 node parcours.mjs   # contrôle des sélecteurs, une capture par étape (travail/equipe/etapes/) — puis ./relance.sh
node parcours.mjs            # le tournage (~6 min)
python3 montage.py           # image + voix → mp4 1080p
```

- **Ce qui est vrai** : trois serveurs Mergerie, les clics, le dépôt de données git (chaque message est commité au nom
  de son auteur), le dépôt de code, le push, les commits.
- **Ce qui est joué** : la forge et Jira (`test/helpers/mock-gitlab.js`), l'agent (`agent-film.js`, lancé par le vrai
  chemin `agent_bin`), et la synchronisation, déclenchée par l'API au lieu d'attendre son tour.
- Le plateau vit dans `/tmp/mergerie-film` : ses chemins passent à l'image (journal des jobs), d'où un nom neutre.
- `relance.sh` arrête par PORT, jamais par nom de processus : l'instance réelle (4319) ne doit pas être touchée.
- `narration.mjs` et `parcours.mjs` se comptent : la Nième phrase est dite pendant le Nième `dit()`. Changer une
  phrase = supprimer son clip dans `travail/equipe/voix/` ; en insérer une = renuméroter les suivants.
- `voir3.mjs <poste> <nom>` : une capture haute d'un poste, et la liste de ses boutons — pour retrouver un sélecteur.
