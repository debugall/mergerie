'use strict';
/* REJOUER UNE SESSION DE CODAGE avec un autre agent ou un autre modèle : le même prompt INITIAL, les mêmes pièces
   jointes, sur le MÊME code — le commit d'où l'originale était partie (`start_sha`), pas la branche de départ
   d'aujourd'hui, qui a bougé. Les suivis ne se rejouent pas : ils répondaient au code de l'autre modèle.

   C'est une duplication (le formulaire pré-rempli, sans identifiant) avec trois différences : la branche prend
   le suffixe `-replay`, les pièces jointes de la consigne initiale sont recopiées, et chaque cible emporte le
   commit d'où repartir (`replay_sha`, ou `replays` hors dépôt). `rejeuEnCours` vit le temps de la fenêtre :
   `closeTaskModal` l'oublie, comme toute ouverture qui n'est pas un rejeu. */
let rejeuEnCours = null;   // { kind: 'code', shas: Map<repo_id, sha> } | { kind: 'local', shas: Map<chemin, sha> }

const oublierRejeu = () => { rejeuEnCours = null; };

// Une session se rejoue dès qu'une de ses unités a un point de départ connu (une première passe a tourné depuis qu'on le note).
const rejouable = (unites) => (unites || []).some((u) => u.start_sha);

/* La branche du rejeu : `<branche>-replay`, puis `-replay-2`… parmi celles que les sessions du dépôt n'occupent pas
   déjà. Un rejeu de rejeu repart du nom d'origine plutôt que d'empiler les suffixes. */
function brancheRejeu(repoId, branche) {
  const prises = new Set();
  for (const t of allTasks) {
    for (const tg of t.targets || []) if (!repoId || Number(tg.repo_id) === Number(repoId)) prises.add(tg.branch);
  }
  for (const t of localTasks || []) prises.add(t.branch);
  const racine = `${String(branche || 'session').replace(/-replay(-\d+)?$/, '')}-replay`;
  if (!prises.has(racine)) return racine;
  let n = 2;
  while (prises.has(`${racine}-${n}`)) n += 1;
  return `${racine}-${n}`;
}

/* Les pièces jointes de la CONSIGNE INITIALE (passe 0), relues et reposées comme captures du formulaire : sans elles,
   le rejeu recevrait un prompt qui cite une maquette absente. Celles des suivis restent où elles sont. */
async function recopierPiecesInitiales(scope, pieces) {
  for (const pj of (pieces || []).filter((p) => !p.followup)) {
    try {
      const r = await fetch(`/api/pieces/${scope}/${pj.id}`, { cache: 'no-store' });
      if (!r.ok) continue;
      const blob = await r.blob();
      taskNewImages.push({ name: pj.name || `piece-${pj.id}`, data: await readFileDataURL(blob) });
    } catch { /* une pièce illisible ne bloque pas le rejeu : la fenêtre montre ce qui a été recopié */ }
  }
  renderTaskPreviews();
}

// Ce que le rejeu reprend et ne reprend pas, sous le prompt : on doit savoir sur quel code et avec quoi il part.
function infoRejeu(unites, nPieces) {
  const avec = (unites || []).filter((u) => u.start_sha);
  const shas = [...new Set(avec.map((u) => String(u.start_sha).slice(0, 7)))].join(', ');
  const bouts = [tr('task.replay.info', { sha: shas })];
  const sans = (unites || []).length - avec.length;
  if (sans) bouts.push(tr('task.replay.info-sans', { n: sans, count: sans }));
  if (nPieces) bouts.push(tr('task.replay.info-pieces', { n: nPieces, count: nPieces }));
  $('#taskExistingImgs').textContent = bouts.join(' ');
}

async function rejouerTask(id) {
  await dupliquerTask(id, { rejeu: true });
}

async function rejouerLocalTask(id) {
  await dupliquerLocalTask(id, { rejeu: true });
}

// Les cibles du formulaire, chacune avec le commit d'où repartir quand c'est un rejeu.
function ciblesAvecRejeu(targets) {
  if (!rejeuEnCours || rejeuEnCours.kind !== 'code') return targets;
  return targets.map((x) => ({ ...x, replay_sha: rejeuEnCours.shas.get(Number(x.repo_id)) || undefined }));
}

// Hors dépôt : { chemin: sha } pour les dossiers choisis qui ont un point de départ.
function replaysLocaux(dirs) {
  if (!rejeuEnCours || rejeuEnCours.kind !== 'local') return undefined;
  const out = {};
  for (const p of dirs) if (rejeuEnCours.shas.get(p)) out[p] = rejeuEnCours.shas.get(p);
  return out;
}
