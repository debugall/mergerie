'use strict';
const fs = require('node:fs'); const path = require('node:path');
const P = JSON.parse(fs.readFileSync('/tmp/mergerie-film/plateau.json', 'utf8'));
const poste = (cle) => { const p = P.postes.find((x) => x.cle === cle); p.api = async (method, chemin, body) => { const r = await fetch(p.base + chemin, { method, headers: { Authorization: `Bearer ${p.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: r.status, body: j, text: t }; }; return p; };
module.exports = { P, poste };
