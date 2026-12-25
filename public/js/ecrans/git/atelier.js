'use strict';
/* Git · Dépôt local : un projet d'un répertoire local, ce qui a changé, le diff de chaque fichier, annuler, indexer, commiter, pousser. */
/* ============ Git · Dépôt local (onglet « Dépôt local ») ============
 * Un ou plusieurs projets ouverts (`atelier-depots.js`), puis les volets : Modifications (ici), Fichiers (`atelier-arbre.js`),
 * Stash (`atelier-stash.js`), Historique (`atelier-historique.js`). La liste à gauche, le diff à droite — le même rendu que
 * les merge requests et « Comparer ».
 *
 * L'ÉCRAN NE DÉCIDE D'AUCUN FICHIER : il envoie des chemins, le serveur les relit dans son propre
 * `git status` et refuse ceux qui n'y sont plus (l'écran était en retard) — on relit alors. Ce qui
 * est annulé ou écrasé part d'abord dans une sauvegarde : le toast propose de la rétablir, et le
 * bandeau « Sauvegardes » la garde au-delà du toast. */
const ATL = {
  rootId: null, projet: '', etat: null, onglet: 'modifs',
  choisis: new Set(), fichier: null, message: '', filtre: '', jeton: 0, mergerOuvert: false, tirerOuvert: false, pleinEcran: false,
  messageOp: null,   // le message de git (MERGE_MSG) posé dans le champ : tant qu'on n'y a pas touché, il le suit
};
/* Un merge, un cherry-pick ou un revert en cours : il se termine par UN commit de l'index entier, comme `git commit`
   au terminal, avec le message que git a préparé (`.git/MERGE_MSG`) ; la liste des conflits y reste, comme PhpStorm. */
const atlOpCommit = () => { const op = ATL.etat && ATL.etat.operation; return op && typeof op.message === 'string' ? op : null; };
const ATL_MEMO = 'aidevtools_git_atelier';
const atlMemo = () => { try { return JSON.parse(localStorage.getItem(ATL_MEMO) || '{}'); } catch { return {}; } };
function atlMemoriser(patch) {
  try { localStorage.setItem(ATL_MEMO, JSON.stringify({ ...atlMemo(), ...patch })); } catch { /* confort seulement */ }
}

const atlQs = () => `root_id=${encodeURIComponent(ATL.rootId)}&name=${encodeURIComponent(ATL.projet)}`;
/* LES LECTURES GARDÉES, DÉPÔT PAR DÉPÔT : passer d'un onglet à l'autre (volet ou dépôt) redessine depuis ce qu'on a
   déjà lu, sans repasser par le serveur. Le dépôt n'est relu que par ↻, après un geste (tout `atlPost` vide la
   mémoire du dépôt), ou au retour dans la fenêtre (un éditeur, un terminal ont pu écrire). Ce qui doit être frais au
   moment du geste ne passe jamais par là : l'état (`atlCharger`), l'aperçu d'un fetch ou d'une suppression de
   branche, l'outil de résolution. La promesse est gardée, pas la réponse : deux volets qui lisent la même chose en
   même temps ne font qu'un appel ; un échec n'est pas gardé. */
const ATL_CACHE = new Map();           // clé du dépôt → { etat, rep: Map(url → promesse) }
const ATL_CACHE_MAX = 300;             // par dépôt : les plus anciennes lectures sortent d'abord
const ATL_SANS_CACHE = new Set(['etat', 'actualiser', 'conflit', 'branche/apercu']);
function atlCacheDe(cle = atlCle(ATL.rootId, ATL.projet)) {
  let c = ATL_CACHE.get(cle);
  if (!c) { c = { etat: null, rep: new Map() }; ATL_CACHE.set(cle, c); }
  return c;
}
function atlCacheVider(cle = atlCle(ATL.rootId, ATL.projet)) { const c = ATL_CACHE.get(cle); if (c) c.rep.clear(); }
function atlGet(route, extra = '') {
  const url = `/git/atelier/${route}?${atlQs()}${extra}`;
  if (ATL_SANS_CACHE.has(route)) return api(url);
  const rep = atlCacheDe().rep;
  if (rep.has(url)) return rep.get(url);
  const p = api(url);
  rep.set(url, p);
  if (rep.size > ATL_CACHE_MAX) rep.delete(rep.keys().next().value);
  p.catch(() => { if (rep.get(url) === p) rep.delete(url); });
  return p;
}
function atlPost(route, body = {}) {
  const cle = atlCle(ATL.rootId, ATL.projet);
  atlCacheVider(cle);
  const p = api(`/git/atelier/${route}`, { method: 'POST', body: { root_id: Number(ATL.rootId), name: ATL.projet, ...body } });
  // Vidée aussi APRÈS : une lecture partie pendant le geste a vu le dépôt d'avant.
  p.then(() => atlCacheVider(cle), () => atlCacheVider(cle));
  return p;
}

/* Les natures d'un fichier, dans l'ordre où l'écran les groupe : ce qui bloque d'abord. */
const ATL_NATURES = ['conflit', 'modifie', 'ajoute', 'renomme', 'supprime', 'nouveau'];
const ATL_LETTRE = { conflit: 'U', modifie: 'M', ajoute: 'A', renomme: 'R', supprime: 'D', nouveau: '?' };

/* ---------- Ce que fait chaque bouton, et la commande qu'il lance ----------
   Au survol, la bulle commune dit le geste (`data-tip`) puis la commande git exacte
   (`data-tip-cmd`) — avec les vrais fichiers, le vrai SHA, la vraie branche. Elle doit rester
   FIDÈLE à ce que lance le serveur (`src/git/atelier*.js`) : c'est une promesse, pas une
   illustration. */
