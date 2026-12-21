#!/usr/bin/env bash
# Lance les tests des plugins tiers voisins (unitaires, puis e2e contre CE Mergerie), avec un récapitulatif.
# Les plugins n'ont pas de CI : ce script EST leur filet. À lancer à la main après chaque modification d'un plugin, du SDK
# (`sdk/`, `sdk/contract.js`) ou d'une primitive du `ctx`, et avant chaque publication du SDK ou release du cœur.
#
# Usage : scripts/test-plugins.sh [--unit] [plugin ...]
#   sans nom : tous les dossiers voisins (../*, ou PLUGINS_DIR/*) qui portent un `plugin.json` — aucune liste écrite ici ;
#   --unit   : seulement `npm test` (pas les e2e).
# Prérequis : ici, `npm ci` PUIS `npx playwright install chromium` (dans cet ordre), sur un poste SANS politique de
# sécurité système — sous politique, les plugins sont coupés et leurs e2e échouent.
# Outil de développement : hors du paquet npm, il n'installe jamais rien dans Mergerie.
set -uo pipefail
RACINE="$(cd "$(dirname "$0")/.." && pwd)"
BASE="${PLUGINS_DIR:-$RACINE/..}"

UNIT_SEUL=0
if [ "${1:-}" = "--unit" ]; then UNIT_SEUL=1; shift; fi
PLUGINS=("$@")
if [ ${#PLUGINS[@]} -eq 0 ]; then
  for d in "$BASE"/*/; do
    d="${d%/}"
    [ -f "$d/plugin.json" ] && [ "$(cd "$d" && pwd)" != "$RACINE" ] && PLUGINS+=("$(basename "$d")")
  done
fi
if [ ${#PLUGINS[@]} -eq 0 ]; then echo "✗ aucun plugin trouvé dans $BASE (un dossier avec plugin.json)." >&2; exit 2; fi
echo "Plugins : ${PLUGINS[*]}"
echo "Mergerie : $RACINE"

# Certains tests « unitaires » d'un plugin pilotent eux aussi le Chromium de Mergerie : il le faut dans tous les cas.
if ! (cd "$RACINE" && node -e "process.exit(require('fs').existsSync(require('playwright').chromium.executablePath())?0:1)") 2>/dev/null; then
  echo "✗ Chromium de Playwright absent : « npm ci && npx playwright install chromium » dans $RACINE." >&2; exit 2
fi

# LES MISES DE CÔTÉ ACCEPTÉES, chacune avec son motif. Toute autre fait échouer le script : un `fail 0` avec des tests
# de côté ne prouve rien. Les raisons sont des débuts de message (`{ skip: '…' }` dans les tests du plugin).
RAISONS_ACCEPTEES=(
  "plugin voisin absent"   # un test qui a besoin d'un AUTRE plugin, absent à côté : dépend de ce qui est installé
  "openssl absent"         # le test TLS fabrique un certificat auto-signé avec openssl
)

LOGS="$(mktemp -d)"
RESUME=(); ECHECS=0
lancer() { # nom étiquette commande...
  local nom=$1 etiq=$2; shift 2
  local log="$LOGS/$nom-$etiq.tap"
  # Sortie en pipe → reporter TAP de `node --test`, dont on lit les `# SKIP <raison>`.
  "$@" 2>&1 | tee "$log"
  local code=${PIPESTATUS[0]}
  local inconnues=0 ligne raison ok r
  while IFS= read -r ligne; do
    raison="${ligne#*# SKIP}"; raison="${raison# }"
    ok=0; for r in "${RAISONS_ACCEPTEES[@]}"; do [[ "$raison" == "$r"* ]] && ok=1; done
    if [ "$ok" = 1 ]; then RESUME+=("  · $nom — $etiq : de côté, accepté — $raison")
    else RESUME+=("  ✗ $nom — $etiq : de côté SANS raison acceptée — ${raison:-(sans raison)}"); inconnues=$((inconnues + 1)); fi
  done < <(grep -E '^\s*ok [0-9]+ .*# SKIP' "$log")
  if [ "$code" -eq 0 ] && [ "$inconnues" -eq 0 ]; then RESUME+=("✓ $nom — $etiq")
  else RESUME+=("✗ $nom — $etiq"); ECHECS=$((ECHECS + 1)); fi
}

for nom in "${PLUGINS[@]}"; do
  dir="$BASE/$nom"
  if [ ! -f "$dir/plugin.json" ]; then RESUME+=("✗ $nom — introuvable ($dir)"); ECHECS=$((ECHECS + 1)); continue; fi
  echo; echo "━━ $nom"
  ( cd "$dir" && { [ -d node_modules/@mergerie/plugin-sdk ] || npm install --no-audit --no-fund >/dev/null; } ) \
    || { RESUME+=("✗ $nom — npm install"); ECHECS=$((ECHECS + 1)); continue; }
  # MERGERIE_E2E_REQUIRED : un e2e qui ne trouve pas Mergerie échoue au lieu de se mettre de côté.
  lancer "$nom" "unitaires" env MERGERIE_DIR="$RACINE" MERGERIE_E2E_REQUIRED=1 bash -c "cd '$dir' && npm test"
  # Un plugin sans script `test:e2e` (ses tests tournent sans Mergerie) n'a pas d'étape e2e.
  if [ "$UNIT_SEUL" = 0 ] && grep -q '"test:e2e"' "$dir/package.json"; then
    lancer "$nom" "e2e" env MERGERIE_DIR="$RACINE" MERGERIE_E2E_REQUIRED=1 bash -c "cd '$dir' && npm run test:e2e"
  fi
done

echo; echo "━━ Récapitulatif (journaux TAP : $LOGS)"; printf '%s\n' "${RESUME[@]}"
[ "$ECHECS" -eq 0 ]
