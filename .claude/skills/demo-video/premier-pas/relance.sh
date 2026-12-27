#!/bin/sh
# Arrête le plateau PAR SES PORTS (jamais pkill : l'instance réelle tourne sur 4319) et le remonte à neuf.
cd "$(dirname "$0")"
for p in 4341 8929; do lsof -ti "tcp:$p" | xargs -r kill 2>/dev/null; done
sleep 1
rm -f /tmp/mergerie-premier-pas.log
nohup node plateau.js > /tmp/mergerie-premier-pas.log 2>&1 &
for i in $(seq 90); do grep -q "plateau prêt" /tmp/mergerie-premier-pas.log 2>/dev/null && break; sleep 1; done
tail -1 /tmp/mergerie-premier-pas.log