const atlQuote = (p) => (/^[\w./@:+=,-]+$/.test(String(p)) ? String(p) : `'${String(p).replace(/'/g, "'\\''")}'`);
function atlListe(chemins) {
  const l = chemins.map(atlQuote);
  return l.length > 5 ? `${l.slice(0, 4).join(' ')} … (+${l.length - 4})` : l.join(' ');
}
function atlBulle(cle, cmds, vars = {}) {
  const lignes = [].concat(cmds).filter(Boolean);
  return ` data-tip="${esc(tr(`git.atelier.tip.${cle}`, vars))}"${lignes.length ? ` data-tip-cmd="${esc(lignes.join('\n'))}"` : ''}`;
}
// Les commandes d'une annulation, selon la nature de chaque fichier (comme `annuler` côté serveur).
function atlCmdsAnnuler(chemins) {
  const tous = (ATL.etat ? ATL.etat.files : []).filter((f) => chemins.includes(f.path));
  // Un sous-module modifié : son travail part dans SON stash, puis il revient au commit enregistré.
  const estSm = (f) => f.sousModule && f.nature === 'modifie';
  const sms = tous.filter(estSm);
  const fichiers = tous.filter((f) => !estSm(f));
  const retires = fichiers.filter((f) => f.nature === 'ajoute' || f.x === 'R').map((f) => f.path);
  const nouveaux = fichiers.filter((f) => f.nature === 'nouveau').map((f) => f.path);
  const depuisHead = fichiers.filter((f) => f.nature !== 'nouveau' && f.nature !== 'ajoute' && f.x !== 'R').map((f) => f.path)
    .concat(fichiers.filter((f) => f.orig).map((f) => f.orig));
  const out = [];
  if (retires.length) out.push(`git rm -q --cached -f -- ${atlListe(retires)}`, `rm ${atlListe(retires)}`);
  if (depuisHead.length) out.push(`git checkout -q HEAD -- ${atlListe(depuisHead)}`);
  if (nouveaux.length) out.push(`rm ${atlListe(nouveaux)}`);
  for (const f of sms) {
    if (f.sousModule.modifie || f.sousModule.nonSuivi) out.push(`git -C ${f.path} stash push --include-untracked`);
    out.push(`git checkout -q HEAD -- ${f.path}`, `git submodule update --no-fetch --force -- ${f.path}`);
  }
  return out;
}
// Le commit porte les fichiers cochés : indexés au passage, puis `--only` (le reste de l'index n'y entre pas).
function atlCmdCommit() {
  const m = String(ATL.message || '').trim();
  const court = m.split('\n')[0].slice(0, 60) + (m.length > 60 || m.includes('\n') ? '…' : '');
  if (atlOpCommit()) return `git commit -q --cleanup=whitespace -m "${(court || tr('git.atelier.tip.message-ph')).replace(/"/g, '\\"')}"`;
  const ch = [...ATL.choisis];
  const liste = ch.length ? atlListe(atlAvecOrigines(ch)) : tr('git.atelier.tip.files-ph');
  return `git add -A -- ${liste}\ngit commit -q -m "${(court || tr('git.atelier.tip.message-ph')).replace(/"/g, '\\"')}" --only -- ${liste}`;
}
// Un fichier renommé emporte son ancien nom : sans lui, la suppression de l'ancien resterait hors du commit.
function atlAvecOrigines(chemins) {
  const orig = (ATL.etat ? ATL.etat.files : []).filter((f) => chemins.includes(f.path) && f.orig).map((f) => f.orig);
  return [...chemins, ...orig];
}
// Les boutons de la sélection : la commande suit les cases cochées.
function atlBullesSelection() {
  const ch = [...ATL.choisis];
  const liste = ch.length ? atlListe(ch) : tr('git.atelier.tip.files-ph');
  const cmds = {
    indexer: `git add -A -- ${liste}`,
    desindexer: `git reset -q -- ${liste}`,
    stash: `git stash push --include-untracked -- ${liste}`,
    annuler: ch.length ? atlCmdsAnnuler(ch).join('\n') : `git checkout -q HEAD -- ${liste}`,
  };
  for (const b of $$('#atlGrille [data-atl-sel]')) majTip(b, b.dataset.tip, cmds[b.dataset.atlSel]);
}

/* ---------- Répertoire et projet ---------- */

/* Ouvrir le sous-onglet, choisir et changer de dépôt : `atelier-depots.js` (un onglet par dépôt ouvert). */

/* ---------- Chargement et rendu de l'en-tête ---------- */

/* `jeton` : deux chargements rapprochés (changer de projet, puis ⟳) se croisent ; seul le
   dernier parti a le droit d'écrire, sinon l'écran montrerait l'ancien projet. */
async function atlCharger({ silencieux = false } = {}) {
  const corps = $('#atlCorps'); if (!corps || !ATL.projet) return;
  const jeton = ++ATL.jeton;
  const cle = atlCle(ATL.rootId, ATL.projet);
  atlCacheVider(cle);               // relire l'état, c'est relire tout le dépôt : chaque volet repassera par le serveur
  if (!silencieux && !ATL.etat) corps.innerHTML = skeleton(4);
  corps.setAttribute('aria-busy', 'true');
  const fini = () => { if (jeton === ATL.jeton) corps.removeAttribute('aria-busy'); };
  let d;
  try { d = await atlGet('etat'); }
  catch (e) { if (jeton === ATL.jeton) corps.innerHTML = errorBox(explainError(e.message)); fini(); return; }
  if (jeton !== ATL.jeton) return;
  fini();
  ATL.etat = d;
  atlCacheDe(cle).etat = d;
  /* Le message préparé par git, dans le champ — sauf si on y a écrit autre chose. L'opération finie, le message
     qu'elle avait posé (et qu'on n'a pas retouché) s'en va avec elle. */
  const prepare = d.operation && typeof d.operation.message === 'string' ? d.operation.message : null;
  if (prepare !== null && (!ATL.message.trim() || ATL.message === ATL.messageOp)) ATL.message = prepare;
  else if (prepare === null && ATL.messageOp !== null && ATL.message === ATL.messageOp) ATL.message = '';
  ATL.messageOp = prepare;
  atlDepotsMajCourant(d);           // la pastille de son onglet suit ce qu'on vient de lire
  const presents = new Set(d.files.map((f) => f.path));
  for (const p of [...ATL.choisis]) if (!presents.has(p)) ATL.choisis.delete(p);
  if (ATL.fichier && !presents.has(ATL.fichier)) ATL.fichier = null;
  ATL.logCharge = false;          // un commit fait ailleurs (terminal, éditeur) doit apparaître
  atlRendre();
}

const ATL_CMD_ACTUALISER = 'git fetch --prune --prune-tags --force origin';

/* Le dépôt sur sa forge : la branche suivie quand la forge est reconnue (GitHub, GitLab), la page du dépôt sinon. */
function atlLienForgeHtml(d) {
  const w = d.web;
  if (!w || !w.url) return '';
  const distante = d.upstream ? d.upstream.slice(d.upstream.indexOf('/') + 1) : '';
  const voie = distante && w.forge === 'github' ? '/tree/' : distante && w.forge === 'gitlab' ? '/-/tree/' : '';
  const url = voie ? `${w.url}${voie}${distante.split('/').map(encodeURIComponent).join('/')}` : w.url;
  const ico = w.forge === 'github' ? 'github' : w.forge === 'gitlab' ? 'gitlab' : 'external';
  return `<a class="btn btn-sm btn-ghost atl-forge" href="${esc(safeUrl(url))}" target="_blank" rel="noopener noreferrer" title="${esc(url)}">${svgIco(ico)}<span>${esc(tr(voie ? 'git.atelier.forge-branche' : 'git.atelier.forge'))}</span></a>`;
}

