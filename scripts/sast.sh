#!/bin/sh
# L'ANALYSE STATIQUE (SAST, retours RSSI R10) : Semgrep, règles JavaScript et Node (njsscan), gravité ERROR.
# Échoue sur toute trouvaille nouvelle. Une exception se pose sur la ligne, avec sa raison :
#   // nosemgrep: <règle> -- pourquoi
# Deux règles sont retirées en entier, faute de pouvoir être exactes : elles prennent pour un secret écrit en dur tout
# identifiant qui contient `secret` ou `password` (`coffre_obligatoire`, `passKind`…). Les vrais secrets sont
# cherchés par la détection de Mergerie elle-même (`src/core/secrets-scan.js`) et par la revue.
#   sh scripts/sast.sh            (pipx, ou semgrep installé)
set -eu
cd "$(dirname "$0")/.."
if command -v semgrep >/dev/null 2>&1; then SG=semgrep; else SG="pipx run semgrep"; fi
# shellcheck disable=SC2086
$SG scan --config p/javascript --config p/nodejsscan --severity ERROR --metrics=off --error \
  --exclude-rule ajinabraham.njsscan.generic.hardcoded_secrets.node_secret \
  --exclude-rule ajinabraham.njsscan.generic.hardcoded_secrets.node_password \
  src bin sdk scripts
