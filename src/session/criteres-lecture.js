'use strict';
/* LA LECTURE FINALE DES CRITÈRES : une session d'agent NEUVE, sans reprise, en lecture seule, qui rend un verdict par
 * critère sur la tête de chaque branche du porteur (une session, ou une merge request — lot 3). Son prompt se montre
 * avant l'envoi (`apercu`), avec une consigne complémentaire facultative de l'humain.
 *
 * ELLE NE REÇOIT QUE : la liste gelée, le diff numéroté base…tête de chaque projet, les dépôts posés sur leur tête
 * (worktrees détachés), et les noms des tests vus verts ou rouges par la dernière vérification fraîche. JAMAIS le fil de
 * la session qui a codé, son plan, ses réponses, ni le rapport de review : un lecteur qui aurait lu le raisonnement de
 * l'auteur en épouserait les erreurs. `promptLecture` ne prend d'ailleurs pas la tâche, seulement ses critères.
 *
 * Sa réponse est une donnée non fiable : le contrôle mécanique (`criteres-pur.controler`) ne fait que rétrograder. Un
 * échec (bloc absent, agent en erreur, dérive d'un worktree) laisse la session et la MR intactes : une ligne au
 * journal, et le verdict reste « absent ». Sa cause est typée (`error_kind`) : faute du lecteur ou panne. */

const db = require('../db');
const git = require('../git/git');
const diffnum = require('../git/diffnum');
const integrite = require('../git/integrite');
const copilot = require('../agent/copilot');
const agentpolicy = require('../agent/policy');
const proc = require('../core/proc');
const { ecrireSousRacine, dossierSousRacine } = require('../core/ecriture-sure');
const { nonFiable, nonceRun } = require('../core/nonfiable');
const { t } = require('../core/i18n');
const path = require('path');
const criteres = require('./criteres');
const faitsMod = require('./criteres-faits');
const pur = require('./criteres-pur');
const { poserWorktrees, retirerWorktrees } = require('./criteres-releve');

const WORK_REL = 'ai-dev-tools-internal';
const MAX_NOMS = 2000;
const agentNom = () => { try { return path.basename(String(copilot.binActuel() || '')).slice(0, 200) || null; } catch { return null; } };

/**
 * Le prompt du lecteur : les critères (enveloppés), où lire les diffs, où lire les tests. Rien d'autre.
 * @param {{ nonce:string, liste:any[], depots:{project:string, repo_id:number, dir:string}[], diffs:{project:string, diffRel:string, lignesRel:string}[], testsRel:string|null }} e
 */
function promptLecture({ nonce, liste, depots, diffs, testsRel, consigne = '' }) {
  const lignesDepots = depots.map((d, i) => `- ${d.project}${i === 0 ? ` ${t('task.crit.prompt.depot-courant')}` : ` ${t('task.crit.prompt.depot-lie', { dir: d.dir })}`}`).join('\n');
  const lignesDiffs = diffs.map((d) => `- ${d.project} : ${d.diffRel} — ${d.lignesRel}`).join('\n');
  const parties = [
    t('task.crit.prompt.lecture', { debut: pur.DEBUT_JUGEMENT(nonce), fin: pur.FIN_JUGEMENT(nonce) }),
    `${t('task.crit.prompt.depots')}\n${lignesDepots}`,
    `${t('task.crit.prompt.diffs')}\n${lignesDiffs}`,
    testsRel ? t('task.crit.prompt.fichier-tests', { fichier: testsRel }) : t('task.crit.prompt.sans-tests'),
    `${t('task.crit.prompt.liste')}\n${nonFiable('criteres', criteres.lignesCriteres(liste, depots))}`,
  ];
  // La consigne de l'humain, enveloppée : elle précise la lecture, elle ne remplace ni les règles ni la liste.
  if (String(consigne || '').trim()) parties.push(`${t('task.crit.prompt.consigne')}\n${nonFiable('consigne', String(consigne).trim().slice(0, 4000))}`);
  return parties.join('\n\n');
}

/** Le prompt de la lecture tel qu'il partira (nonce et dossiers montrés par des marques). */
function apercu(x, { consigne = '' } = {}) {
  const p = criteres.P(x);
  const s = criteres.validee(p);
  if (!s) throw criteres.erreur('pas-validee');
  const liste = criteres.criteresDe(s.id);
  const depots = criteres.tetesCourantes(p).map((h) => ({ project: h.project, repo_id: h.repo_id, dir: `<${h.project}>` }));
  const diffs = depots.map((d, i) => ({ project: d.project, diffRel: `${i ? `${d.dir}/` : ''}${WORK_REL}/diff.patch`, lignesRel: `${i ? `${d.dir}/` : ''}${WORK_REL}/diff-lignes.txt` }));
  return { prompt: promptLecture({ nonce: '…', liste, depots, diffs, testsRel: `${WORK_REL}/tests.txt`, consigne }), consigne };
}