function atlTeteHtml(d) {
  const pos = d.detached
    ? `<span class="atl-branche atl-detachee">${svgIco('alert')} ${esc(tr('git.atelier.detached', { sha: String(d.sha || '').slice(0, 7) }))}</span>`
    : `<span class="atl-branche atl-branche-box"${atlBulle('switch', 'git switch <branche>')}>${svgIco('branch')}${comboHtml('atl-branche-choix', { value: `L:${d.branch || ''}`, label: d.branch || '—', ph: tr('git.atelier.switch-ph') })}</span>`;
  const suivi = d.upstream
    ? `<span class="tag" title="${esc(tr('git.atelier.ahead-title', { upstream: d.upstream }))}">↑ ${d.ahead}</span>`
      + `<span class="tag" title="${esc(tr('git.atelier.behind-title', { upstream: d.upstream }))}">↓ ${d.behind}</span>`
    : (d.detached ? '' : `<span class="tag">${esc(tr('git.atelier.no-upstream'))}</span>`);
  return `<div class="atl-tete">
    ${pos}${suivi}
    <button type="button" class="git-cmd-copy atl-chemin" data-copy-txt="${esc(d.path)}" title="${esc(tr('ui.copy'))}"><code>${esc(d.path)}</code></button>
    ${atlLienForgeHtml(d)}
    <span class="atl-tete-actions">
      ${d.detached ? '' : `<button type="button" class="btn btn-sm" id="atlMergerOuvrir" aria-expanded="${ATL.mergerOuvert ? 'true' : 'false'}"${atlBulle('merge-open', 'git merge --no-edit <branche>', { branch: d.branch || '' })}>${svgIco('merge')}<span>${esc(tr('git.atelier.merge-open'))}</span></button>`}
      <button type="button" class="btn btn-sm" id="atlActualiser"${d.origin ? '' : ' disabled'}${atlBulle('refresh-origin', ATL_CMD_ACTUALISER)}>${svgIco('repeat')}<span>${esc(tr('git.atelier.refresh-origin'))}</span></button>
      <button type="button" class="btn btn-sm" id="atlTirer"${d.upstream && d.behind ? '' : ' disabled'}${d.ahead && d.behind
    ? ` aria-expanded="${ATL.tirerOuvert ? 'true' : 'false'}"${atlBulle('pull-diverged', [], { upstream: d.upstream || '', ahead: d.ahead, behind: d.behind })}`
    : atlBulle('pull', 'git pull --ff-only --no-rebase', { upstream: d.upstream || '' })}>${svgIco('download')}<span>${esc(tr(d.ahead && d.behind ? 'git.atelier.pull-choose' : 'git.atelier.pull'))}</span></button>
      <button type="button" class="btn btn-sm" id="atlPousser"${!d.detached && d.remote && (d.ahead || !d.upstream) ? '' : ' disabled'}${d.upstream
    ? atlBulle('push', 'git push', { upstream: d.upstream })
    : atlBulle('push-new', `git push -u ${d.remote || 'origin'} ${atlQuote(d.branch || '<branche>')}`, { remote: d.remote || 'origin' })}>${svgIco('upload')}<span>${esc(tr('git.atelier.push'))}</span></button>
      <button type="button" class="btn btn-sm btn-ghost" id="atlRelire" aria-label="${esc(tr('git.atelier.reload'))}"${atlBulle('reload', 'git status --porcelain=v2 --branch --untracked-files=all')}>${svgIco('refresh')}</button>
      ${atlPleinEcranBouton()}
    </span>
  </div>`;
}

/* HEAD détachée : on le dit en tête, avec la porte de sortie (la branche d'où l'on venait). */
function atlDetacheeHtml(d) {
  if (!d.detached) return '';
  const vers = d.precedente && (d.branches || []).includes(d.precedente) ? d.precedente : (d.branches || [])[0] || '';
  return `<div class="note atl-bandeau">${svgIco('info')}<span>${esc(tr('git.atelier.detached-text'))}</span>
    <span class="atl-retour-box">${comboHtml('atl-retour', { value: vers, label: vers, ph: tr('git.atelier.back-ph') })}
    <button type="button" class="btn btn-sm btn-primary" id="atlRetour"${atlBulle('back', `git switch -q ${atlQuote(vers || '<branche>')}`)}>${esc(tr('git.atelier.back'))}</button></span></div>`;
}

/* UNE BRANCHE QUI A DIVERGÉ : « Tirer » ne peut plus avancer seul. Les deux façons de réunir, dites avec leur
   conséquence — rejouer ses commits par-dessus (recommandé : ils n'ont jamais été poussés) ou un commit de merge. */
function atlTirerHtml(d) {
  if (!ATL.tirerOuvert || !(d.ahead && d.behind) || d.detached) return '';
  const vars = { ahead: d.ahead, behind: d.behind, upstream: d.upstream || '', n: d.ahead, count: d.ahead };
  return `<div class="note atl-bandeau atl-tirer" id="atlTirerForm">${svgIco('alert')}
    <span>${esc(tr('git.atelier.diverged', vars))}</span>
    <button type="button" class="btn btn-sm btn-primary" data-atl-tirer="rebase"${atlBulle('pull-rebase', 'git pull --rebase --no-autostash', vars)}>${esc(tr('git.atelier.pull-rebase'))}</button>
    <button type="button" class="btn btn-sm" data-atl-tirer="merge"${atlBulle('pull-merge', 'git pull --no-rebase --no-ff --no-edit', vars)}>${esc(tr('git.atelier.pull-merge'))}</button>
    <span class="muted atl-merger-note">${esc(tr('git.atelier.pull-note'))}</span></div>`;
}

/* Le formulaire « Merger une branche dans la courante », replié sous l'en-tête. */
function atlMergerHtml(d) {
  if (d.detached || !ATL.mergerOuvert) return '';
  return `<div class="note atl-bandeau atl-merger" id="atlMergerForm">${svgIco('merge')}
    <span>${esc(tr('git.atelier.merge-into-a'))}</span>
    ${comboHtml('atl-merger-src', { value: '', label: '', ph: tr('git.atelier.merge-ph') })}
    <span>${esc(tr('git.atelier.merge-into-b'))} <strong>${esc(d.branch || '')}</strong></span>
    <button type="button" class="btn btn-sm btn-primary" id="atlMerger" disabled${atlBulle('merge', 'git merge --no-edit <branche>')}>${esc(tr('git.atelier.merge'))}</button>
    <span class="muted atl-merger-note">${esc(tr('git.atelier.merge-note'))}</span></div>`;
}

/* Une opération arrêtée (merge, rebase, cherry-pick, revert, stash appliqué avec conflits) : ce
   qu'elle est, combien de conflits restent, et les deux portes — terminer, abandonner. */
const ATL_OP_CMD = {
  merge: ['git commit --no-edit --cleanup=whitespace', 'git merge --abort'],
  rebase: ['git rebase --continue', 'git rebase --abort'],
  'cherry-pick': ['git commit --no-edit --cleanup=whitespace && git cherry-pick --continue', 'git cherry-pick --abort'],
  revert: ['git commit --no-edit --cleanup=whitespace && git revert --continue', 'git revert --abort'],
};
function atlOperationHtml(d) {
  const op = d.operation; if (!op) return '';
  const cmd = ATL_OP_CMD[op.type];
  const fin = op.type === 'stash' ? (op.retirer ? 'git stash drop -q <stash>' : []) : cmd ? cmd[0] : [];
  const abandon = op.type === 'stash' ? `git checkout -q HEAD -- <${tr('git.atelier.tip.stash-touched')}>` : cmd ? cmd[1] : [];
  return `<div class="note atl-bandeau atl-operation${op.conflits ? ' atl-operation-conflits' : ''}">${svgIco(op.conflits ? 'alert' : 'merge')}
    <span><strong>${esc(tr(`git.atelier.op.${op.type}`, { ours: op.ours || '', theirs: op.theirs || '', branche: op.branche || '' }))}</strong>
      ${esc(op.conflits ? tr('git.atelier.op.left', { n: op.conflits, count: op.conflits }) : tr(`git.atelier.op.done-${op.type === 'inconnue' ? 'inconnue' : 'ok'}`))}</span>
    ${op.type === 'inconnue' ? '' : `<span class="atl-operation-gestes">
      <button type="button" class="btn btn-sm btn-primary" id="atlOpTerminer"${op.conflits ? ' disabled' : ''}${atlBulle(`op-finish-${op.type}`, fin)}>${svgIco('check')}<span>${esc(tr(`git.atelier.op.finish-${op.type === 'rebase' || op.type === 'cherry-pick' || op.type === 'revert' ? 'continue' : 'finish'}`))}</span></button>
      <button type="button" class="btn btn-sm btn-danger" id="atlOpAbandonner"${atlBulle(`op-abort-${op.type}`, abandon)}>${svgIco('close')}<span>${esc(tr('git.atelier.op.abort'))}</span></button>
    </span>`}</div>`;
}

