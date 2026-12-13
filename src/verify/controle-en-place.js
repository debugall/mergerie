'use strict';
/* TOUS LES DOSSIERS « EN PLACE » D'UN COUP, AVANT D'EN TOUCHER UN SEUL.

   Un vérificateur en place (et une chaîne de validation, qui en enchaîne plusieurs) met sur la bonne ref le clone
   de l'utilisateur, dépôt après dépôt. Contrôlés un par un, le premier dossier avec des modifications non commitées
   arrêtait tout : on le nettoyait, on relançait, et le suivant arrêtait tout à son tour — une relance par dépôt.
   Ici on les inspecte tous d'abord, avec les mêmes questions que `preparerInPlace` (checkout permis, bon dépôt,
   rien à perdre), et l'on refuse UNE fois, avec la liste complète. Rien n'a bougé quand le refus tombe : aucun
   dossier n'est déjà passé sur une autre ref.

   `inspecter` est `inspecterWorkdir` de `verifyrun.js`, passé par l'appelant : ce module ne l'importe pas, sinon
   `verifyrun` (qui s'en sert) et lui s'importeraient l'un l'autre. */
const db = require('../db');
const { t } = require('../core/i18n');

/* `entrees` : `[{ repo, workdir, checkout_allowed }]`, `workdir` nul quand le dépôt n'a pas de clone local. Rend les
   problèmes, un par dossier, dans l'ordre des entrées : `[{ project, workdir, cause, raison }]`. */
async function controler(entrees, inspecter) {
  const problemes = [];
  const vus = new Set();
  for (const e of entrees) {
    const cle = e.workdir || `#${e.repo.id}`;
    if (vus.has(cle)) continue;
    vus.add(cle);
    const project = e.repo.project;
    if (!e.workdir) { problemes.push({ project, workdir: null, cause: 'no-local-clone', raison: t('err.verify.inplace.no-local-clone') }); continue; }
    if (!e.checkout_allowed) { problemes.push({ project, workdir: e.workdir, cause: 'no-checkout', raison: t('err.verify.inplace.no-checkout') }); continue; }
    let etat;
    try { etat = await inspecter(e.repo, e.workdir); } catch (err) { etat = { ok: false, raison: err.message }; }
    if (!etat.ok) problemes.push({ project, workdir: e.workdir, cause: 'workdir', raison: etat.raison });
    else if (etat.dirty) problemes.push({ project, workdir: e.workdir, cause: 'dirty', raison: t('err.verify.inplace.dirty') });
  }
  return problemes;
}

/* Le refus. Un seul dossier : le message de toujours (« … a des modifications non commitées — vérification
   refusée »). Plusieurs : un en-tête qui dit combien, puis une ligne par dossier — tout ce qu'il y a à corriger
   avant de relancer. L'erreur porte la liste (`problemes`) pour qui veut l'afficher autrement. */
function erreur(problemes) {
  let message;
  if (problemes.length === 1) {
    const [p] = problemes;
    if (p.cause === 'dirty') message = t('err.verify.dirty', { workdir: p.workdir });
    else if (p.cause === 'no-checkout') message = t('err.verify.no-checkout', { workdir: p.workdir });
    else if (p.cause === 'no-local-clone') message = t('err.verify.no-local-clone', { project: p.project });
    else message = p.raison;
  } else {
    const lignes = problemes.map((p) => `— ${p.project}${p.workdir ? ` (${p.workdir})` : ''} : ${p.raison}`);
    message = `${t('err.verify.inplace.many', { n: problemes.length })}\n${lignes.join('\n')}`;
  }
  return Object.assign(new Error(message), { problemes });
}

// Contrôle et refuse en une fois ; rien à redire, rien ne se passe.
async function exigerPropres(entrees, inspecter) {
  const problemes = await controler(entrees, inspecter);
  if (problemes.length) throw erreur(problemes);
}

/* Les dossiers qu'une vérification EN COURS tient sur sa ref : ses cibles en place et ses positions. Un contrôle fait
   de l'extérieur (la chaîne, avant de lancer) les laisse de côté — ce qu'on y verrait est l'œuvre du run. */
function dossiersOccupes() {
  const out = new Set();
  for (const v of db.prepare("SELECT verifier_id, targets_json, positions_json FROM verification WHERE status = 'running'").all()) {
    let cibles = []; let positions = [];
    try { cibles = JSON.parse(v.targets_json || '[]'); } catch { /* illisible : rien d'occupé */ }
    try { positions = JSON.parse(v.positions_json || '[]'); } catch { /* idem */ }
    for (const p of positions) if (p.workdir) out.add(p.workdir);
    for (const c of cibles.filter((x) => x.mode === 'in_place')) {
      const l = db.prepare('SELECT workdir FROM verifier_repo WHERE verifier_id = ? AND repo_id = ?').get(v.verifier_id, c.repo_id);
      if (l && l.workdir) out.add(l.workdir);
    }
  }
  return out;
}

module.exports = { controler, erreur, exigerPropres, dossiersOccupes };
