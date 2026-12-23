'use strict';
/* VÉRIFICATION : un verdict objectif. Des vérificateurs dans un ordre, chacun lancé sur la BASE du
   périmètre puis — verte — sur sa BRANCHE, l'un après l'autre (`creerVerification`, une vérification par
   côté, mise en file : un vérificateur occupé ailleurs fait attendre, pas échouer).
   — Essais par côté : un rouge (ou une erreur) relance le même côté. Base rouge après ses essais →
     `base_cassee`, la branche de ce vérificateur n'est pas lancée. Branche rouge → `branche_cassee`.
   — Premier rouge (défaut) : le nœud s'arrête au premier vérificateur qui casse — c'est lui que le
     Diagnostic lira. `tout_derouler` les joue tous.
   — Rejoué par une boucle, il ne refait que ce qui n'est pas vert sur les commits actuels.
   L'avancement (les vérifications lancées, côté par côté) vit dans l'état interne du passage ; l'état de
   chaque côté se DÉDUIT de leurs verdicts. Le vérificateur n'a pas à couvrir les dépôts du périmètre : ceux
   qu'il ne couvre pas sont mis sur la bonne ref dans le clone local le temps du run (`positions`). */
const db = require('../../../db');
const groupes = require('../../../data/groupes');
const { t } = require('../../../core/i18n');
const { appliquerModes, creerVerification } = require('../../verifications');
const { cloneLocalDe } = require('../../plan-verif');
const ordonnanceur = require('../../ordonnanceur');
const { active, queue } = require('../../file');
const depots = require('../depots');
const { refusPerimetreAuto } = require('../../../data/execution-auto');

const ACTIVE = new Set(['queued', 'running']);
const lire = (j, d) => { try { return JSON.parse(j); } catch { return d; } };
const sigHead = (perimetre) => ((perimetre || []).every((p) => p.head_sha) ? (perimetre || []).map((p) => `${p.repo_id}:${p.head_sha}`).sort().join(',') : null);
const sigBase = (perimetre) => (perimetre || []).map((p) => `${p.repo_id}:${p.base || 'HEAD'}`).sort().join(',');

/* Les cibles d'un côté : les dépôts que le vérificateur couvre — ceux du périmètre sur la base ou la
   branche, les siens (un dépôt de tests hors périmètre) sur leur branche par défaut — et les positions. */
async function preparerCote(verifier, perimetre, quoi) {
  const couverts = groupes.couvertureVerifier(verifier.id);
  const refDe = (p) => (quoi === 'base' ? (p.base || 'HEAD') : p.head);
  const cibles = [];
  for (const p of perimetre.filter((x) => couverts.has(x.repo_id))) {
    const ref = quoi === 'base' ? `origin/${refDe(p)}` : (p.head_sha || `origin/${p.head}`);
    cibles.push({ repo_id: p.repo_id, mr_id: null, head_sha: ref, base_sha: null, branch: refDe(p), tag: null, mode: 'worktree' });
  }
  for (const repoId of couverts.keys()) {
    if (perimetre.some((p) => p.repo_id === repoId)) continue;
    if (!db.prepare('SELECT 1 FROM repo WHERE id = ?').get(repoId)) continue;
    cibles.push({ repo_id: repoId, mr_id: null, head_sha: 'origin/HEAD', base_sha: null, branch: 'HEAD', tag: null, mode: 'worktree' });
  }
  if (!cibles.length) throw new Error(t('err.plan.verifier-covers-none', { name: verifier.name }));
  const positions = [];
  for (const p of perimetre.filter((x) => !couverts.has(x.repo_id))) {
    const repo = depots.depot(p.repo_id);
    if (!repo) continue;
    positions.push({ repo_id: repo.id, project: repo.project, branch: refDe(p), tag: null, workdir: await cloneLocalDe(repo) });
  }
  return { cibles: appliquerModes(verifier, cibles), positions };
}

/* Les périmètres qu'ont déjà sortis les nœuds de ce lancement — le déclencheur (horaire, événement, ticket) d'abord,
   et tout nœud passé avant : une branche dérivée vient de l'un d'eux. Fermé par défaut, on les prend tous. */
function perimetresEnAmont(ctx) {
  if (typeof ctx.dernier !== 'function') return [];
  return ((ctx.definition && ctx.definition.noeuds) || []).flatMap((n) => {
    const fini = ctx.dernier(n.cle);
    return fini && fini.sorties && Array.isArray(fini.sorties.perimetre) ? fini.sorties.perimetre : [];
  });
}

