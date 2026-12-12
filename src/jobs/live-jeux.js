'use strict';
/* LE MINI-JEU DU LIVE — ce que Mergerie sait déjà, rassemblé pour `live-questions.js`.
   Quatre sources, toutes locales (ni forge, ni Jira, ni IA) :
     — les cartes des workflows EN SERVICE des agents de domaine (relues : mêmes bornes que l'écran) ;
     — les fichiers relevés dans les merge requests (`mr_files`), sur toujours et sur trente jours ;
     — les flèches des pages écrites par les agents « page de notes » (la carte des services) ;
     — cinq lignes du clone autour d'une preuve retrouvée, quand le clone est là.
   Aucun nom de personne, aucun coût : l'écran se voit de loin. */
const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const workflows = require('../agent/workflows');
const git = require('../git/git');
const { getConfig } = require('../data/config');
const questions = require('./live-questions');

const JOUR_MS = 86400000;
const MAX_FICHIERS = 3000;

function cartes() {
  return db.prepare(`SELECT a.name, k.workflows_json FROM agent a
      JOIN agent_knowledge k ON k.agent_id = a.id AND k.status = 'active'
      WHERE a.knowledge_prompt IS NOT NULL AND k.workflows_json IS NOT NULL ORDER BY a.id`).all()
    .map((r) => ({ agent: r.name, carte: workflows.relire(r.workflows_json) }))
    .filter((c) => c.carte)
    .map((c) => ({ agent: c.agent, workflows: c.carte.workflows }));
}

function fichiers(depuis = null) {
  return db.prepare(`SELECT r.project AS projet, f.path, COUNT(DISTINCT f.mr_id) AS mrs
      FROM mr_files f JOIN mr m ON m.id = f.mr_id JOIN repo r ON r.id = m.repo_id
      WHERE f.gitlink = 0 ${depuis ? 'AND COALESCE(m.merged_at, m.updated_at, m.gitlab_created_at) >= ?' : ''}
      GROUP BY r.project, f.path ORDER BY mrs DESC LIMIT ${MAX_FICHIERS}`).all(...(depuis ? [depuis] : []));
}

/* Les pages des agents qui écrivent une page de notes (le documentaliste) : la racine et ses
   sous-pages. Une page de notes écrite à la main n'est pas lue — elle peut être un brouillon. */
function appels() {
  const racines = db.prepare("SELECT output_ref FROM agent WHERE output_kind = 'note_page' AND output_ref IS NOT NULL").all()
    .map((r) => Number(r.output_ref)).filter(Boolean);
  const out = [];
  for (const id of racines) {
    const pages = db.prepare('SELECT content FROM note_page WHERE id = ? OR parent_id = ?').all(id, id);
    for (const p of pages) out.push(...questions.appelsDe(p.content));
  }
  return out;
}

/* Cinq lignes autour de la ligne citée, lues dans le clone — jamais hors de lui. `null` si le
   clone manque : la question montre alors le symbole seul. */
function lecteurExtraits() {
  const cfg = getConfig();
  const dirs = new Map();
  const dirDe = (projet) => {
    if (!dirs.has(projet)) {
      let d = null;
      try {
        const repo = db.prepare('SELECT * FROM repo WHERE project = ?').get(projet);
        d = repo ? git.cloneDirFor(cfg, repo) : null;
        if (d && !fs.existsSync(d)) d = null;
      } catch { d = null; }
      dirs.set(projet, d);
    }
    return dirs.get(projet);
  };
  return (p) => {
    const dir = dirDe(p.projet);
    const norm = String(p.fichier || '');
    if (!dir || norm.startsWith('/') || norm.split('/').includes('..')) return null;
    try {
      /* Un dépôt peut contenir un lien symbolique vers n'importe où : on résout, et on ne lit
         qu'un vrai fichier resté sous le clone, de taille raisonnable. */
      const base = fs.realpathSync(dir);
      const reel = fs.realpathSync(path.join(base, norm));
      if (!reel.startsWith(base + path.sep)) return null;
      const st = fs.statSync(reel);
      if (!st.isFile() || st.size > 2 * 1024 * 1024) return null;
      const L = fs.readFileSync(reel, 'utf8').split('\n');
      if (p.ligne < 1 || p.ligne > L.length) return null;
      const premiere = Math.max(1, p.ligne - 2);
      return { premiere, lignes: L.slice(premiere - 1, premiere + 4).map((l) => l.replace(/\t/g, '  ').slice(0, 110)) };
    } catch { return null; }
  };
}

function jeux({ maintenant = Date.now(), rnd = Math.random } = {}) {
  const c = cartes();
  const liste = questions.construire({
    cartes: c,
    fichiers: fichiers(),
    recents: fichiers(new Date(maintenant - 30 * JOUR_MS).toISOString()),
    appels: appels(),
    extrait: lecteurExtraits(),
    rnd,
  });
  return { questions: liste, cartes: c.length };
}

module.exports = { jeux };