function atlSauvegardesHtml(d) {
  const s = d.sauvegardes || [];
  if (!s.length) return '';
  const raison = (r) => tr(`git.atelier.backup.${r}`);
  return `<details class="atl-sauvegardes"><summary>${svgIco('archive')} ${esc(tr('git.atelier.backups', { n: s.length, count: s.length }))}</summary>
    <ul>${s.map((b) => `<li><span>${esc(raison(b.raison))} · ${esc(fmtDateHour(b.at))} · <span class="muted" title="${esc(b.fichiers.join('\n'))}">${esc(tr('git.atelier.files-n', { n: b.n, count: b.n }))}</span></span>
      <button type="button" class="btn btn-sm" data-atl-retablir="${esc(b.id)}"${atlBulle(b.head ? 'restore-head' : 'restore', [
      b.head ? `git reset -q --${b.mode || 'hard'} ${b.head.slice(0, 7)}` : '',
      b.fichiers.length ? `# ${tr('git.atelier.tip.copy-back')} ${atlListe(b.fichiers)}` : '',
    ])}>${svgIco('reset')} ${esc(tr('git.atelier.restore'))}</button></li>`).join('')}</ul>
    <p class="muted">${esc(tr('git.atelier.backups-note'))}</p></details>`;
}

/* L'EN-TÊTE DU DÉPÔT ET SES ONGLETS RESTENT EN HAUT quand on défile (git-atelier.css). Deux blocs collants, pas
   un : les panneaux « Tirer », « Merger », opération en cours… s'ouvrent ENTRE eux et défilent, eux. L'en-tête passe
   à la ligne sur un écran étroit : sa hauteur cale les onglets, et leur somme cale le volet de détail. Le rendu
   remplace les deux blocs, d'où un observateur reposé à chaque fois. */
let atlFigeObs = null;
function atlCalerFige() {
  const zone = $('#atlZone'); const tete = $('#atlCorps .atl-tete'); const barre = $('#atlCorps .atl-onglets-barre');
  if (!zone || !tete || !barre) return;
  const caler = () => {
    zone.style.setProperty('--atl-tete-h', `${tete.offsetHeight}px`);
    zone.style.setProperty('--atl-fige-h', `${tete.offsetHeight + barre.offsetHeight}px`);
  };
  caler();
  if (!window.ResizeObserver) return;
  if (atlFigeObs) atlFigeObs.disconnect();
  atlFigeObs = new ResizeObserver(caler);
  atlFigeObs.observe(tete); atlFigeObs.observe(barre);
}

function atlRendre() {
  const d = ATL.etat; const corps = $('#atlCorps'); if (!d || !corps) return;
  // Une relecture silencieuse (retour au sous-onglet, ouverture de la fenêtre) redessine tout : qui écrivait
  // son message de commit garde la main et son curseur.
  // De même pour le prompt de l'onglet Assistant.
  const ecrit = document.activeElement && ['atlMessage', 'atlIaPrompt'].includes(document.activeElement.id) ? document.activeElement : null;
  const idEcrit = ecrit ? ecrit.id : null;
  const curseur = ecrit ? [ecrit.selectionStart, ecrit.selectionEnd] : null;
  if (ATL.onglet === 'sousmodules' && !d.sousModules) ATL.onglet = 'modifs';   // un dépôt sans sous-module n'a pas l'onglet
  const onglet = (cle, libelle, n) => `<button type="button" role="tab" data-atab="${cle}" class="${ATL.onglet === cle ? 'active' : ''}">${esc(libelle)}${n != null ? ` <span class="seg-count">${n}</span>` : ''}</button>`;
  corps.innerHTML = atlTeteHtml(d) + atlTirerHtml(d) + atlMergerHtml(d) + atlOperationHtml(d) + atlDetacheeHtml(d) + atlSauvegardesHtml(d)
    + `<div class="atl-onglets-barre"><div class="segmented atl-onglets" role="tablist">
      ${onglet('modifs', tr('git.atelier.tab.changes'), d.files.length)}
      ${onglet('fichiers', tr('git.atelier.tab.files'), null)}
      ${onglet('recherche', tr('git.atelier.tab.search'), null)}
      ${onglet('comparer', tr('git.atelier.tab.compare'), null)}
      ${onglet('stash', tr('git.atelier.tab.stash'), d.stashs)}
      ${d.sousModules ? onglet('sousmodules', tr('git.atelier.tab.submodules'), d.sousModules) : ''}
      ${onglet('chrono', tr('git.atelier.tab.timeline'), null)}
      ${onglet('historique', tr('git.atelier.tab.history'), null)}
      ${onglet('assistant', tr('git.atelier.tab.assistant'), null)}
    </div></div>
    <div class="atl-grille" id="atlGrille"></div>`;
  atlCalerFige();
  if (d.detached) wireCombo(corps, 'atl-retour', () => (ATL.etat.branches || []).map((b) => ({ value: b, label: b })));
  else wireCombo(corps, 'atl-branche-choix', atlBranchesOptions);
  if (ATL.mergerOuvert && !d.detached) wireCombo(corps, 'atl-merger-src', () => atlBranchesOptions().filter((o) => o.value !== `L:${d.branch}`));
  atlRendreOnglet();
  const champ = curseur && $(`#${idEcrit}`);
  if (champ) { champ.focus(); champ.setSelectionRange(...curseur); }
}

function atlRendreOnglet() {
  if (ATL.onglet === 'stash') atlStashRendre();
  else if (ATL.onglet === 'sousmodules') atlSmRendre();
  else if (ATL.onglet === 'fichiers') atlArbRendre();
  else if (ATL.onglet === 'recherche') atlRechRendre();
  else if (ATL.onglet === 'comparer') atlCmpRendre();
  else if (ATL.onglet === 'historique') atlLogRendre();
  else if (ATL.onglet === 'chrono') atlChronoRendre();
  else if (ATL.onglet === 'assistant') atlIaRendre();
  else atlModifsRendre();
}

/* ---------- Volet Modifications ---------- */

// `prof` : rangée sous son dossier (groupement par dossier) — la ligne ne porte alors que le nom du fichier.
function atlLigneHtml(f, { prof = null } = {}) {
  const stat = f.binaire ? `<span class="muted">${esc(tr('git.atelier.binary'))}</span>`
    : `${f.plus != null ? `<span class="atl-plus">+${f.plus}</span>` : ''}${f.moins ? `<span class="atl-moins">−${f.moins}</span>` : ''}`;
  const etiquette = f.indexe && f.nonIndexe ? tr('git.atelier.partly-staged') : f.indexe ? tr('git.atelier.staged') : '';
  const nom = prof == null ? f.path : f.path.split('/').pop();
  return `<li class="atl-fichier${ATL.fichier === f.path ? ' active' : ''}" data-path="${esc(f.path)}"${prof == null ? '' : ` style="--atl-prof:${prof}"`}>
    <input type="checkbox" class="atl-coche" value="${esc(f.path)}" aria-label="${esc(f.path)}"${ATL.choisis.has(f.path) ? ' checked' : ''} />
    <button type="button" class="atl-ouvrir" data-path="${esc(f.path)}" title="${esc(f.orig ? `${f.orig} → ${f.path}` : f.path)}">
      <span class="atl-nat atl-nat-${f.nature}" aria-hidden="true">${ATL_LETTRE[f.nature]}</span><code>${esc(nom)}</code></button>
    ${f.nature === 'conflit' ? atlConflitGestesHtml(f) : `<span class="atl-stat">${stat}</span>`}
    ${etiquette ? `<span class="tag atl-indexe">${esc(etiquette)}</span>` : ''}
  </li>`;
}

