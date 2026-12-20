'use strict';
/* LE RELAIS DE BOUCLE LOCALE, DANS LA SANDBOX LINUX D'UN RUN ISOLÉ (secu_action_plan.md, P4, point 7).
 *
 * Lancé PAR `bwrap --unshare-net` (`isolation.js`), donc dans un espace réseau vide : aucune sortie, pas même la
 * boucle locale de l'hôte. Il rouvre la seconde, et elle seule : chaque port d'écoute de l'hôte relevé au lancement
 * (bases, Redis, `docker compose`, le proxy à jeton) est servi sur `127.0.0.1:<port>` dans la sandbox et relayé
 * vers une socket Unix que Mergerie tient de l'autre côté. Puis il lance la commande et rend son code.
 *
 *   node relais-reseau.js '[[5432, "/…/5432.sock"], …]' -- programme args…
 *
 * Exécuté hors de Mergerie : n'importe rien d'autre que Node. */
const net = require('node:net');
const { spawn } = require('node:child_process');

const sep = process.argv.indexOf('--');
const carte = JSON.parse(process.argv[2] || '[]');
const commande = process.argv.slice(sep + 1);

function lancer() {
  const p = spawn(commande[0], commande.slice(1), { stdio: 'inherit' });
  for (const s of /** @type {NodeJS.Signals[]} */ (['SIGTERM', 'SIGINT', 'SIGHUP'])) process.on(s, () => p.kill(s));
  p.on('error', (e) => { process.stderr.write(`${commande[0]} : ${e.message}\n`); process.exit(127); });
  p.on('exit', (code, signal) => process.exit(code == null ? (signal ? 128 : 1) : code));
}

let prets = 0;
if (!carte.length) lancer();
for (const [port, socket] of carte) {
  net.createServer((client) => {
    const amont = net.connect(socket);
    client.pipe(amont);
    amont.pipe(client);
    amont.on('error', () => client.destroy());
    client.on('error', () => amont.destroy());
  }).on('error', () => { if (++prets === carte.length) lancer(); })   // port déjà pris dans la sandbox : on passe
    .listen(port, '127.0.0.1', () => { if (++prets === carte.length) lancer(); });
}
