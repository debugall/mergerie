#!/usr/bin/env bash
# LA CAMPAGNE MANUELLE DE L'ISOLATION DES VÉRIFICATEURS (secu_action_plan.md, P4).
#
# Le runner de CI (conteneur `node:22`) bloque `bwrap`, et `sandbox-exec` n'existe que sur macOS : les épreuves de
# sandbox y sont sautées. Ce script les rejoue sur un poste réel — un Mac, PUIS un Linux — avant chaque version,
# et échoue sur tout saut qui n'est pas l'un des deux attendus :
#   — « macOS seulement ici » : la limite mémoire surveillée, sans objet sous Linux ;
#   — sur Linux, la même limite est prouvée ici, par un vrai cgroup (`systemd-run --user`).
# Sur macOS, il lance aussi `xcrun` et une JVM sous le profil, que le test e2e ne suppose pas installés.
#
# Usage : scripts/test-isolation.sh
# Prérequis : `npm ci` ; Linux : `bubblewrap` installé, espaces de noms non privilégiés permis, session systemd.
set -uo pipefail
RACINE="$(cd "$(dirname "$0")/.." && pwd)"
cd "$RACINE" || exit 2
echec=0

echo "== épreuves e2e (test/e2e-politique-isolation.test.js)"
sortie="$(node --test --test-reporter=tap test/e2e-politique-isolation.test.js 2>&1)"
code=$?
echo "$sortie" | grep -E '^# (tests|pass|fail|skipped)'
[ $code -eq 0 ] || { echo "✗ des épreuves échouent :"; echo "$sortie" | grep -E 'not ok|error:' | head -20; echec=1; }
sauts="$(echo "$sortie" | grep -E '# SKIP' || true)"
if [ -n "$sauts" ]; then
  inattendus="$(echo "$sauts" | grep -v 'macOS seulement ici' || true)"
  if [ -n "$inattendus" ]; then echo "✗ sauts inattendus — la sandbox n'a pas été éprouvée :"; echo "$inattendus"; echec=1; fi
fi

case "$(uname -s)" in
  Darwin)
    echo "== outils système sous le profil (xcrun, JVM)"
    # Un HOME jetable, comme un vrai run ; le profil passe par un fichier (le chargement de la base parle sur stdout).
    JETABLE="$(mktemp -d)"
    PROFIL_F="$(mktemp)"
    MERGERIE_DATA_DIR="$(mktemp -d)" node -e "
      const iso = require('./src/verify/isolation');
      require('fs').writeFileSync(process.argv[1], iso.profilMac(iso.contexte({ repos: [], home: process.argv[2], verifier: { name: 'campagne' } })));" "$PROFIL_F" "$JETABLE" >/dev/null
    for cmd in "xcrun --version" "java -version" "git --version"; do
      if command -v "${cmd%% *}" >/dev/null 2>&1; then
        if HOME="$JETABLE" /usr/bin/sandbox-exec -f "$PROFIL_F" $cmd >/dev/null 2>&1; then echo "✓ $cmd"; else echo "✗ $cmd échoue sous le profil"; echec=1; fi
      else
        echo "· $cmd : absent de ce poste, non éprouvé"
      fi
    done
    ;;
  Linux)
    echo "== limite mémoire par cgroup (systemd-run --user)"
    if systemd-run --user --scope --quiet /bin/true 2>/dev/null; then
      if systemd-run --user --scope --quiet -p MemoryMax=100M -p MemorySwapMax=0 -- node -e "Buffer.alloc(400*1024*1024, 1)" 2>/dev/null; then
        echo "✗ 400 Mo alloués sous MemoryMax=100M : la limite ne tient pas"; echec=1
      else echo "✓ arrêté au-delà de MemoryMax"; fi
    else
      echo "✗ pas de session utilisateur systemd : une limite exigée serait refusée sur ce poste"; echec=1
    fi
    ;;
  *) echo "✗ plateforme non prise en charge : $(uname -s)"; echec=1 ;;
esac

[ $echec -eq 0 ] && echo "✓ campagne d'isolation réussie sur $(uname -s)" || echo "✗ campagne d'isolation en échec sur $(uname -s)"
exit $echec
