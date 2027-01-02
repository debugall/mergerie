'use strict';
/* LES PIPELINES, vus de l'extérieur : `require('../jobs/pipeline')` rend ce que les routes et le serveur
   appellent. Dedans :
   — `catalogue.js` + `noeuds/` : ce qu'est chaque nœud, et comment il se lance et se lit ;
   — `modele.js` + `valeurs.js` : le document, sa validation, les variables et les conditions ;
   — `donnees.js` : les pipelines enregistrés ; `stock.js` : ce qui est écrit d'un lancement ;
   — `moteur.js` : `avancer`, la seule fonction qui fait bouger un lancement ; `actions.js` : ce qu'on en fait ;
   — `declencheurs.js` : ce qui fait partir un pipeline tout seul ; `modeles.js` : ceux livrés par défaut ;
   — `noeuds-plugins.js` : les nœuds que déclarent les plugins actifs (`ctx.pipelines.registerNode`).
   La file de jobs ne connaît pas ce module : il s'inscrit à sa fin de job (`file.surFinDeJob`). */
const db = require('../../db');
const { surFinDeJob } = require('../file');
const { getConfig } = require('../../data/config');
const catalogue = require('./catalogue');
const modele = require('./modele');
const valeurs = require('./valeurs');
const donnees = require('./donnees');
const stock = require('./stock');
const moteur = require('./moteur');
const actions = require('./actions');
const declencheurs = require('./declencheurs');
const modeles = require('./modeles');
const sousLancements = require('./sous-lancements');
const noeudsPlugins = require('./noeuds-plugins');

moteur.brancher({ sousLancements });
/* `ctx.pipelines.finish` d'un plugin arrive ici, par `plugins/noeuds-pipeline.js` (le plugin n'importe pas le moteur). */
require('./noeuds-plugins').brancher(moteur);

/* Le crochet de fin de job : posé au chargement, pour qu'un lancement avance même si le service de fond
   (ticks, déclencheurs) n'est pas démarré — coffre verrouillé, tests. */
surFinDeJob(moteur.jobFini);

/* La rétention : un lancement terminé suit la rétention des journaux de jobs déjà réglée. Au-delà, son journal
   de pipeline est purgé ; ses passages et sa définition figée restent tant que le pipeline existe. */
function purgerJournaux(now = stock.horloge.maintenant()) {
  const jours = Number(getConfig().retention_days) || 0;
  if (jours <= 0) return 0;
  const limite = new Date(now.getTime() - jours * 86400000).toISOString();
  return db.prepare(`DELETE FROM pipeline_run_log WHERE run_id IN (SELECT id FROM pipeline_run WHERE finished_at IS NOT NULL AND finished_at < ?)`).run(limite).changes;
}

let minuterie = null;
let tickEnCours = false;
async function tick() {
  if (tickEnCours) return;
  tickEnCours = true;
  try {
    await moteur.tick();
    await declencheurs.tick();
  } catch (e) { console.error(`[pipelines] tick : ${e.message}`); } finally { tickEnCours = false; }
}
/* Démarrer le fond : les lancements non terminés sont réévalués une fois, puis un tick par minute (les
   pauses dues, ce qui change sans job, les horaires). */
function demarrer(onLog = () => {}) {
  arreter();
  declencheurs.rafraichirAbonnements();
  moteur.demarrage().catch((e) => onLog(e.message));
  try { const n = purgerJournaux(); if (n) onLog(require('../../core/i18n').t('log.pipelines.journaux-purges', { n })); } catch { /* confort */ }
  minuterie = setInterval(() => { tick(); }, 60000);
  if (minuterie.unref) minuterie.unref();
  return minuterie;
}
function arreter() {
  if (minuterie) { clearInterval(minuterie); minuterie = null; }
  declencheurs.desabonner();
}

/* Le lancement auquel appartient un objet, pour le badge « pipeline · <nom> » de sa carte. */
function origine(table, id) {
  if (!['task', 'verification', 'convergence_run'].includes(table)) return null;
  const o = db.prepare(`SELECT pipeline_run_id FROM ${table} WHERE id = ?`).get(Number(id));
  if (!o || !o.pipeline_run_id) return null;
  const r = db.prepare('SELECT id, pipeline_uid, pipeline_name FROM pipeline_run WHERE id = ?').get(o.pipeline_run_id);
  return r ? { run_id: r.id, pipeline_uid: r.pipeline_uid, nom: r.pipeline_name } : null;
}
/* Les origines de toutes les sessions nées d'un pipeline, en une requête : la liste Dev IA n'en paie qu'une. */
function originesDesSessions() {
  const par = {};
  for (const r of db.prepare(`SELECT t.id AS task_id, r.id AS run_id, r.pipeline_uid, r.pipeline_name FROM task t
    JOIN pipeline_run r ON r.id = t.pipeline_run_id WHERE t.pipeline_run_id IS NOT NULL`).all()) {
    par[r.task_id] = { run_id: r.run_id, pipeline_uid: r.pipeline_uid, nom: r.pipeline_name };
  }
  return par;
}

const suspendus = require('./suspendus');
const exportCode = require('./export-code');

module.exports = {
  catalogue, modele, valeurs, donnees, stock, moteur, actions, declencheurs, modeles, noeudsPlugins, suspendus, exportCode,
  demarrer, arreter, tick, purgerJournaux, origine, originesDesSessions,
};
