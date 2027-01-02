'use strict';
/* LES HABITUDES : LE MÊME PROBLÈME, SOUS DES TITRES DIFFÉRENTS.
 *
 * « Constats qui reviennent » compare des titres ; or l'agent rédige le sien à chaque merge request, et deux titres ne
 * sont presque jamais identiques. Ici, UN appel IA, sur clic, rapproche les constats par le sens et propose un texte de
 * règle. L'agent ne rend que des NUMÉROS, un titre et un texte : le compte des merge requests, les dépôts et les
 * fichiers sont relus en base. Un groupe sous le seuil est écarté, quoi qu'en dise l'agent.
 *
 * Le texte proposé vient d'un agent qui a lu des titres écrits par d'autres : il est montré EN ENTIER sur la carte, ne
 * fait que pré-remplir le formulaire, et rien ne s'enregistre sans un clic. */
const path = require('node:path');
const db = require('../db');
const copilot = require('../agent/copilot');
const { TASKS_DIR, ensureDir } = require('../core/paths');
const { t } = require('../core/i18n');
const { nonFiable, nonceRun, avecPreambule } = require('../core/nonfiable');
const { refermer } = require('../core/bloc');

const SEUIL = 3;            // merge requests distinctes, comme « Constats qui reviennent »
const MAX_CONSTATS = 600;   // les plus récents : au-delà, le prompt enfle sans rien apprendre
const MAX_GROUPES = 12;
const START = (nonce) => `<<<HABITUDES ${nonce}`;
const END = (nonce) => `HABITUDES ${nonce}>>>`;
const uneLigne = (x, max) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Les constats à rapprocher, un par (merge request, empreinte), du plus récent au plus ancien — sans ceux qu'un
 *  humain a rejetés : un faux positif ne fait pas une règle. */
function constats(projet = '') {
  return db.prepare(`SELECT MAX(f.id) AS id, f.mr_id, f.title, f.file, repo.project AS project
    FROM finding f JOIN mr ON mr.id = f.mr_id JOIN repo ON repo.id = mr.repo_id
    WHERE COALESCE(f.title, '') != '' AND (? = '' OR repo.project = ?)
      AND NOT EXISTS (SELECT 1 FROM finding_rejection r WHERE r.mr_id = f.mr_id AND r.fingerprint = f.fingerprint)
    GROUP BY f.mr_id, f.fingerprint ORDER BY id DESC`).all(projet, projet);
}

/* LE PROMPT EN DEUX MORCEAUX. La CONSIGNE s'ajuste avant le départ ; la SUITE, non : le format que `lire` attend, et les
   constats, en donnée balisée. Une consigne réécrite ne peut donc pas casser la lecture de la réponse. */
const MAX_CONSIGNE = 8000;
const consigneOrigine = () => t('review.habits.prompt', { seuil: SEUIL, max: MAX_GROUPES });
function suite(liste, nonce) {
  // Le numéro de MR est celui de la base : il dit seulement à l'agent quels constats viennent de la même.
  const lignes = liste.map((c, i) => `${i + 1} | MR ${c.mr_id} | ${c.project} | ${uneLigne(c.file, 160) || '-'} | ${uneLigne(c.title, 200)}`);
  return `${t('review.habits.format', { debut: START(nonce), fin: END(nonce) })}\n\n${nonFiable(t('review.habits.nf'), lignes.join('\n'))}`;
}
const prompt = (liste, nonce, consigne = null) => `${consigne || consigneOrigine()}\n\n${suite(liste, nonce)}`;

/** La consigne reçue de l'écran : NULL si c'est celle d'origine, pour que la suivante suive la langue et ses mises à jour. */
function lireConsigne(x) {
  if (x == null) return null;
  const c = String(x).replace(/\r\n/g, '\n').trim();
  if (!c) throw new Error(t('err.habits.empty-prompt'));
  if (c.length > MAX_CONSIGNE) throw new Error(t('err.habits.prompt-too-long', { max: MAX_CONSIGNE }));
  return c === consigneOrigine().trim() ? null : c;
}