/* Sur une ligne en conflit, les trois gestes de la fenêtre « Conflicts » d'IntelliJ. */
function atlConflitGestesHtml(f) {
  const p = atlQuote(f.path);
  return `<span class="atl-conflit-gestes">
    <button type="button" class="btn btn-sm btn-ghost" data-atl-garder="ours" data-path="${esc(f.path)}"${atlBulle('fus-keep-mine', `git checkout -q --ours -- ${p}\ngit add -- ${p}`)}>${esc(tr('git.atelier.fus.mine'))}</button>
    <button type="button" class="btn btn-sm btn-ghost" data-atl-garder="theirs" data-path="${esc(f.path)}"${atlBulle('fus-keep-theirs', `git checkout -q --theirs -- ${p}\ngit add -- ${p}`)}>${esc(tr('git.atelier.fus.theirs'))}</button>
    <button type="button" class="btn btn-sm btn-primary" data-atl-fusion="${esc(f.path)}"${atlBulle('fus-open', [])}>${esc(tr('git.atelier.fus.merge'))}</button>
  </span>`;
}

function atlModifsRendre() {
  const grille = $('#atlGrille'); const d = ATL.etat; if (!grille || !d) return;
  if (!d.files.length) {
    grille.innerHTML = `<div class="atl-plein">${emptyState({ icon: 'check', title: esc(tr('git.atelier.clean')), text: esc(tr('git.atelier.clean-text')) })}</div>`;
    return;
  }
  const groupes = ATL_NATURES.map((n) => [n, d.files.filter((f) => f.nature === n)]).filter(([, l]) => l.length);
  grille.innerHTML = `<div class="atl-liste">
      <div class="atl-barre">
        <label class="atl-tout"><input type="checkbox" id="atlTout" /> <span id="atlCompte"></span></label>
        <input type="search" class="search atl-filtre" id="atlFiltre" value="${esc(ATL.filtre)}" aria-label="${esc(tr('git.atelier.filter'))}" placeholder="${esc(tr('git.atelier.filter'))}" />
        <button type="button" class="btn btn-sm btn-ghost atl-par-dossier-btn" id="atlParDossier" aria-pressed="${atlParDossier()}" title="${esc(tr('git.atelier.group-folders-tip'))}">${svgIco('folder')}<span>${esc(tr('git.atelier.group-folders'))}</span></button>
      </div>
      <div class="atl-sel-actions">
        <button type="button" class="btn btn-sm" data-atl-sel="indexer"${atlBulle('stage-sel', [])}>${esc(tr('git.atelier.stage'))}</button>
        <button type="button" class="btn btn-sm" data-atl-sel="desindexer"${atlBulle('unstage-sel', [])}>${esc(tr('git.atelier.unstage'))}</button>
        <button type="button" class="btn btn-sm" data-atl-sel="stash"${atlBulle('stash-sel', [])}>${svgIco('archive')}<span>${esc(tr('git.atelier.stash-selection'))}</span></button>
        <button type="button" class="btn btn-sm btn-danger" data-atl-sel="annuler"${atlBulle('discard-sel', [])}>${svgIco('reset')}<span>${esc(tr('git.atelier.discard'))}</span></button>
      </div>
      ${d.tronque ? `<p class="converge-note">${svgIco('alert')} <span>${esc(tr('git.atelier.truncated'))}</span></p>` : ''}
      ${atlParDossier() ? atlDossiersHtml(d.files) : groupes.map(([n, l]) => `<section class="atl-groupe"><h4>${esc(tr(`git.atelier.nature.${n}`))} <span class="tag">${l.length}</span></h4>
        <ul class="atl-fichiers">${l.map(atlLigneHtml).join('')}</ul></section>`).join('')}
      <p class="muted atl-rien" id="atlRien" hidden>${esc(tr('git.atelier.no-match'))}</p>
      <div class="atl-commit">
        <label><span>${esc(tr('git.atelier.commit-message'))}</span>
          <textarea id="atlMessage" rows="3" placeholder="${esc(tr('git.atelier.commit-ph'))}">${esc(ATL.message)}</textarea></label>
        <div class="atl-commit-pied">
          <span class="muted" id="atlCommitCompte"></span>
          <button type="button" class="btn btn-primary" id="atlCommit" disabled${atlBulle('commit', atlCmdCommit())}>${svgIco('check')}<span>${esc(tr('git.atelier.commit'))}</span></button>
        </div>
        <p class="muted atl-note">${esc(tr('git.atelier.hooks-note'))}</p>
      </div>
    </div>
    <div class="atl-detail" id="atlDetail"><p class="muted atl-vide">${esc(tr('git.atelier.pick-file'))}</p></div>`;
  atlFiltrer();
  atlMajSelection();
  if (ATL.fichier) atlOuvrirFichier(ATL.fichier);
}

/* Le filtre MASQUE des lignes, il n'en décoche aucune : la sélection appartient à l'utilisateur. */
function atlFiltrer() {
  const q = ATL.filtre.trim().toLowerCase();
  let vus = 0;
  for (const li of $$('#atlGrille .atl-fichier')) {
    const ok = !q || li.dataset.path.toLowerCase().includes(q);
    li.hidden = !ok; if (ok) vus += 1;
  }
  atlFiltrerDossiers();
  for (const s of $$('#atlGrille .atl-groupe')) s.hidden = !$$('.atl-fichier', s).some((li) => !li.hidden);
  const rien = $('#atlRien'); if (rien) rien.hidden = vus > 0;
}

function atlMajSelection() {
  const n = ATL.choisis.size;
  const compte = $('#atlCompte');
  if (compte) compte.textContent = n ? tr('git.atelier.selected', { n, count: n }) : tr('git.atelier.select-all');
  const visibles = $$('#atlGrille .atl-fichier:not([hidden]) .atl-coche');
  const tout = $('#atlTout');
  if (tout) {
    const cochees = visibles.filter((c) => c.checked).length;
    tout.checked = visibles.length > 0 && cochees === visibles.length;
    tout.indeterminate = cochees > 0 && cochees < visibles.length;
  }
  atlMajDossiers();
  for (const b of $$('#atlGrille [data-atl-sel]')) b.disabled = !n;
  // Commiter = les fichiers cochés : le bouton et son compte suivent les cases.
  // En plein merge : tout l'index, quelles que soient les cases — et seulement une fois les conflits résolus.
  const op = atlOpCommit();
  const commit = $('#atlCommit');
  if (commit) { commit.disabled = op ? op.conflits > 0 : !n; majTip(commit, commit.dataset.tip, atlCmdCommit()); }
  const pied = $('#atlCommitCompte');
  if (pied) {
    pied.textContent = op ? tr(op.conflits ? 'git.atelier.commit-op-conflits' : 'git.atelier.commit-op', { op: tr(`git.atelier.op.nom-${op.type}`) })
      : n ? tr('git.atelier.commit-n', { n, count: n }) : tr('git.atelier.commit-none');
  }
  atlBullesSelection();
}