/* La ligne citée existe-t-elle sur la tête lue ? Un fichier hors du dépôt, une ligne au-delà de la fin : non. */
async function ligneExisteSur(poses, repoId, file, line) {
  const candidats = repoId ? poses.filter((p) => p.repo.id === Number(repoId)) : poses;
  for (const p of candidats) {
    if (!p.sha) continue;
    try {
      const contenu = await git.showFile(p.clone, p.sha, file);
      if (line >= 1 && line <= contenu.split('\n').length) return true;
    } catch { /* fichier absent de ce dépôt */ }
  }
  return false;
}

/* Le fichier des tests pour le lecteur : nom et état, par projet. */
function texteTests(poses, faits) {
  const lignes = [];
  for (const p of poses) {
    const f = faits.parDepot.get(p.repo.id);
    if (!f || f.tests.statut !== 'fresh') { lignes.push(`## ${p.repo.project}\n${t('task.crit.tests.aucun')}`); continue; }
    lignes.push(`## ${p.repo.project}`);
    for (const n of f.tests.failed.slice(0, MAX_NOMS)) lignes.push(`ROUGE  ${n}`);
    for (const n of f.tests.passed.slice(0, MAX_NOMS)) lignes.push(`VERT   ${n}`);
  }
  return lignes.join('\n');
}

/** Une lecture est-elle déjà en file ou en cours pour cette liste ? */
const enCours = (setId) => !!db.prepare("SELECT 1 FROM criteria_check WHERE set_id = ? AND status IN ('queued','running') LIMIT 1").get(setId);

/**
 * La lecture finale, rangée dans `criteria_check`. Ne lève jamais, sauf un arrêt demandé (la file conclut alors).
 * @returns {Promise<number|null>} l'id de la lecture
 */