/* L'état d'un côté, déduit des verdicts de ses vérifications. */
function etatCote(ids, essais) {
  if (!ids || !ids.length) return { etat: 'todo', essai: 1 };
  const lignes = db.prepare(`SELECT id, status, verdict, restore_error FROM verification WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  const par = new Map(lignes.map((v) => [v.id, v]));
  const dernier = par.get(ids[ids.length - 1]);
  const restore = lignes.find((v) => v.restore_error);
  if (restore) return { etat: 'restore', verification_id: restore.id, message: restore.restore_error };
  if (dernier && ACTIVE.has(dernier.status)) return { etat: dernier.status, verification_id: dernier.id };
  if (dernier && dernier.verdict === 'verified_pass') return { etat: 'pass', verification_id: dernier.id };
  const finis = ids.map((id) => par.get(id)).filter((v) => v && !ACTIVE.has(v.status));
  if (finis.length >= essais) return { etat: 'broken', verification_id: dernier ? dernier.id : null, erreur: !!(dernier && dernier.verdict === 'verify_error') };
  if (!dernier) return { etat: 'disparu' };
  return { etat: 'todo', essai: finis.length + 1 };
}

/* Où en est le nœud : attend (une vérification tourne), lance (le côté suivant), ou fini (une issue). */
function decider(etat, params) {
  const essais = Math.max(1, Math.min(3, Number(params.essais) || 2));
  const avecBase = (params.cotes || 'base_puis_branche') !== 'branche';
  const resultats = [];
  for (let i = 0; i < etat.verifs.length; i += 1) {
    const v = etat.verifs[i];
    let issue = 'vert';
    let rouge = null;
    if (avecBase) {
      const b = etatCote(v.base, essais);
      if (b.etat === 'restore') return { restore: b };
      if (b.etat === 'disparu') return { disparu: true };
      if (ACTIVE.has(b.etat)) return { attente: b };
      if (b.etat === 'todo') return { lancer: { index: i, quoi: 'base' } };
      if (b.etat === 'broken') { issue = b.erreur ? 'echec' : 'base_cassee'; rouge = b.verification_id; }
    }
    if (issue === 'vert') {
      const h = etatCote(v.head, essais);
      if (h.etat === 'restore') return { restore: h };
      if (h.etat === 'disparu') return { disparu: true };
      if (ACTIVE.has(h.etat)) return { attente: h };
      if (h.etat === 'todo') return { lancer: { index: i, quoi: 'head' } };
      if (h.etat === 'broken') { issue = h.erreur ? 'echec' : 'branche_cassee'; rouge = h.verification_id; }
    }
    resultats.push({ ...v, issue, rouge });
    if (issue !== 'vert' && !params.tout_derouler) break;
  }
  const premier = (x) => resultats.find((r) => r.issue === x);
  const fautif = premier('branche_cassee') || premier('base_cassee') || premier('echec') || null;
  return { fini: true, issue: fautif ? fautif.issue : 'vert', fautif, resultats };
}

const testsRouges = (verificationId) => {
  const v = verificationId ? db.prepare('SELECT head_run_json FROM verification WHERE id = ?').get(verificationId) : null;
  return ((lire(v && v.head_run_json, {}) || {}).failed || []).map((f) => f.test).filter(Boolean);
};

async function lancerCote(ctx, etat, params, { index, quoi }) {
  const v = etat.verifs[index];
  const verifier = db.prepare('SELECT * FROM verifier WHERE id = ?').get(v.verifier_id);
  if (!verifier) throw new Error(t('err.verify.verifier-gone'));
  const { cibles, positions } = await preparerCote(verifier, etat.perimetre, quoi);
  const { verification, job } = creerVerification({ verifier, cibles, enFile: true, automatique: !!ctx.automatique, origine: ctx.automatique ? 'automatique' : 'pipeline', positions });
  // HOME jetable demandé pour ce nœud : posé sur CE run, sans toucher au réglage du vérificateur.
  if (params.home_jetable) db.prepare('UPDATE verification SET isolated_home = 1 WHERE id = ?').run(verification.id);
  ctx.marquerObjet('verification', verification.id);
  ctx.journal(t(quoi === 'base' ? 'pl.log.verif-base' : 'pl.log.verif-branche', { nom: verifier.name, id: verification.id }));
  const verifs = etat.verifs.map((x, i) => (i === index ? { ...x, [quoi]: [...(x[quoi] || []), verification.id] } : x));
  return { etat: { ...etat, verifs }, job, verification };
}

module.exports = {
  type: 'verification',
  famille: 'operation',
  champs: [
    { cle: 'verificateurs', type: 'verificateurs', obligatoire: true },
    { cle: 'cotes', type: 'choix', choix: ['base_puis_branche', 'branche'], defaut: 'base_puis_branche' },
    { cle: 'essais', type: 'nombre', defaut: 2, min: 1, max: 3 },
    { cle: 'tout_derouler', type: 'case', defaut: false },
    { cle: 'home_jetable', type: 'case', defaut: false },
  ],
  entrees: [
    { cle: 'perimetre', type: 'perimetre', defaut: 'amont' },
    { cle: 'perimetre_tests', type: 'perimetre' },
  ],
  sorties: [
    { cle: 'verdict', type: 'verdict' }, { cle: 'casses', type: 'liste' }, { cle: 'extrait_log', type: 'texte' },
    { cle: 'perimetre', type: 'perimetre' },
  ],
  issues: [
    { cle: 'vert', sansFleche: 'fin' }, { cle: 'branche_cassee', sansFleche: 'a_toi' },
    { cle: 'base_cassee', sansFleche: 'a_toi' }, { cle: 'echec', sansFleche: 'a_toi' },
  ],
  aide: { montage: ['codage', 'verification', 'diagnostic'], avant: ['codage'], guide: 'verification' },
  ecritDehors: () => false,

  async demarrer(ctx, entrees, params) {
    // Le périmètre vérifié : celui reçu, réuni avec celui des dépôts de tests quand le nœud Tests en a écrit.
    const par = new Map();
    for (const p of [...(entrees.perimetre || []), ...(entrees.perimetre_tests || [])]) par.set(p.repo_id, p);
    const perimetre = [...par.values()];
    if (!perimetre.length) throw new Error(t('pl.err.perimetre-vide'));
    const verificateurs = (params.verificateurs || []).map((nom) => {
      const v = depots.verificateurParNom(nom);
      if (!v) throw new Error(t('pl.val.inconnu-verificateur', { valeur: String(nom) }));
      return v;
    });
    if (!verificateurs.length) throw new Error(t('pl.err.aucun-verificateur'));
    /* PARTI TOUT SEUL (horaire, événement, ticket), le nœud suit la règle de la vérification automatique : le code
       d'une merge request venue d'un fork, d'origine inconnue ou (sauf « tous les auteurs ») d'un autre auteur ne
       s'exécute pas sans un clic (`data/execution-auto.js`). Sont examinés le périmètre reçu ET ceux des nœuds passés :
       une branche DÉRIVÉE (un nœud Git ou Codage parti du code d'une MR de fork) ne désigne plus cette MR, son
       déclencheur si. Une branche sans aucune merge request est du dépôt lui-même : elle passe. Lancé à la main, le
       pipeline est la décision de l'utilisateur. */
    if (ctx.automatique) {
      const refus = await refusPerimetreAuto([perimetre, perimetresEnAmont(ctx)]);
      if (refus) throw new Error(t('pl.err.verif-auto-refusee', { iid: refus.mr.iid, project: (depots.depot(refus.mr.repo_id) || {}).project || '', raison: t(`pl.err.verif-auto-refus-${refus.raison}`) }));
    }
    // Un côté vert d'un tour précédent n'est pas rejoué tant que ses commits n'ont pas bougé.
    const avant = ctx.etatPrecedent() || {};
    const sh = sigHead(perimetre);
    const sb = sigBase(perimetre);
    const vert = (ids) => { const e = etatCote(ids, 99); return e.etat === 'pass' ? [e.verification_id] : []; };
    const verifs = verificateurs.map((v) => {
      const ancien = (avant.verifs || []).find((x) => x.verifier_id === v.id);
      return {
        verifier_id: v.id, nom: v.name,
        base: ancien && avant.sig_base === sb ? vert(ancien.base || []) : [],
        head: ancien && sh && avant.sig_head === sh ? vert(ancien.head || []) : [],
      };
    });
    let etat = { perimetre, sig_head: sh, sig_base: sb, verifs };
    const d = decider(etat, params);
    const jobs = [];
    let premier = null;
    if (d.lancer) {
      const r = await lancerCote(ctx, etat, params, d.lancer);
      etat = r.etat; jobs.push(r.job.id); premier = r.verification.id;
    }
    return { ref_kind: 'verification', ref_id: premier || (verifs[0].head[0] || verifs[0].base[0] || 0), jobs, state: etat, journal: false };
  },

  etat(passage, params) {
    const etat = passage.state;
    if (!etat || !etat.verifs) return { etat: 'a_toi', raison: t('pl.atoi.objet-disparu'), code: 'disparu', actions: ['rejouer'] };
    const d = decider(etat, params);
    const dernier = etat.verifs.flatMap((v) => [...(v.base || []), ...(v.head || [])]).pop();
    const lien = { genre: 'verification', id: (d.attente && d.attente.verification_id) || (d.fautif && d.fautif.rouge) || dernier || null };
    if (d.disparu) return { etat: 'a_toi', raison: t('pl.atoi.objet-disparu'), code: 'disparu', actions: ['rejouer'] };
    if (d.restore) return { etat: 'a_toi', raison: t('pl.atoi.restore', { message: String(d.restore.message).split('\n')[0].slice(0, 200) }), code: 'restore', lien: { genre: 'verification', id: d.restore.verification_id }, actions: ['ouvrir', 'rejouer', 'passer'] };
    if (d.attente) {
      const jobId = [...active.entries()].filter(([, a]) => a.entry.kind === 'verify' && a.entry.verificationId === d.attente.verification_id).map(([id]) => id)[0]
        || (queue.find((e) => e.kind === 'verify' && e.verificationId === d.attente.verification_id) || {}).jobId;
      return { etat: d.attente.etat === 'queued' ? 'en_file' : 'en_cours', lien, progression: { job_id: jobId || null, verification_id: d.attente.verification_id } };
    }
    if (d.lancer) return { etat: 'suite', lien };
    const rouge = d.fautif ? db.prepare('SELECT * FROM verification WHERE id = ?').get(d.fautif.rouge) : null;
    let casses = [];
    if (d.issue === 'branche_cassee') {
      // Les rouges de la branche, moins ceux que la base montrait déjà.
      const base = new Set((d.fautif.base || []).flatMap(testsRouges));
      casses = testsRouges(d.fautif.rouge).filter((x) => !base.has(x));
    } else if (d.issue === 'base_cassee') casses = testsRouges(d.fautif.rouge);
    const extrait = rouge ? String(rouge.log_excerpt || '').slice(-6000) : '';
    const verdict = {
      ok: d.issue === 'vert', verdict: d.issue, casses: casses.map((test) => ({ test })), extrait_log: extrait,
      verificateur: d.fautif ? d.fautif.nom : null, verificateur_id: d.fautif ? d.fautif.verifier_id : null, verification_id: d.fautif ? d.fautif.rouge : null,
      resultats: d.resultats.map((r) => ({ nom: r.nom, issue: r.issue })),
    };
    const sorties = { verdict, casses, extrait_log: extrait, perimetre: passage.entrees.perimetre };
    const raison = d.fautif ? t(`pl.raison.${d.issue}`, { nom: d.fautif.nom }) : null;
    return { etat: 'fini', issue: d.issue, sorties, lien, raison };
  },

  async poursuivre(ctx, passage, params) {
    const d = decider(passage.state, params);
    if (!d.lancer) return null;
    const r = await lancerCote(ctx, passage.state, params, d.lancer);
    return { ref_kind: 'verification', ref_id: r.verification.id, jobs: [r.job.id], state: r.etat, journal: false };
  },

  arreter(passage) {
    const ids = new Set((passage.state && passage.state.verifs ? passage.state.verifs : []).flatMap((v) => [...(v.base || []), ...(v.head || [])]));
    for (const [jobId, a] of [...active.entries()]) if (a.entry.kind === 'verify' && ids.has(a.entry.verificationId)) ordonnanceur.stopJob(jobId);
    for (const e of [...queue]) if (e.kind === 'verify' && ids.has(e.verificationId)) ordonnanceur.stopJob(e.jobId);
  },
  decider, etatCote, preparerCote, testsRouges,
};
