#!/bin/sh
# Les GIF des README, à partir de la visite COURTE (`npm run record:demo -- --court`, ~50 s) :
# `docs/demo.gif` en anglais pour README.md, `docs/demo.fr.gif` en français pour README.fr.md.
# La visite longue (3 min 30) reste la vidéo de présentation ; en GIF, on n'en voyait que le début.
#
# Pourquoi un script et non une ligne de commande à retrouver : ces réglages ont été calés
# pour tenir sous ~4,5 Mo — un GIF que GitHub recharge à chaque visite de la page d'accueil
# — sans rendre l'interface illisible. Les redécouvrir à chaque régénération coûte une
# demi-heure et donne un fichier deux fois trop lourd.
#
# Deux passes, et l'ordre compte : une palette calculée SUR la vidéo (`stats_mode=diff`
# privilégie ce qui bouge d'une image à l'autre), puis l'encodage avec cette palette. Sans
# elle, un GIF 256 couleurs sur une interface à dégradés vire au marron par bandes.
#
#   npm run demo:gif                     # les deux, depuis demo-recordings/mergerie-demo-court-{en,fr}.webm
#   sh scripts/demo-gif.sh <src> <dst>   # un seul, à la main
set -eu

# Sans argument : les deux langues, chacune par un appel à ce même script.
if [ $# -eq 0 ]; then
  sh "$0" demo-recordings/mergerie-demo-court-en.webm docs/demo.gif
  sh "$0" demo-recordings/mergerie-demo-court-fr.webm docs/demo.fr.gif
  exit 0
fi
SRC="$1"
DST="${2:-docs/demo.gif}"
# 6 im/s : en dessous, le faux curseur saccade et la démo paraît cassée plutôt que rapide.
FPS="${FPS:-6}"
# 640 px : la largeur d'affichage du README. Au-delà, on paie des pixels que personne ne voit.
# PUIS 800 px, avec la visite courte : quatre fois moins d'images à payer, et à 640 px les
# libellés des boutons ne se lisaient plus. Mesuré sur 51 s, 32 couleurs : 640 → 2349 Ko,
# 800 → 3585 Ko (64 couleurs à 800 px : 5023 Ko, hors budget).
LARGE="${LARGE:-800}"
# 32 couleurs plutôt que 256. C'est le réglage qui rapporte le plus sans toucher à la
# lisibilité : l'interface est en aplats, et sur une capture de l'onglet Notes le texte reste
# aussi lisible qu'à 128. Mesuré sur la visite guidée de 163 s : 256 → hors sujet,
# 128 → 5235 Ko, 96 → 4659 Ko, 64 → 3455 Ko. La marge compte, la vidéo s'allonge à chaque
# fonctionnalité ajoutée et le budget, lui, ne bouge pas.
#
# ET ELLE S'EST ALLONGÉE : 207 s (l'onglet Agents est entré dans la visite) et un thème
# SOMBRE, qui dithere plus mal qu'un fond clair. Re-mesuré sur cette version : 64 → 6681 Ko,
# 48 → 5969 Ko, 32 → 4528 Ko, et baisser les images par seconde ne rapporte presque rien
# (5 im/s à 48 couleurs : 5926 Ko) tout en faisant saccader le curseur. C'est donc la palette
# qui a été resserrée. À 640 px de large, 32 couleurs restent lisibles — légendes comprises.
COULEURS="${COULEURS:-32}"

[ -f "$SRC" ] || { echo "Enregistrement absent : $SRC (lance d'abord « npm run record:demo -- --court »)" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg est nécessaire (brew install ffmpeg)" >&2; exit 1; }

PAL="$(dirname "$DST")/.palette-$$.png"
trap 'rm -f "$PAL"' EXIT

ffmpeg -v error -y -i "$SRC" \
  -vf "fps=$FPS,scale=$LARGE:-1:flags=lanczos,palettegen=stats_mode=diff:max_colors=$COULEURS" "$PAL"

# `diff_mode=rectangle` : seule la zone qui change est réécrite d'une image à l'autre.
ffmpeg -v error -y -i "$SRC" -i "$PAL" \
  -lavfi "fps=$FPS,scale=$LARGE:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" \
  -loop 0 "$DST"

OCTETS=$(wc -c < "$DST" | tr -d " ")
echo "✓ $DST — $((OCTETS / 1024)) Ko, $(ffprobe -v error -show_entries stream=width,height -of csv=p=0 "$DST")"
