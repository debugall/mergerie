#!/usr/bin/env python3
"""La voix du film « Review » : un clip par phrase de `narration.mjs`, et la table de leurs durées.

Même voix et mêmes règles de prononciation que les films longs (`../synthese.py`, `../prononciation.py`) :
edge-tts, `fr-FR-RemyMultilingualNeural`. Un clip déjà présent n'est pas refait : pour corriger une phrase,
supprimer SON fichier (`travail/review/voix/07.m4a`) et relancer.
"""
import json
import os
import subprocess
import sys

ICI = os.path.dirname(os.path.abspath(__file__))
PARENT = os.path.dirname(ICI)
LANGUE = 'en' if os.environ.get('LANGUE') == 'en' else 'fr'
TRAVAIL = os.path.join(PARENT, 'travail', 'review-en' if LANGUE == 'en' else 'review')
VOIX = os.path.join(TRAVAIL, 'voix')
PY_EDGE = os.path.join(PARENT, 'travail', 'venv-tts', 'bin', 'python')
VOIX_EDGE = os.environ.get('VOIX', 'en-US-AndrewMultilingualNeural' if LANGUE == 'en' else 'fr-FR-RemyMultilingualNeural')
DEBIT = os.environ.get('DEBIT', '-4%')
SILENCE_FIN = 0.6

sys.path.insert(0, PARENT)
from prononciation import dire  # noqa: E402

# Ce que CE film ajoute aux règles communes, relevé à l'écoute.
PROPRES = [
    ('« ', ''), (' »', ''), ('“', ''), ('”', ''),
    ('npx mergerie demo', 'N P X, mergerie demo' if LANGUE == 'en' else 'ène pé ixe, mergerie, démo'), ('merge requests', 'merge requests'),
    # « CI » n'est jamais dit : la narration écrit « intégration continue » (le sigle était mal lu).
    ('le « i »', 'le i'), ('« i »', 'i'),
]


def prononce(texte):
    for a, b in PROPRES:
        texte = texte.replace(a, b)
    return dire(texte, LANGUE, 'edge')


def main():
    narration = json.loads(subprocess.run(
        ['node', '--input-type=module', '-e',
         "import { NARRATION } from './narration.mjs'; console.log(JSON.stringify(NARRATION));"],
        cwd=ICI, capture_output=True, text=True, check=True).stdout)
    os.makedirs(VOIX, exist_ok=True)
    manquants = [(i, t) for i, t in enumerate(narration) if not os.path.exists(os.path.join(VOIX, f'{i:02d}.m4a'))]
    if manquants:
        script = (
            'import asyncio, json, sys, edge_tts\n'
            'taches = json.load(sys.stdin)\n'
            'sem = asyncio.Semaphore(4)\n'
            'async def un(t):\n'
            '    async with sem:\n'
            '        for essai in range(4):\n'
            '            try:\n'
            f'                await edge_tts.Communicate(t["texte"], {VOIX_EDGE!r}, rate={DEBIT!r}).save(t["mp3"]); return\n'
            '            except Exception:\n'
            '                if essai == 3: raise\n'
            '                await asyncio.sleep(2 * (essai + 1))\n'
            'asyncio.run(asyncio.gather(*(un(t) for t in taches)) if False else (lambda: __import__("asyncio").gather(*(un(t) for t in taches)))())\n'
        )
        script = script.rsplit('\n', 2)[0] + '\nasync def tout():\n    await asyncio.gather(*(un(t) for t in taches))\nasyncio.run(tout())\n'
        taches = [{'texte': prononce(t), 'mp3': os.path.join(VOIX, f'{i:02d}.mp3')} for i, t in manquants]
        subprocess.run([PY_EDGE, '-c', script], input=json.dumps(taches), text=True, check=True)
        for i, t in manquants:
            mp3 = os.path.join(VOIX, f'{i:02d}.mp3')
            if os.path.getsize(mp3) < 1000:
                raise SystemExit(f'clip {i:02d} vide')
            subprocess.run(['ffmpeg', '-y', '-v', 'error', '-i', mp3, '-af', f'apad=pad_dur={SILENCE_FIN}',
                            '-ar', '44100', '-ac', '1', '-c:a', 'aac', '-b:a', '128k', os.path.join(VOIX, f'{i:02d}.m4a')], check=True)
            os.remove(mp3)
            print(f'  {i:02d} ← {prononce(t)[:70]}')
    durees = []
    for i in range(len(narration)):
        d = subprocess.run(['ffprobe', '-v', 'quiet', '-show_entries', 'format=duration', '-of', 'csv=p=0',
                            os.path.join(VOIX, f'{i:02d}.m4a')], capture_output=True, text=True).stdout
        durees.append(round(float(d.strip()), 3))
    with open(os.path.join(TRAVAIL, 'durees.json'), 'w') as f:
        json.dump(durees, f)
    print(f'{len(durees)} clips · {sum(durees)/60:.1f} min de narration')


if __name__ == '__main__':
    main()
