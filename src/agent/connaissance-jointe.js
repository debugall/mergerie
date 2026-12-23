'use strict';
/* LA CONNAISSANCE D'UN AGENT DE DOMAINE, JOINTE À UNE SESSION ORDINAIRE.
 *
 * Lancer un agent de domaine fait de la session un RUN D'AGENT : son rôle, ses outils, sa borne de tours, et ses règles
 * — pas de push automatique, donc pas de vérificateur, pas de « Planifier d'abord ». Quand on veut seulement coder
 * en sachant où regarder, on JOINT sa connaissance : la session reste ordinaire, elle reçoit en plus le document actif
 * de la carte, en fichier comme une pièce jointe (dans le dossier interne des clones, exclu de git ; hors dépôt, son
 * copie rangée par Mergerie — rien n'est déposé dans le dossier de l'utilisateur), enveloppé comme donnée non fiable, et
 * son index dans le prompt, sous enveloppe.
 *
 * Désignée par l'UID de l'agent : la session est partageable, l'id entier désignerait autre chose chez le voisin.
 * Une session lancée AVEC un agent n'en reçoit pas de plus : le run d'un agent de domaine a déjà la sienne.
 */
const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const { DATA_DIR } = require('../core/paths');
const { ecrireSousRacine } = require('../core/ecriture-sure');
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
  /* Le document ENTIER est une donnée : écrit par un agent qui a lu des dépôts, parfois reçu d'un collègue. Le fichier
     joint en est donc une copie enveloppée — jamais le document rangé, que l'agent lirait comme une consigne. Hors
     dépôt, la copie va dans un dossier de Mergerie, rien n'étant déposé dans le dossier de l'utilisateur. */
  const enveloppe = nonFiable('connaissance de domaine', contenu);
  let chemin;
  try {
    if (dest) chemin = ecrireSousRacine(dest, `${sousDossier ? `${sousDossier}/` : ''}${FICHIER}`, { contenu: enveloppe });
    else {
      const racine = path.join(DATA_DIR, 'connaissance-jointe');
      fs.mkdirSync(racine, { recursive: true });
      chemin = path.join(racine, ecrireSousRacine(racine, `${a.uid}-v${v.version}.md`, { contenu: enveloppe }));
    }
  } catch { return ''; }   // jamais au prix de la passe
  onLog(t('log.connaissance.jointe', { name: a.name, version: v.version }));
  let idx = '';
  try { idx = knowledge.indexFor(a); } catch { idx = ''; }
  return `\n\n${t('prompt.connaissance-jointe', { chemin })}${idx ? `\n${nonFiable('carte du domaine', idx)}` : ''}`;
}

module.exports = { lireChoix, resume, bloc, agentDomaine };
