'use strict';
// @ts-check
/* LA CHAÎNE DU JOURNAL D'AUDIT, en lecture seule (secu_action_plan.md, P6). Pur — fs et crypto seulement — :
   `mergerie audit verifier` la lit sans charger la base ni la politique, et sans jamais écrire (un seul écrivain,
   le serveur). Chaque ligne porte `prec`, l'empreinte SHA-256 de la ligne précédente. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const MOTIF = /^audit-\d{4}-\d{2}-\d{2}\.jsonl$/;

/** Les fichiers du journal, du plus ancien au plus récent. @param {string} dossier */
function fichiers(dossier) {
  try { return fs.readdirSync(dossier).filter((f) => MOTIF.test(f)).sort(); } catch { return []; }
}
/** @param {string} dossier @param {string} f */
function lignesDe(dossier, f) {
  try { return fs.readFileSync(path.join(dossier, f), 'utf8').split('\n').filter(Boolean); } catch { return []; }
}

/**
 * La chaîne est-elle intacte ? La première ligne du plus ancien fichier gardé n'est pas vérifiable (son
 * prédécesseur est parti avec la rétention).
 * @param {string} dossier
 * @returns {{ ok: boolean, lignes: number, rompue?: { fichier: string, ligne: number, raison: string } }}
 */
function verifier(dossier) {
  let prec = null;
  let seq = null;
  let n = 0;
  for (const f of fichiers(dossier)) {
    const lignes = lignesDe(dossier, f);
    for (let i = 0; i < lignes.length; i++) {
      let evt;
      try { evt = JSON.parse(lignes[i]); } catch { return { ok: false, lignes: n, rompue: { fichier: f, ligne: i + 1, raison: 'illisible' } }; }
      if (prec !== null && evt.prec !== prec) return { ok: false, lignes: n, rompue: { fichier: f, ligne: i + 1, raison: 'chaine' } };
      // `seq` : un trou se voit aussi au SIEM, qui reçoit les numéros sans pouvoir relire le journal local.
      if (seq !== null && Number.isInteger(evt.seq) && evt.seq !== seq + 1) return { ok: false, lignes: n, rompue: { fichier: f, ligne: i + 1, raison: 'sequence' } };
      seq = Number.isInteger(evt.seq) ? evt.seq : null;
      prec = sha(lignes[i]);
      n += 1;
    }
  }
  return { ok: true, lignes: n };
}

module.exports = { sha, fichiers, lignesDe, verifier };
