#!/bin/sh
# Remonte la démo du film « Stats » à neuf, PAR SON PORT (jamais pkill : l'instance réelle tourne sur 4319).
cd "$(dirname "$0")"
RACINE="$(cd ../../../.. && pwd)"
L="${LANGUE:-fr}"
DONNEES="$(cd ../travail && pwd)/stats/donnees-$L"
lsof -ti tcp:4344 | xargs kill 2>/dev/null
sleep 1
cd "$RACINE" || exit 1
MERGERIE_DEMO_LANG="$L" MERGERIE_DATA_DIR="$DONNEES" node scripts/demo-seed.js > /tmp/mergerie-film-stats.log 2>&1 || { tail -5 /tmp/mergerie-film-stats.log; exit 1; }
MERGERIE_DEMO=1 MERGERIE_DEMO_LANG="$L" MERGERIE_DATA_DIR="$DONNEES" COPILOT_DRY_RUN=1 PORT=4344 nohup node src/server.js >> /tmp/mergerie-film-stats.log 2>&1 &
for i in $(seq 60); do curl -s -o /dev/null http://127.0.0.1:4344/ && break; sleep 1; done
curl -s -o /dev/null -w "démo du film : http://127.0.0.1:4344 (%{http_code})\n" http://127.0.0.1:4344/