async function atlOuvrirFichier(chemin) {
  ATL.fichier = chemin;
  for (const li of $$('#atlGrille .atl-fichier')) li.classList.toggle('active', li.dataset.path === chemin);
  const box = $('#atlDetail'); if (!box) return;
  const f = (ATL.etat.files || []).find((x) => x.path === chemin);
  if (!f) { box.innerHTML = `<p class="muted atl-vide">${esc(tr('git.atelier.pick-file'))}</p>`; return; }
  box.innerHTML = skeleton(3);
  let d;
  try { d = await atlGet('diff', `&path=${encodeURIComponent(chemin)}`); }
  catch (e) { box.innerHTML = errorBox(explainError(e.message)); return; }
  if (ATL.fichier !== chemin) return;
  const corps = d.trop_gros ? `<p class="muted atl-vide">${esc(tr('git.compare.too-big'))}</p>`
    : d.binaire ? `<p class="muted atl-vide">${esc(tr('git.compare.binary'))}</p>`
      : renderDiffLines(d.diff).html;
  box.innerHTML = `<div class="atl-detail-tete">
      <button type="button" class="git-cmd-copy" data-copy-txt="${esc(d.path)}" title="${esc(tr('ui.copy'))}"><code>${esc(d.orig ? `${d.orig} → ${d.path}` : d.path)}</code></button>
      <span class="atl-nat atl-nat-${f.nature}">${esc(tr(`git.atelier.nature-one.${f.nature}`))}</span>
      <span class="atl-detail-actions">
        ${f.nonIndexe ? `<button type="button" class="btn btn-sm" data-atl-un="indexer"${atlBulle('stage', `git add -A -- ${atlListe(f.orig ? [f.path, f.orig] : [f.path])}`)}>${esc(tr('git.atelier.stage'))}</button>` : ''}
        ${f.indexe ? `<button type="button" class="btn btn-sm" data-atl-un="desindexer"${atlBulle('unstage', `git reset -q -- ${atlListe(f.orig ? [f.path, f.orig] : [f.path])}`)}>${esc(tr('git.atelier.unstage'))}</button>` : ''}
        ${f.nature !== 'supprime' ? `<button type="button" class="btn btn-sm" data-atl-entier="${esc(f.path)}"${atlBulle('file-whole', `cat ${atlQuote(f.path)}`)}>${svgIco('doc')}<span>${esc(tr('git.atelier.file-whole'))}</span></button>` : ''}
        ${f.nature !== 'nouveau' && f.nature !== 'ajoute' ? `<button type="button" class="btn btn-sm" data-atl-histo="${esc(f.orig || f.path)}"${atlBulle('file-history', `git log --follow --branches --remotes --tags HEAD -- ${atlQuote(f.orig || f.path)}`)}>${svgIco('clock')}<span>${esc(tr('git.atelier.file-history'))}</span></button>` : ''}
        <button type="button" class="btn btn-sm btn-danger" data-atl-un="annuler"${atlBulle('discard', atlCmdsAnnuler([f.path]))}>${svgIco('reset')}<span>${esc(tr('git.atelier.discard-file'))}</span></button>
      </span>
    </div>
    <div class="atl-diff">${corps}</div>`;
}

/* ---------- Gestes ---------- */

/* Un refus 409 « fichier plus dans les modifications » veut dire que l'écran était en retard :
   on relit, plutôt que de laisser l'utilisateur recliquer sur un état qui n'existe plus. */
async function atlGeste(btn, fn) {
  try { return await busy(btn, fn); }
  catch (e) {
    toast(explainError(e.message), true);
    atlCharger({ silencieux: true });
    return null;
  }
}

async function atlAnnuler(chemins, btn) {
  if (!chemins.length) return;
  const nouveaux = (ATL.etat.files || []).filter((f) => chemins.includes(f.path) && f.nature === 'nouveau').length;
  const sms = (ATL.etat.files || []).filter((f) => chemins.includes(f.path) && f.sousModule && f.nature === 'modifie').length;
  const ok = await confirmDialog({
    title: tr('git.atelier.discard-title', { n: chemins.length, count: chemins.length }),
    text: tr(nouveaux ? 'git.atelier.discard-text-new' : 'git.atelier.discard-text', { n: nouveaux, count: nouveaux }),
    html: `<ul class="atl-confirm-liste">${chemins.slice(0, 30).map((p) => `<li><code>${esc(p)}</code></li>`).join('')}${chemins.length > 30 ? '<li>…</li>' : ''}</ul>`
      + (sms ? `<p class="muted">${esc(tr('git.atelier.discard-sub', { n: sms, count: sms }))}</p>` : ''),
    confirmLabel: tr('git.atelier.discard'),
  });
  if (!ok) return;
  const r = await atlGeste(btn, () => atlPost('annuler', { paths: chemins }));
  if (!r) return;
  for (const p of chemins) ATL.choisis.delete(p);
  toastUndo(tr('git.atelier.discarded', { n: r.n, count: r.n }), () => atlRetablir(r.sauvegarde.id), 12000);
  atlCharger({ silencieux: true });
}

async function atlRetablir(id, btn) {
  const r = await atlGeste(btn, () => atlPost('retablir', { id }));
  if (!r) return;
  toast(tr('git.atelier.restored', { n: r.n, count: r.n }));
  ATL.logCharge = false;
  atlCharger({ silencieux: true });
}

async function atlIndexer(chemins, retirer, btn) {
  const r = await atlGeste(btn, () => atlPost('indexer', { paths: chemins, retirer }));
  if (r) atlCharger({ silencieux: true });
}

async function atlCommiter(btn) {
  const message = ($('#atlMessage') || {}).value || '';
  if (!message.trim()) { toast(tr('err.atelier.message-required'), true); $('#atlMessage').focus(); return; }
  const op = atlOpCommit();
  const paths = op ? [] : atlCheminsChoisis();
  if (!op && !paths.length) { toast(tr('err.atelier.no-file'), true); return; }
  // En plein merge, pas de `paths` : le serveur commite l'index entier, comme `git commit`.
  const r = await atlGeste(btn, () => atlPost('commit', op ? { message } : { message, paths }));
  if (!r) return;
  if (op) ATL.choisis.clear();
  for (const p of paths) ATL.choisis.delete(p);
  ATL.message = '';
  ATL.logCharge = false;
  toast(tr('git.atelier.committed', { sha: r.sha.slice(0, 7), sujet: r.sujet }));
  atlCharger({ silencieux: true });
}

async function atlPousser(btn) {
  const d = ATL.etat || {};
  /* DIVERGÉE (après un squash ou un reset de commits poussés) : un push normal serait refusé. On propose le push forcé,
     en le disant — `--force-with-lease`, refusé si quelqu'un a poussé entre-temps. Sinon « Tirer » reste la porte. */
  const forcer = !!(d.upstream && d.ahead && d.behind);
  if (forcer && !await confirmDialog({
    title: tr('git.atelier.force-title', { ref: d.upstream }),
    text: tr('git.atelier.force-text', { ref: d.upstream, ahead: d.ahead, behind: d.behind, sha: String(d.upstreamSha || '').slice(0, 7) }),
    confirmLabel: tr('git.atelier.force-push'),
  })) return;
  const r = await atlGeste(btn, () => atlPost('pousser', forcer ? { forcer: true, cible: d.upstream, lease: d.upstreamSha } : {}));
  if (!r) return;
  if (r.force) { toast(tr('git.atelier.force-pushed', { ref: r.cible })); ATL.logCharge = false; atlCharger({ silencieux: true }); return; }
  toast(tr(r.nouvelle ? 'git.atelier.pushed-new' : 'git.atelier.pushed', { branch: ATL.etat.branch }));
  ATL.logCharge = false;
  atlCharger({ silencieux: true });
}

