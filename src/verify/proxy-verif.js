'use strict';
// @ts-check
/* LE PROXY SORTANT D'UN RUN ISOLÉ (secu_action_plan.md, P4, point 7).
 *
 * Ni `sandbox-exec` ni l'espace réseau de `bwrap` ne savent filtrer par NOM d'hôte : la sandbox ne laisse sortir
 * que vers la boucle locale, et ce proxy — sur la boucle locale — n'accepte que les hôtes de
 * `verificateurs.reseau_autorise` (`registry.npmjs.org`, `*.interne.fr`).
 *
 * UN JETON PAR RUN : sans lui, n'importe quel processus du poste pourrait s'en servir pour sortir. Il voyage dans
 * `HTTP(S)_PROXY` (`http://run:<jeton>@127.0.0.1:<port>`), comme le comprennent npm, pip, curl, git et Maven. */
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { t } = require('../core/i18n');

const hoteAutorise = (hote, motifs) => (motifs || []).some((m) => {
  const h = String(hote || '').toLowerCase();
  const x = String(m || '').toLowerCase().trim();
  return x.startsWith('*.') ? h.endsWith(x.slice(1)) : h === x;
});

/**
 * @param {{ hotes: string[], onRefus?: (hote: string) => void }} o
 * @returns {Promise<{ port: number, jeton: string, url: string, fermer: () => Promise<void> }>}
 */
function demarrer({ hotes, onRefus = () => {} }) {
  const jeton = crypto.randomBytes(24).toString('hex');
  const attendu = `Basic ${Buffer.from(`run:${jeton}`).toString('base64')}`;
  const sockets = new Set();
  const authentifie = (req) => {
    const a = String(req.headers['proxy-authorization'] || '');
    return a.length === attendu.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(attendu));
  };
  const refuser = (hote) => { onRefus(hote); };

  const serveur = http.createServer((req, res) => {
    // Requête HTTP en clair (`GET http://hote/…`) : relayée si l'hôte est permis.
    if (!authentifie(req)) { res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="mergerie"' }); res.end(); return; }
    let cible;
    try { cible = new URL(req.url || ''); } catch { res.writeHead(400); res.end(); return; }
    if (cible.protocol !== 'http:' || !hoteAutorise(cible.hostname, hotes)) {
      refuser(cible.hostname);
      res.writeHead(403); res.end(`${t('err.verify.proxy-refus', { hote: cible.hostname })}\n`); return;
    }
    const entetes = { ...req.headers };
    delete entetes['proxy-authorization'];
    delete entetes['proxy-connection'];
    const amont = http.request({ host: cible.hostname, port: cible.port || 80, method: req.method, path: `${cible.pathname}${cible.search}`, headers: entetes }, (r) => {
      res.writeHead(r.statusCode || 502, r.headers);
      r.pipe(res);
    });
    amont.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(amont);
  });
  // HTTPS : un tunnel `CONNECT hote:443`, rien de déchiffré.
  serveur.on('connect', (req, client, tete) => {
    const [hote, portTexte] = String(req.url || '').split(':');
    if (!authentifie(req)) { client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="mergerie"\r\n\r\n'); return; }
    if (!hoteAutorise(hote, hotes)) { refuser(hote); client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const amont = net.connect(Number(portTexte) || 443, hote, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (tete && tete.length) amont.write(tete);
      amont.pipe(client);
      client.pipe(amont);
    });
    sockets.add(amont);
    amont.on('close', () => sockets.delete(amont));
    amont.on('error', () => client.destroy());
    client.on('error', () => amont.destroy());
  });
  serveur.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  return new Promise((resolve, reject) => {
    serveur.once('error', reject);
    serveur.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (serveur.address());
      resolve({
        port, jeton, url: `http://run:${jeton}@127.0.0.1:${port}`,
        fermer: () => new Promise((r) => { for (const s of sockets) s.destroy(); serveur.close(() => r()); }),
      });
    });
  });
}

module.exports = { demarrer, hoteAutorise };
