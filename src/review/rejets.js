'use strict';
/* LES CONSTATS REJETÉS À LA MAIN sur une merge request (table `finding_rejection`, tranche 35).
 *
 * « Rejeter », sur n'importe quel constat non résolu, avec une raison obligatoire. Trois effets, et rien d'autre :
 * - à la review suivante, le constat de même (empreinte, fichier) sort de la liste suivie (`ecartes`) ;
 * - la re-review, « Corriger » et chaque passe de Converger reçoivent la liste des rejets et leurs raisons
 *   (`blocPrompt`) — l'empreinte n'est que le titre normalisé, une reformulation lui échapperait, et le
 *   correcteur reçoit le rapport COMPLET : sans la consigne, il traiterait le constat quand même ;
 * - le rapport les compte, avec qui et pourquoi, et l'on peut annuler.
 * Ni la note passée ni le contrôle des constats ne sont touchés.
 */

const db = require('../db');
const { ulid } = require('../core/ulid');
const { t } = require('../core/i18n');
const identite = require('../core/identite');
const { nonFiable } = require('../core/nonfiable');

const MAX_RAISON = 4000;

function erreur(cle, status = 400) {
  const e = new Error(t(cle));
  e.status = status;
  return e;
}

/** Les rejets d'une MR, les plus récents d'abord. */
const lister = (mrId) => db.prepare('SELECT * FROM finding_rejection WHERE mr_id = ? ORDER BY created_at DESC, id DESC').all(Number(mrId));

/** Rejeter un constat : la raison est obligatoire. Le même (empreinte, fichier) rejeté deux fois : la dernière raison gagne. */
function rejeter(mrId, { fingerprint, file, title, reason } = {}) {
  const mr = db.prepare('SELECT id FROM mr WHERE id = ?').get(Number(mrId));
  if (!mr) throw erreur('err.mr-introuvable', 404);
  const fp = String(fingerprint || '').trim();
  if (!fp) throw erreur('err.rejet.constat-requis');
  const raison = String(reason || '').trim();
  if (!raison) throw erreur('err.rejet.raison-requise');
  const fichier = String(file || '').trim();
  const v = [String(title || '').trim().slice(0, 500), raison.slice(0, MAX_RAISON), identite.nom() || null, new Date().toISOString()];
  const deja = db.prepare('SELECT id FROM finding_rejection WHERE mr_id = ? AND fingerprint = ? AND file = ? ORDER BY id LIMIT 1').get(mr.id, fp, fichier);
  if (deja) {
    db.prepare('UPDATE finding_rejection SET title = ?, reason = ?, author = ?, created_at = ? WHERE id = ?').run(...v, deja.id);
    return db.prepare('SELECT * FROM finding_rejection WHERE id = ?').get(deja.id);
  }
  const id = db.prepare(`INSERT INTO finding_rejection (uid, mr_id, fingerprint, file, title, reason, author, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(ulid(), mr.id, fp, fichier, ...v).lastInsertRowid;
  return db.prepare('SELECT * FROM finding_rejection WHERE id = ?').get(id);
}

/** Annuler un rejet : le constat reviendra à la passe suivante s'il est toujours là. */
function annuler(mrId, uid) {
  const r = db.prepare('DELETE FROM finding_rejection WHERE mr_id = ? AND uid = ?').run(Number(mrId), String(uid || ''));
  if (!r.changes) throw erreur('err.rejet.introuvable', 404);
}

/** Les constats d'une passe qu'un rejet couvre : même empreinte, même fichier (un rejet sans fichier vaut partout). */
function ecartes(mrId, findings) {
  const rs = lister(mrId);
  if (!rs.length || !(findings || []).length) return [];
  const out = [];
  for (const f of findings) {
    const r = rs.find((x) => x.fingerprint === f.fingerprint && (!x.file || !f.file || x.file === f.file));
    if (r) out.push({ source: 'rejet', uid: r.uid, fingerprint: f.fingerprint, file: f.file || null, title: f.title || '', reason: r.reason, author: r.author });
  }
  return out;
}

/** La consigne des prompts (re-review, « Corriger », Converger) : '' sans rejet. Les raisons sont une donnée. */
function blocPrompt(mrId) {
  const rs = lister(mrId);
  if (!rs.length) return '';
  const lignes = rs.map((r) => `- ${r.file ? `${r.file} — ` : ''}${r.title || r.fingerprint} : ${r.reason}${r.author ? ` (${r.author})` : ''}`);
  return `${t('review.rejet.prompt-consigne')}\n\n${nonFiable(t('review.rejet.prompt-label'), lignes.join('\n'))}`;
}

module.exports = { lister, rejeter, annuler, ecartes, blocPrompt };