async function atlTirer(btn, mode = null) {
  const d = ATL.etat || {};
  // Divergée : le bouton ouvre le choix, il ne lance rien.
  if (!mode && d.ahead && d.behind) { ATL.tirerOuvert = !ATL.tirerOuvert; atlRendre(); return; }
  const r = await atlGeste(btn, () => atlPost('tirer', mode ? { mode } : {}));
  if (!r) return;   // atlGeste relit l'état : une divergence découverte au fetch apparaît dans l'en-tête
  ATL.tirerOuvert = false;
  if (r.resultat === 'conflits') {
    toast(tr(`git.atelier.pulled-conflicts-${r.mode}`, { n: r.conflits.length, count: r.conflits.length }), true);
    ATL.onglet = 'modifs';
  } else toast(tr(r.resultat === 'rebase' || r.resultat === 'merge' ? `git.atelier.pulled-${r.resultat}` : 'git.atelier.pulled'));
  ATL.logCharge = false;
  atlCharger({ silencieux: true });
}

/* « Actualiser depuis origin » : `fetch --prune --prune-tags` — ce qui a disparu d'origin (branches, tags) disparaît
   d'ici, pour tous les onglets ; un tag local jamais poussé partirait avec, l'aperçu les nomme d'abord. */
async function atlActualiser(btn) {
  let apercu;
  try { apercu = await busy(btn, () => atlGet('actualiser')); } catch (e) { toast(explainError(e.message), true); return; }
  const perdus = apercu.tags_locaux_seuls || [];
  if (perdus.length) {
    const ok = await confirmDialog({
      title: tr('git.atelier.refresh-origin'), text: tr('git.atelier.refresh-confirm-prune', { n: perdus.length, count: perdus.length }),
      detail: perdus.slice(0, 20).join(', ') + (perdus.length > 20 ? '…' : ''), confirmLabel: tr('git.atelier.refresh-origin'),
    });
    if (!ok) return;
  }
  try { await busy(btn, () => atlPost('actualiser')); } catch (e) { toast(explainError(e.message), true); return; }
  toast(tr('git.atelier.refreshed-origin'));
  ATL.logCharge = false;
  atlCharger({ silencieux: true });   // l'en-tête (↑ ↓) et l'onglet ouvert se relisent
}

async function atlRetour(btn) {
  const b = ($('.atl-retour', $('#atlCorps')) || {}).value || '';
  if (!b) return;
  const r = await atlGeste(btn, () => atlPost('seplacer', { branche: b }));
  if (!r) return;
  toast(tr('git.atelier.back-done', { branch: b }));
  ATL.logCharge = false;
  atlCharger({ silencieux: true });
}

/* Les options du choix de branche : locales d'abord, puis les distantes sans copie locale. Le
   préfixe de la valeur dit laquelle des deux on a choisie. */
function atlBranchesOptions() {
  const d = ATL.etat || {};
  return (d.branches || []).map((b) => ({ value: `L:${b}`, label: b, hint: b === d.branch ? tr('git.atelier.switch-current') : '' }))
    .concat((d.distantes || []).map((b) => ({ value: `R:${b}`, label: b, hint: tr('git.atelier.switch-remote') })));
}

async function atlChangerBranche(valeur) {
  const distante = valeur.startsWith('R:'); const b = valeur.slice(2);
  if (!b || (!distante && b === ATL.etat.branch)) return;
  const boite = $('#atlCorps [data-combo="atl-branche-choix"]');
  const r = await atlGeste(boite, () => atlPost('seplacer', distante ? { distante: b } : { branche: b }));
  if (!r) return;
  toast(tr(r.emportes ? 'git.atelier.switched-carry' : 'git.atelier.switched', { branch: r.branche, n: r.emportes, count: r.emportes }));
  ATL.logCharge = false;
  atlCharger({ silencieux: true });
}

async function atlMerger(btn, valeur = null) {
  const v = valeur || ($('.atl-merger-src', $('#atlCorps')) || {}).value || '';
  if (!v) return;
  const distante = v.startsWith('R:'); const b = v.slice(2);
  const r = await atlGeste(btn, () => atlPost('merger', distante ? { distante: b } : { branche: b }));
  if (!r) return;
  ATL.mergerOuvert = false;
  if (r.resultat === 'conflits') {
    toast(tr('git.atelier.merged-conflicts', { branch: b, n: r.conflits.length, count: r.conflits.length }), true);
    ATL.onglet = 'modifs';
  } else toast(tr(`git.atelier.merged-${r.resultat}`, { branch: b }));
  ATL.logCharge = false;
  atlCharger({ silencieux: true });
}

async function atlOperation(geste, btn) {
  const op = ATL.etat && ATL.etat.operation; if (!op) return;
  if (geste === 'abandonner' && !await confirmDialog({
    title: tr('git.atelier.op.abort-title'), text: tr(`git.atelier.op.abort-text-${op.type === 'stash' ? 'stash' : 'git'}`),
    detail: tr(`git.atelier.op.${op.type}`, { ours: op.ours || '', theirs: op.theirs || '', branche: op.branche || '' }), confirmLabel: tr('git.atelier.op.abort'),
  })) return;
  // Terminer : avec le message du champ (celui de git, peut-être retouché), comme le `git commit` qui suit la résolution.
  const corpsOp = geste !== 'abandonner' && atlOpCommit() ? { message: ATL.message } : {};
  const r = await atlGeste(btn, () => atlPost(geste === 'abandonner' ? 'abandonner' : 'continuer', corpsOp));
  if (!r) return;
  if (geste === 'abandonner') toast(tr('git.atelier.op.aborted'));
  else if (r.conflits) toast(tr('git.atelier.op.next-conflicts', { n: r.conflits, count: r.conflits }), true);
  else toast(tr(r.encore ? 'git.atelier.op.continued' : 'git.atelier.op.finished'));
  ATL.logCharge = false;
  atlCharger({ silencieux: true });
}

// Depuis une ligne, un détail ou ailleurs : l'onglet Historique, sur ce fichier.
function atlHistoriqueFichier(chemin) {
  atlLogFichier(chemin);
  atlAllerOnglet('historique');
}

function atlAllerOnglet(cle) {
  ATL.onglet = cle;
  atlMemoriser({ onglet: ATL.onglet });
  for (const b of $$('#atlCorps .atl-onglets [data-atab]')) b.classList.toggle('active', b.dataset.atab === cle);
  atlRendreOnglet();
}

/* PLEIN ÉCRAN : l'en-tête, les onglets et les deux colonnes par-dessus l'application, sous les
   modales (confirmations, outil de résolution) qui s'ouvrent toujours au-dessus. Pas l'API
   Fullscreen du navigateur : elle masquerait ces modales, rangées hors de la zone. */
