'use strict';
/* LA CONNAISSANCE D'UN AGENT DE DOMAINE, JOINTE À UNE SESSION ORDINAIRE.
 *
 * Lancer un agent de domaine fait de la session un RUN D'AGENT : son rôle, ses outils, sa borne de tours, et ses règles
 * — pas de push automatique, donc pas de vérificateur, pas de « Planifier d'abord ». Quand on veut seulement coder
 * en sachant où regarder, on JOINT sa connaissance : la session reste ordinaire, elle reçoit en plus le document actif
 * de la carte, en fichier comme une pièce jointe (dans le dossier interne des clones, exclu de git ; hors dépôt, son
 * chemin absolu — rien n'est déposé dans le dossier de l'utilisateur), et son index dans le prompt, sous enveloppe.
 *
 * Désignée par l'UID de l'agent : la session est partageable, l'id entier désignerait autre chose chez le voisin.
 * Une session lancée AVEC un agent n'en reçoit pas de plus : le run d'un agent de domaine a déjà la sienne.
 */
const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const { t } = require('../core/i18n');
const { nonFiable } = require('../core/nonfiable');
const knowledge = require('./knowledge');

const FICHIER = 'connaissance-domaine.md';

const agentDomaine = (uid) => (uid
  ? db.prepare('SELECT * FROM agent WHERE uid = ? AND knowledge_prompt IS NOT NULL').get(String(uid)) || null
  : null);

/** La valeur reçue d'un formulaire : un uid d'agent de domaine, ou null. `actuel` est gardé tel quel (absent ici,
 *  un collègue l'a peut-être posé) ; tout autre uid inconnu est refusé. */
function lireChoix(v, actuel = null) {
  const uid = String(v || '').trim();
  if (!uid) return null;
  if (uid === actuel) return uid;
  if (!agentDomaine(uid)) {
    const e = new Error(t('err.connaissance.agent-inconnu'));
    e.status = 400;
    throw e;
  }
  return uid;
}

/** { uid, name } pour l'affichage, ou null (pas d'agent, ou absent de ce poste). */
function resume(uid) {
  const a = agentDomaine(uid);
  return a ? { uid: a.uid, name: a.name } : null;
}

/* ÉCRIRE SANS SUIVRE DE LIEN : le clone appartient au dépôt et à l'agent, qui peuvent y avoir posé un lien symbolique
   (`ai-dev-tools-internal` ou le fichier lui-même) vers ailleurs sur le poste. Le dossier réel doit rester DANS le
   clone ; l'entrée existante est retirée (le lien, pas sa cible) et le fichier créé en exclusif. */
function ecrireDansLeClone(dest, rel, contenu) {
  const cible = path.join(dest, rel);
  const parent = path.dirname(cible);
  try { if (fs.lstatSync(parent).isSymbolicLink()) throw new Error('lien'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  fs.mkdirSync(parent, { recursive: true });
  const racine = fs.realpathSync(dest);
  const dossier = fs.realpathSync(parent);
  if (dossier !== racine && !dossier.startsWith(racine + path.sep)) throw new Error('hors du clone');
  const fichier = path.join(dossier, path.basename(cible));
  fs.rmSync(fichier, { force: true });
  fs.writeFileSync(fichier, contenu, { encoding: 'utf8', flag: 'wx' });
}

/**
 * Le bloc du prompt, ou '' : la connaissance écrite pour l'agent et l'index de la carte. `dest` : la racine où
 * l'agent travaille (le fichier va dans `sousDossier`) ; sans `dest`, le document est désigné là où il est rangé.
 */
function bloc(task, { dest = null, sousDossier = '', onLog = () => {} } = {}) {
  if (!task || task.agent_id || !task.knowledge_agent_uid) return '';
  const a = agentDomaine(task.knowledge_agent_uid);
  if (!a) { onLog(t('log.connaissance.absente')); return ''; }
  const v = knowledge.versionActive(a.id);
  const contenu = v ? knowledge.contenuActif(a) : '';
  if (!String(contenu || '').trim()) { onLog(t('log.connaissance.vide', { name: a.name })); return ''; }
  let chemin = v.md_path;
  if (dest) {
    const rel = `${sousDossier ? `${sousDossier}/` : ''}${FICHIER}`;
    try { ecrireDansLeClone(dest, rel, contenu); chemin = rel; } catch { return ''; }   // jamais au prix de la passe
  }
  onLog(t('log.connaissance.jointe', { name: a.name, version: v.version }));
  let idx = '';
  try { idx = knowledge.indexFor(a); } catch { idx = ''; }
  return `\n\n${t('prompt.connaissance-jointe', { chemin })}${idx ? `\n${nonFiable('carte du domaine', idx)}` : ''}`;
}

module.exports = { lireChoix, resume, bloc, agentDomaine };
