# Film « Premier pas » — le guide du premier lancement (français, ~3 min 30)

Sortie : `demo-premier-pas-fr.mp4` à la racine (non versionné). Une instance de Mergerie vierge, et trois adresses
collées dans le champ de l'assistant de démarrage : un dépôt (→ exploration), un ticket (→ plan), une merge request
(→ review).

```bash
cd .claude/skills/demo-video/premier-pas
python3 synthese.py          # la voix (edge-tts, même voix que les films longs) → travail/premier-pas/voix, durees.json
./relance.sh                 # le plateau : Mergerie (4341), forge + Jira + git derrière http://localhost:8929
RAPIDE=1 node parcours.mjs   # contrôle des sélecteurs, une capture par étape (travail/premier-pas/etapes/) — puis ./relance.sh
node parcours.mjs            # le tournage (~3 min 30)
python3 montage.py           # image + voix → mp4 1080p
```

- **Ce qui est vrai** : le serveur Mergerie, les clics, la vérification du jeton, le clone du dépôt en HTTP, le diff,
  les sessions, le rapport.
- **Ce qui est joué** : la forge et Jira (`test/helpers/mock-gitlab.js`), servis avec le dépôt git
  (`test/helpers/git-http.js`) derrière une seule adresse ; l'agent (`agent-film.js`, lancé par le vrai chemin
  `agent_bin`), qui répond en trois secondes — un vrai agent met plus longtemps.
- **L'ordre est imposé** : dépôt, ticket, merge request. L'assistant se retire après la première review ; et chaque
  collage demande moins que le précédent, jusqu'à ne plus rien demander.
- Le plateau vit dans `/tmp/mergerie-premier-pas`. `relance.sh` arrête par PORT, jamais par nom de processus :
  l'instance réelle (4319) ne doit pas être touchée. `GIT_CLONE_SSH` y est posé à `0` : le `.env` du dépôt le
  remettrait à 1 et le clone partirait en SSH.
- `narration.mjs` et `parcours.mjs` se comptent : la Nième phrase est dite pendant le Nième `dit()`. Changer une
  phrase = supprimer son clip dans `travail/premier-pas/voix/`.
- `reperage.mjs` : joue les trois chemins sans pose et liste les boutons de chaque écran, pour retrouver un sélecteur.