/** Ce qui partira, avant de partir : la consigne (la dernière utilisée, sinon l'origine) et ce que Mergerie met autour. */
function apercu(projet = '') {
  const tous = constats(projet);
  const liste = tous.slice(0, MAX_CONSTATS);
  const derniere = db.prepare('SELECT consigne FROM habitude_run WHERE project = ? ORDER BY id DESC LIMIT 1').get(projet);
  const consigne = (derniere && derniere.consigne) || consigneOrigine();
  const reste = suite(liste, nonceRun());
  const entier = avecPreambule(`${consigne}\n\n${reste}`);
  return {
    consigne, origine: consigneOrigine(), avant: entier.slice(0, entier.indexOf(consigne)).trim(), apres: reste,
    n: liste.length, total: tous.length, tokens: copilot.countTokens(entier),
  };
}

/** Les groupes du bloc `numéros | titre | règle`, ou null sans bloc complet. Un constat ne compte que dans le premier
 *  groupe qui le cite. */
function lire(texte, nonce, liste) {
  const s = refermer(texte, 'HABITUDES', nonce);
  const debut = s.lastIndexOf(START(nonce));
  const fin = debut === -1 ? -1 : s.indexOf(END(nonce), debut);
  if (fin === -1) return null;
  const pris = new Set();
  const groupes = [];
  for (const brut of s.slice(debut + START(nonce).length, fin).split('\n')) {
    const parts = brut.split('|').map((x) => x.trim());
    if (parts.length < 3) continue;
    const nums = [...new Set((parts[0].match(/\d+/g) || []).map(Number))].filter((n) => n >= 1 && n <= liste.length && !pris.has(n));
    const title = uneLigne(parts[1], 160);
    const rule = uneLigne(parts.slice(2).join(' | '), 600);
    const membres = nums.map((n) => liste[n - 1]);
    const mrs = new Set(membres.map((c) => c.mr_id));
    if (!title || !rule || mrs.size < SEUIL) continue;
    nums.forEach((n) => pris.add(n));
    groupes.push({
      title, rule, count: mrs.size,
      projects: [...new Set(membres.map((c) => c.project))].sort(),
      files: [...new Set(membres.map((c) => c.file).filter(Boolean))].sort(),
      examples: [...new Set(membres.map((c) => uneLigne(c.title, 200)))],
    });
  }
  return groupes.sort((a, b) => b.count - a.count).slice(0, MAX_GROUPES);
}

function creer(projet = '', consigne = null) {
  return Number(db.prepare('INSERT INTO habitude_run (project, consigne, created_at) VALUES (?, ?, ?)').run(projet, consigne, new Date().toISOString()).lastInsertRowid);
}

async function chercher(runId, onLog = () => {}) {
  const run = db.prepare('SELECT * FROM habitude_run WHERE id = ?').get(Number(runId));
  if (!run) throw new Error(t('err.habits.not-found'));
  const tous = constats(run.project);
  const liste = tous.slice(0, MAX_CONSTATS);
  const nonce = nonceRun();
  const cwd = path.join(TASKS_DIR, 'habitudes');
  ensureDir(cwd);
  onLog(t('log.habits.run', { n: liste.length, total: tous.length }));
  // Lancé comme une question libre (lecture seule, aucun réglage de dépôt), compté sous son propre nom.
  const texte = await copilot.runPrompt(prompt(liste, nonce, run.consigne), cwd, { kind: 'habits', saveur: 'ask', owner: { kind: 'habitudes', id: run.id } }, onLog);
  const groupes = lire(texte, nonce, liste);
  if (!groupes) throw new Error(t('err.habits.no-block'));
  db.prepare('UPDATE habitude_run SET done_at = ?, n_findings = ?, n_total = ?, result_json = ? WHERE id = ?')
    .run(new Date().toISOString(), liste.length, tous.length, JSON.stringify(groupes), run.id);
  db.prepare('DELETE FROM habitude_run WHERE project = ? AND id < ?').run(run.project, run.id);
  return groupes;
}

/** Ce que montre la carte : la dernière recherche aboutie de cette portée, et de quoi en lancer une. */
function etat(projet = '') {
  const r = db.prepare('SELECT * FROM habitude_run WHERE project = ? AND done_at IS NOT NULL ORDER BY id DESC LIMIT 1').get(projet);
  let groups = [];
  try { groups = r ? JSON.parse(r.result_json) || [] : []; } catch { groups = []; }
  const mrs = new Set(constats(projet).map((c) => c.mr_id)).size;
  return { project: projet, enough: mrs >= SEUIL, run: r ? { at: r.done_at, n: r.n_findings, total: r.n_total, groups } : null };
}

module.exports = { SEUIL, MAX_CONSTATS, constats, prompt, apercu, lireConsigne, lire, creer, chercher, etat };