function atlPleinEcranBouton() {
  const on = ATL.pleinEcran;
  return `<button type="button" class="btn btn-sm btn-ghost" id="atlPleinEcran" aria-pressed="${on}" aria-label="${esc(tr(on ? 'git.atelier.fullscreen-exit' : 'git.atelier.fullscreen'))}"${atlBulle(on ? 'fullscreen-exit' : 'fullscreen', [])}>${svgIco(on ? 'close' : 'expand')}</button>`;
}
function atlPleinEcran(on) {
  ATL.pleinEcran = on;
  const corps = $('#atlCorps'); if (!corps) return;
  corps.classList.toggle('atl-plein-ecran', on);
  // Le bouton est mis à jour sur place : il garde le focus, et sa bulle suit (`majTip`).
  const b = $('#atlPleinEcran'); if (!b) return;
  b.setAttribute('aria-pressed', String(on));
  b.setAttribute('aria-label', tr(on ? 'git.atelier.fullscreen-exit' : 'git.atelier.fullscreen'));
  b.innerHTML = svgIco(on ? 'close' : 'expand');
  majTip(b, tr(`git.atelier.tip.${on ? 'fullscreen-exit' : 'fullscreen'}`));
}
// Échap en sort — sauf si une modale ouverte par-dessus le consomme d'abord.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !ATL.pleinEcran || $$('.modal').some((m) => !m.hidden)) return;
  atlPleinEcran(false);
});

function atlCheminsChoisis() { return [...ATL.choisis]; }

/* ---------- Écouteurs (posés une fois, sur le conteneur qui survit aux rendus) ---------- */

$('#atlCorps') && $('#atlCorps').addEventListener('click', (e) => {
  const cible = e.target.closest('button'); if (!cible) return;
  if (cible.id === 'atlRelire') { busy(cible, () => atlCharger({ silencieux: true })); return; }
  if (cible.id === 'atlPleinEcran') { atlPleinEcran(!ATL.pleinEcran); return; }
  if (cible.id === 'atlParDossier') { atlMemoriser({ parDossier: !atlParDossier() }); atlModifsRendre(); return; }
  if (cible.id === 'atlPousser') { atlPousser(cible); return; }
  if (cible.id === 'atlTirer') { atlTirer(cible); return; }
  if (cible.dataset.atlTirer) { atlTirer(cible, cible.dataset.atlTirer); return; }
  if (cible.id === 'atlActualiser') { atlActualiser(cible); return; }
  if (cible.id === 'atlRetour') { atlRetour(cible); return; }
  if (cible.id === 'atlMergerOuvrir') { ATL.mergerOuvert = !ATL.mergerOuvert; atlRendre(); if (ATL.mergerOuvert) $('#atlCorps [data-combo="atl-merger-src"]').focus(); return; }
  if (cible.id === 'atlMerger') { atlMerger(cible); return; }
  if (cible.id === 'atlOpTerminer') { atlOperation('terminer', cible); return; }
  if (cible.id === 'atlOpAbandonner') { atlOperation('abandonner', cible); return; }
  if (cible.dataset.atlFusion) { atlFusionOuvrir(cible.dataset.atlFusion); return; }
  if (cible.dataset.atlGarder) { atlFusGarder(cible.dataset.atlGarder, cible, cible.dataset.path); return; }
  if (cible.dataset.atlHisto) { atlHistoriqueFichier(cible.dataset.atlHisto); return; }
  if (cible.dataset.atlEntier) { atlArbOuvrirFichier(cible.dataset.atlEntier); return; }
  if (cible.id === 'atlCommit') { atlCommiter(cible); return; }
  if (cible.dataset.atlRetablir) { atlRetablir(cible.dataset.atlRetablir, cible); return; }
  if (cible.dataset.atlDiffReplier !== undefined) { atlDiffReplier(cible); return; }
  if (cible.dataset.atab) { atlAllerOnglet(cible.dataset.atab); return; }
  if (cible.classList.contains('atl-ouvrir') && cible.closest('.atl-fichier')) {
    // Un fichier en conflit s'ouvre dans l'outil de résolution, comme dans IntelliJ.
    const f = (ATL.etat.files || []).find((x) => x.path === cible.dataset.path);
    if (f && f.nature === 'conflit') atlFusionOuvrir(f.path); else atlOuvrirFichier(cible.dataset.path);
    return;
  }
  if (cible.dataset.atlSel) {
    const chemins = atlCheminsChoisis();
    const geste = cible.dataset.atlSel;
    if (geste === 'annuler') atlAnnuler(chemins, cible);
    else if (geste === 'stash') atlStashCreer({ paths: chemins }, cible);
    else atlIndexer(chemins, geste === 'desindexer', cible);
    return;
  }
  if (cible.dataset.atlUn && ATL.fichier) {
    const geste = cible.dataset.atlUn;
    if (geste === 'annuler') atlAnnuler([ATL.fichier], cible);
    else atlIndexer([ATL.fichier], geste === 'desindexer', cible);
  }
});
$('#atlCorps') && $('#atlCorps').addEventListener('change', (e) => {
  if (e.target.classList.contains('atl-branche-choix')) { atlChangerBranche(e.target.value); return; }
  if (e.target.classList.contains('atl-merger-src')) {
    const b = $('#atlMerger'); b.disabled = !e.target.value;
    majTip(b, b.dataset.tip, `git merge --no-edit ${atlQuote(e.target.value.slice(2))}`);
    return;
  }
  if (e.target.classList.contains('atl-retour')) {
    const b = $('#atlRetour'); majTip(b, b.dataset.tip, `git switch -q ${atlQuote(e.target.value)}`);
    return;
  }
  if (e.target.id === 'atlTout') {
    for (const c of $$('#atlGrille .atl-fichier:not([hidden]) .atl-coche')) {
      c.checked = e.target.checked;
      if (c.checked) ATL.choisis.add(c.value); else ATL.choisis.delete(c.value);
    }
    atlMajSelection();
    return;
  }
  if (e.target.classList.contains('atl-coche-dossier')) { atlCocherDossier(e.target); atlMajSelection(); return; }
  if (e.target.classList.contains('atl-coche')) {
    if (e.target.checked) ATL.choisis.add(e.target.value); else ATL.choisis.delete(e.target.value);
    atlMajSelection();
  }
});
$('#atlCorps') && $('#atlCorps').addEventListener('input', (e) => {
  if (e.target.id === 'atlFiltre') { ATL.filtre = e.target.value; atlFiltrer(); atlMajSelection(); }
  if (e.target.id === 'atlMessage') { ATL.message = e.target.value; majTip($('#atlCommit'), $('#atlCommit').dataset.tip, atlCmdCommit()); }
});
/* Ctrl+Entrée dans le message : commiter, comme partout où l'on écrit plusieurs lignes. */
$('#atlCorps') && $('#atlCorps').addEventListener('keydown', (e) => {
  if (e.target.id === 'atlMessage' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); atlCommiter($('#atlCommit')); }
});
/* On revient d'un éditeur : ce qui a changé sur le disque pendant ce temps se relit seul. */
window.addEventListener('focus', () => {
  // Les autres dépôts ouverts se reliront quand on y reviendra ; celui-ci, au prochain volet ouvert (ou tout de suite sur Modifications).
  const ici = atlCle(ATL.rootId, ATL.projet);
  for (const cle of [...ATL_CACHE.keys()]) if (cle !== ici) ATL_CACHE.delete(cle);
  atlCacheVider(ici); ATL.logCharge = false;
  if (atlZoneVisible() && ATL.projet && ATL.onglet === 'modifs') atlCharger({ silencieux: true });
});