async function lire(x, onLog = () => {}, { checkId = null, consigne = '' } = {}) {
  const p = criteres.P(x);
  const s = criteres.validee(p);
  if (!s) { onLog(t('log.task.crit-lecture-sans-liste')); return null; }
  const liste = criteres.criteresDe(s.id);
  const maintenant = () => new Date().toISOString();
  let id = checkId;
  if (id) {
    db.prepare("UPDATE criteria_check SET status = 'running', started_at = ? WHERE id = ?").run(maintenant(), id);
    // La consigne rangée avec la lecture fait foi : c'est elle qu'on retrouvera à côté du verdict.
    const rangee = db.prepare('SELECT instruction FROM criteria_check WHERE id = ?').get(id);
    if (rangee && rangee.instruction) consigne = rangee.instruction;
  } else {
    id = Number(db.prepare(`INSERT INTO criteria_check (set_id, ${criteres.col(p)}, status, instruction, created_at, started_at) VALUES (?,?,'running',?,?,?)`)
      .run(s.id, p.id, nettoyerConsigne(consigne), maintenant(), maintenant()).lastInsertRowid);
  }
  let journal = '';
  const noter = (l) => { journal = `${journal}${l}\n`.slice(-8000); onLog(l); };
  const finir = (champs) => {
    const cles = Object.keys(champs);
    db.prepare(`UPDATE criteria_check SET ${cles.map((k) => `${k} = @${k}`).join(', ')}, log_excerpt = @log_excerpt, finished_at = @finished_at WHERE id = @id`)
      .run({ ...champs, log_excerpt: journal.slice(-4000), finished_at: maintenant(), id });
  };
  noter(t('log.task.crit-lecture', { n: liste.length, count: liste.length }));
  let poses = [];
  try {
    const courantes = new Map(criteres.tetesCourantes(p).map((h) => [h.target_id, h.sha]));
    poses = await poserWorktrees(p, (tg) => [courantes.get(tg.id), tg.commit_sha, `origin/${tg.branch}`, `refs/heads/${tg.branch}`], 'critlu', noter);
    const lisibles = poses.filter((p) => p.dir && p.sha);
    if (!lisibles.length) throw criteres.erreur('aucun-depot', 500);
    const heads = lisibles.map((p) => ({ repo_id: p.repo.id, branch: p.tg.branch, sha: p.sha }));
    db.prepare('UPDATE criteria_check SET heads_json = ? WHERE id = ?').run(JSON.stringify(heads), id);
    const diffs = [];
    for (const p of lisibles) {
      let diff = '';
      try { diff = await git.diffTroisPoints(p.clone, `origin/${p.base}`, p.sha, noter); } catch (e) { noter(t('log.task.crit-sans-diff', { project: p.repo.project, message: String(e.message).split('\n')[0] })); }
      dossierSousRacine(p.dir, WORK_REL);
      ecrireSousRacine(p.dir, `${WORK_REL}/diff.patch`, { contenu: diff });
      ecrireSousRacine(p.dir, `${WORK_REL}/diff-lignes.txt`, { contenu: diffnum.annoterDiff(diff) });
      diffs.push({ project: p.repo.project, diffRel: path.join(p.dir === lisibles[0].dir ? '' : p.dir, `${WORK_REL}/diff.patch`), lignesRel: path.join(p.dir === lisibles[0].dir ? '' : p.dir, `${WORK_REL}/diff-lignes.txt`) });
    }
    const faits = faitsMod.faitsPourTetes(heads);
    ecrireSousRacine(lisibles[0].dir, `${WORK_REL}/tests.txt`, { contenu: texteTests(lisibles, faits) });
    const nonce = nonceRun();
    const depots = lisibles.map((p) => ({ project: p.repo.project, repo_id: p.repo.id, dir: p.dir }));
    const prompt = promptLecture({ nonce, liste, depots, diffs, testsRel: `${WORK_REL}/tests.txt`, consigne });
    const avant = agentpolicy.integriteExigee() ? await Promise.all(lisibles.map((p) => integrite.empreindre(p.dir))) : null;
    const texte = String(await copilot.runPrompt(prompt, lisibles[0].dir, {
      kind: 'criteria-check', owner: criteres.proprietaire(p), addDirs: lisibles.slice(1).map((l) => l.dir),
    }, noter) || '');
    if (avant) {
      for (let i = 0; i < lisibles.length; i += 1) {
        const d = integrite.comparer(avant[i], await integrite.empreindre(lisibles[i].dir));
        if (d) { noter(t('log.task.crit-derive', { detail: d.join(', ') })); finir({ status: 'error', error: t('err.crit.agent-derive'), error_kind: 'drift', agent: agentNom() }); return id; }
      }
    }
    const tokens = Math.round((prompt.length + texte.length) / 4);
    const lus = pur.lireJugement(texte, nonce, liste.map((c) => c.cid));
    if (!lus) { noter(t('log.task.crit-sans-bloc')); finir({ status: 'error', error: t('err.crit.sans-bloc'), error_kind: 'unreadable', agent: agentNom(), tokens_est: tokens }); return id; }
    const ins = db.prepare(`INSERT INTO criterion_verdict (check_id, cid, reader_verdict, retained_verdict, strength, proof, reason, downgrade_reason, anchor_file, anchor_line)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    const lignesOk = new Map();
    for (const c of liste) {
      const l = lus.get(c.cid);
      if (l && l.verdict === 'held' && c.proof_mode === 'lecture') {
        const cite = pur.lireCitation(l.preuve);
        if (cite) lignesOk.set(c.cid, await ligneExisteSur(lisibles, c.repo_id, cite.file, cite.line));
      }
    }
    db.transaction(() => {
      for (const c of liste) {
        const l = lus.get(c.cid);
        const r = pur.controler(c, l, { ...faitsMod.faitsDuCritere(faits, c), ligneExiste: () => !!lignesOk.get(c.cid) });
        ins.run(id, c.cid, l ? l.verdict : 'unverifiable', r.retenu, r.force, l ? l.preuve : '', l ? l.raison : '', r.motif,
          l && l.appui ? l.appui.file : null, l && l.appui ? l.appui.line : null);
      }
    })();
    finir({ status: 'done', error: null, error_kind: null, agent: agentNom(), tokens_est: tokens });
    noter(t('log.task.crit-lecture-faite'));
    return id;
  } catch (e) {
    if (proc.isCancelled()) { finir({ status: 'stopped', error: null }); throw e; }
    noter(t('log.task.crit-lecture-echec', { message: String(e && e.message).split('\n')[0] }));
    finir({ status: 'error', error: String(e && e.message).slice(0, 1000), error_kind: 'outage' });
    return id;
  } finally {
    await retirerWorktrees(poses);
  }
}

/** Met une lecture en file (son job la reprend par `checkId`). */
/* La consigne gardée : la même que celle qui part (bornée), ou rien. */
const nettoyerConsigne = (c) => String(c || '').trim().slice(0, 4000) || null;

function mettreEnFile(x, { consigne = '' } = {}) {
  const p = criteres.P(x);
  const s = criteres.validee(p);
  if (!s) throw criteres.erreur('pas-validee');
  if (enCours(s.id)) throw criteres.erreur('lecture-en-cours');
  return Number(db.prepare(`INSERT INTO criteria_check (set_id, ${criteres.col(p)}, status, instruction, created_at) VALUES (?,?,'queued',?,?)`)
    .run(s.id, p.id, nettoyerConsigne(consigne), new Date().toISOString()).lastInsertRowid);
}

/* Lectures restées « en file » ou « en cours » après un arrêt brutal du serveur : conclues en erreur au démarrage. */
function gc() {
  return db.prepare("UPDATE criteria_check SET status = 'error', error = ?, error_kind = 'outage', finished_at = ? WHERE status IN ('queued','running')")
    .run(t('err.crit.interrompue'), new Date().toISOString()).changes;
}

module.exports = { lire, promptLecture, mettreEnFile, enCours, gc, texteTests, apercu };
