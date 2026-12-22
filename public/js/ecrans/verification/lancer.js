'use strict';
/* Vérifier une branche sans merge request, lancer une vérification, B6 l'état des services. */
// @expose lancerVerification, mrRepoId, ouvrirVerifBranche
/* ---------- Vérifier une BRANCHE, sans merge request ----------
   « Est-ce que develop est encore vert ? » — la question du retour de congés. Une ligne par
   dépôt COUVERT par le vérificateur choisi, chacune sur sa branche par défaut : un vérificateur
   multi-dépôts monte déjà un environnement complet, c'est la même vérification d'intégration
   avec des branches au lieu de merge requests.

   MAIS LA COUVERTURE N'EST PAS LA DEMANDE. Ces lignes étaient toutes obligatoires : un
   vérificateur qui couvre cinq dépôts imposait cinq branches, même à qui ne voulait vérifier
   que `develop` sur un seul — et une ligne dont la branche par défaut ne se lisait pas (dépôt
   injoignable) bloquait le lancement des autres. Chaque ligne se coche donc maintenant, toutes
   cochées d'entrée pour ne rien changer au cas multi-dépôts, et la sélection est mémorisée par
   vérificateur : c'est le même geste qu'on refait, semaine après semaine. Le serveur, lui,
   acceptait déjà un sous-ensemble — il exige des cibles COUVERTES par le vérificateur, pas la
   couverture entière. */
let branchVerifVerifiers = [];
const BRANCHE_MEMO = 'aidevtools_verif_branche';
const BRANCHE_MEMO_DEPOTS = 'aidevtools_verif_branche_depots';
/* UN TAG AUSSI BIEN QU'UNE BRANCHE. « La 3.2.0 livrée vendredi passe-t-elle encore avec les
   services d'aujourd'hui ? » est la même question que « develop est-il encore vert ? », posée
   sur une ref qui ne bouge pas. Chaque ligne porte donc son GENRE (branche ou tag), mémorisé
   par dépôt comme la ref elle-même — et chaque genre a sa propre mémoire : revenir à
   « Branche » après un tag doit retrouver la branche d'avant, pas un champ vide. */
const BRANCHE_MEMO_TAGS = 'aidevtools_verif_branche_tags';
const BRANCHE_MEMO_GENRE = 'aidevtools_verif_branche_genre';

const lireMemo = (cle) => { try { return JSON.parse(localStorage.getItem(cle) || '{}'); } catch { return {}; } };
const ecrireMemo = (cle, id, valeur) => {
  try {
    const m = lireMemo(cle); m[id] = valeur;
    localStorage.setItem(cle, JSON.stringify(m));
  } catch { /* stockage indisponible : on perd le confort, pas la fonction */ }
};
const memoBranches = () => lireMemo(BRANCHE_MEMO);
const memoriserBranche = (repoId, branche) => ecrireMemo(BRANCHE_MEMO, repoId, branche);
const memoTags = () => lireMemo(BRANCHE_MEMO_TAGS);
const memoriserTag = (repoId, tag) => ecrireMemo(BRANCHE_MEMO_TAGS, repoId, tag);
const memoGenres = () => lireMemo(BRANCHE_MEMO_GENRE);
const memoriserGenre = (repoId, genre) => ecrireMemo(BRANCHE_MEMO_GENRE, repoId, genre);
const genreDeLigne = (row) => (row.dataset.genre === 'tag' ? 'tag' : 'branch');
/* Les dépôts retenus, par vérificateur : « seulement api-core » n'est pas une envie du jour,
   c'est une habitude. Absente de la mémoire, la sélection vaut TOUT — et une mémoire devenue
   vide (les dépôts retenus ne sont plus couverts) revaut tout aussi : rouvrir la modale sur
   zéro dépôt coché ne dirait pas pourquoi le bouton refuse. */
const memoDepots = () => lireMemo(BRANCHE_MEMO_DEPOTS);
const memoriserDepots = (verifierId, repoIds) => ecrireMemo(BRANCHE_MEMO_DEPOTS, verifierId, repoIds);
/* OUVERTE SUR DES CIBLES (Git → Tags par période → « Vérifier ces tags ») : `[{ repo_id, project,
   tag, n }]`, un dépôt par entrée. La sélection n'est alors plus l'habitude mémorisée mais CES
   dépôts-là — ceux que le vérificateur couvre ; les autres sont nommés sous le sélecteur, pour que
   l'absence d'une ligne ne passe pas pour un oubli. Le vérificateur proposé d'office est celui qui
   en couvre le plus. `null` en dehors de ce cas : la modale reprend ses mémoires. */
let branchVerifCibles = null;

/* OUVERTE D'ABORD, REMPLIE ENSUITE. La modale attendait d'avoir lu les vérificateurs puis la
   branche par défaut de chaque dépôt couvert — une lecture de forge par dépôt — avant de
   s'afficher : sur un vérificateur à cinq dépôts, le clic restait sans réponse plusieurs
   secondes. Elle s'ouvre maintenant sur un squelette, et « Lancer » reste éteint tant que les
   lignes se remplissent. */
async function ouvrirVerifBranche(verifierId = null, { cibles = null } = {}) {
  const modal = $('#branchVerifyModal');
  $('#branchVerifySelect').innerHTML = '';
  $('#branchVerifyRows').innerHTML = skeleton(3);
  if ($('#branchVerifyNote')) $('#branchVerifyNote').hidden = true;
  $('#branchVerifyGo').disabled = true;
  modal.hidden = false;
  try {
    /* Les noms des dépôts viennent de `repoOptions`, que seuls certains écrans chargent : ouverte depuis Notes →
       Période ou la palette sur une page fraîche, la modale affichait « #1 » à la place du projet. */
    const [d] = await Promise.all([api('/verifiers'), loadRepoOptions()]);
    branchVerifVerifiers = (Array.isArray(d) ? d : (d.verifiers || [])).filter((v) => (v.repos || []).length);
  } catch (e) { refermerEtDire(modal, explainError(e.message)); return; }
  if (!branchVerifVerifiers.length) { refermerEtDire(modal, tr('verify.branch.none')); return; }
  branchVerifCibles = cibles && cibles.length ? cibles : null;
  if (branchVerifCibles) {
    const couvre = (v) => branchVerifCibles.filter((c) => (v.repos || []).some((r) => r.repo_id === c.repo_id)).length;
    const meilleur = branchVerifVerifiers.reduce((best, v) => (couvre(v) > couvre(best) ? v : best), branchVerifVerifiers[0]);
    if (!couvre(meilleur)) { branchVerifCibles = null; refermerEtDire(modal, tr('verify.branch.none-for-targets')); return; }
    if (!verifierId) verifierId = meilleur.id;
    // Les tags du tableau prennent la place des refs mémorisées : c'est eux qu'on vient vérifier.
    for (const c of branchVerifCibles) { memoriserGenre(c.repo_id, 'tag'); memoriserTag(c.repo_id, c.tag); }
  }
  const sel = $('#branchVerifySelect');
  sel.innerHTML = branchVerifVerifiers.map((v) => `<option value="${v.id}">${esc(v.name)}</option>`).join('');
  if (verifierId && branchVerifVerifiers.some((v) => v.id === verifierId)) sel.value = String(verifierId);
  await renderVerifBrancheRows();
}

/* Rien à montrer : la modale se referme et l'erreur se dit APRÈS — fermer une modale emporte les
   toasts d'erreur qu'elle a produits (observateur de `champs.js`), et le nôtre, posé dans le même
   tour, partait avec. */
function refermerEtDire(modal, msg) {
  modal.hidden = true;
  setTimeout(() => toast(msg, true), 0);
}

/* Sous le sélecteur, ce que les cibles ont à dire pour CE vérificateur : les dépôts du tableau qu'il
   ne couvre pas (ils ne partiront pas), et ceux qui avaient plusieurs tags (le plus récent est posé). */
function majNoteCibles(v) {
  const note = $('#branchVerifyNote');
  if (!note) return;
  const lignes = [];
  if (branchVerifCibles && v) {
    const hors = branchVerifCibles.filter((c) => !(v.repos || []).some((r) => r.repo_id === c.repo_id));
    if (hors.length) lignes.push(esc(tr('verify.branch.uncovered', { n: hors.length, count: hors.length, repos: hors.map((c) => c.project).join(', ') })));
    for (const c of branchVerifCibles.filter((x) => x.n > 1 && !hors.includes(x))) {
      lignes.push(esc(tr('verify.branch.several-tags', { repo: c.project, n: c.n, tag: c.tag })));
    }
  }
  note.hidden = !lignes.length;
  note.innerHTML = lignes.join('<br>');
}

/* Numéro du rendu en cours : changer de vérificateur pendant que les branches par défaut du
   précédent arrivent encore ne doit pas rallumer « Lancer » sur des lignes à moitié remplies. */
let branchVerifRendu = 0;
async function renderVerifBrancheRows() {
  const rendu = ++branchVerifRendu;
  const v = branchVerifVerifiers.find((x) => String(x.id) === $('#branchVerifySelect').value);
  const homeB = $('#branchVerifyHome');
  if (homeB && v) { homeB.checked = !!v.isolated_home; majNoteHome(homeB, $('#branchVerifyHomeNote')); }
  const el = $('#branchVerifyRows');
  const go = $('#branchVerifyGo');
  if (!v) { el.innerHTML = ''; majNoteCibles(null); go.disabled = false; return; }
  const memo = memoBranches();
  const memoT = memoTags();
  const genres = memoGenres();
  /* Sélection retenue pour CE vérificateur, réduite à ce qu'il couvre encore : un dépôt retiré
     de la couverture depuis la dernière fois ne doit pas rendre la mémoire inutilisable. */
  const couverts = (v.repos || []).map((r) => r.repo_id);
  const retenus = (memoDepots()[v.id] || []).filter((id) => couverts.includes(id));
  const cibles = branchVerifCibles && new Set(branchVerifCibles.map((c) => c.repo_id));
  const coche = (id) => (cibles ? cibles.has(id) : (retenus.length ? retenus.includes(id) : true));
  majNoteCibles(v);
  const lignes = (v.repos || []).map((r) => {
    const projet = (repoOptions.find((x) => x.id === r.repo_id) || {}).project || `#${r.repo_id}`;
    /* `data-row` est le contrat de `wireCombo` : c'est cet ancêtre-là qu'il passe au chargeur
       (`combo.closest('[data-row]')`). Sans lui, le chargeur reçoit `null`. LA LIGNE N'EST PLUS
       UN <label> : elle en contient un, celui de la case. Un `<label>` englobant la ligne
       entière ferait basculer la case à chaque clic dans le champ de branche. */
    const genre = genres[r.repo_id] === 'tag' ? 'tag' : 'branch';
    const ref = (genre === 'tag' ? memoT[r.repo_id] : memo[r.repo_id]) || '';
    return `<div class="verif-branche-row${coche(r.repo_id) ? '' : ' is-off'}" data-row="${r.repo_id}" data-repo="${r.repo_id}" data-genre="${genre}">
      <label class="repo-multi-item"><input type="checkbox" class="vb-pick"${coche(r.repo_id) ? ' checked' : ''} /> <span>${esc(projet)}</span></label>
      <div class="vb-ref"><select class="vb-genre" title="${esc(tr('verify.branch.kind-title'))}" aria-label="${esc(tr('verify.branch.kind-title'))}"${coche(r.repo_id) ? '' : ' disabled'}>
        <option value="branch"${genre === 'branch' ? ' selected' : ''}>${esc(tr('verify.branch.kind-branch'))}</option>
        <option value="tag"${genre === 'tag' ? ' selected' : ''}>${esc(tr('verify.branch.kind-tag'))}</option></select>
      ${comboHtml('vb-branch', { value: ref, label: ref, ph: tr(genre === 'tag' ? 'verify.branch.ph-tag' : 'verify.branch.ph'), disabled: !coche(r.repo_id) })}</div></div>`;
  }).join('');
  /* Recherche obligatoire dès qu'on choisit des dépôts (règle du projet) : elle MASQUE les
     lignes sans jamais décocher — filtrer ne doit pas changer ce qui va être lancé. */
  el.innerHTML = `<input class="repo-multi-search vb-search" type="search" aria-label="${esc(tr('verify.branch.search-ph'))}" placeholder="${esc(tr('verify.branch.search-ph'))}" />
    <div class="repo-multi-list vb-list">${lignes}</div>`;
  const rech = $('.vb-search', el);
  rech.addEventListener('input', () => {
    const q = rech.value.toLowerCase().trim();
    $$('.verif-branche-row', el).forEach((row) => {
      row.hidden = !!q && !$('.repo-multi-item span', row).textContent.toLowerCase().includes(q);
    });
  });
  /* Sélecteur À RECHERCHE, jamais une liste nue : un dépôt actif aligne des centaines de
     branches — et `npm run check` refuse une liste de branches sans champ de recherche. */
  wireCombo(el, 'vb-branch', async (row) => {
    const repoId = Number(row && row.dataset.repo);
    if (!repoId) return [];
    // La liste suit le genre de la ligne : les tags, datés, ou les branches, défaut signalé.
    if (genreDeLigne(row) === 'tag') {
      const d = await gitLoadRefs(repoId, 'tags');
      return d.refs.map((r) => ({ value: r.name, label: r.name, hint: r.date ? fmtDate(r.date) : '' }));
    }
    const d = await gitLoadRefs(repoId, 'branches');
    return d.refs.map((r) => ({ value: r.name, label: r.name, hint: r.default ? tr('git.refs.default-suffix') : '' }));
  });
  /* La branche PAR DÉFAUT du dépôt est proposée d'emblée — c'est elle, « la branche sur
     laquelle tout a été mergé », dans la quasi-totalité des cas. La dernière vérifiée gagne.
     On ne va la chercher que pour les dépôts RETENUS : un dépôt décoché n'a pas à faire
     attendre l'ouverture de la modale pour une valeur qui ne partira pas. */
  /* Toutes EN MÊME TEMPS, pas l'une après l'autre : cinq dépôts, c'était cinq lectures de forge
     à la file. « Lancer » attend la dernière — et seulement si ce rendu est encore le courant. */
  go.disabled = true;
  await Promise.all($$('#branchVerifyRows .verif-branche-row')
    .filter((row) => row.querySelector('.vb-pick').checked)
    .map((row) => proposerBrancheDefaut(row)));
  if (rendu === branchVerifRendu) go.disabled = false;
}

/* Remplit une ligne vide, de genre « branche », avec la branche par défaut du dépôt. Un tag n'a
   pas de défaut qui vaille : la dernière version livrée se choisit, elle ne se devine pas. Le
   temps de la lecture, le champ le dit — sur un dépôt lent, un champ vide ressemble à une panne. */
async function proposerBrancheDefaut(row) {
  const cache = row.querySelector('.vb-branch');
  if (cache.value || genreDeLigne(row) === 'tag') return;
  const champ = row.querySelector('.cb-search');
  const attente = champ.placeholder;
  champ.placeholder = tr('verify.branch.loading');
  row.classList.add('is-loading');
  try {
    const d = await gitLoadRefs(Number(row.dataset.repo), 'branches');
    const def = (d.refs || []).find((r) => r.default);
    if (def && !cache.value && genreDeLigne(row) === 'branch') {
      cache.value = def.name;
      cache.dataset.label = def.name;
      champ.value = def.name;
    }
  } catch { /* dépôt injoignable : la ligne reste à remplir à la main */ }
  finally { champ.placeholder = attente; row.classList.remove('is-loading'); }
}

/* Cocher/décocher un dépôt : la ligne s'éteint, son champ de branche se désactive, et la
   branche par défaut est cherchée à la première coche — une ligne qu'on vient d'ajouter doit
   arriver remplie comme les autres, sans avoir à la remplir soi-même. */
$('#branchVerifyRows') && $('#branchVerifyRows').addEventListener('change', async (e) => {
  const g = e.target.closest && e.target.closest('.vb-genre');
  if (g) {
    /* Changer de genre : une branche n'est pas un tag, le champ repart — sur la mémoire de
       l'autre genre quand il y en a une, sinon vide (ou sur la branche par défaut). */
    const row = g.closest('.verif-branche-row');
    row.dataset.genre = g.value;
    const ref = (g.value === 'tag' ? memoTags() : memoBranches())[row.dataset.repo] || '';
    const cache = row.querySelector('.vb-branch');
    const champ = row.querySelector('.cb-search');
    cache.value = ref; cache.dataset.label = ref;
    champ.value = ref; champ.title = ref;
    champ.placeholder = tr(g.value === 'tag' ? 'verify.branch.ph-tag' : 'verify.branch.ph');
    await proposerBrancheDefaut(row);
    return;
  }
  const c = e.target.closest && e.target.closest('.vb-pick');
  if (!c) return;
  const row = c.closest('.verif-branche-row');
  row.classList.toggle('is-off', !c.checked);
  row.querySelector('.cb-search').disabled = !c.checked;
  row.querySelector('.vb-genre').disabled = !c.checked;
  if (c.checked) await proposerBrancheDefaut(row);
});

$('#btnVerifyBranch') && $('#btnVerifyBranch').addEventListener('click', () => ouvrirVerifBranche());
$('#branchVerifySelect') && $('#branchVerifySelect').addEventListener('change', () => renderVerifBrancheRows());
$('#branchVerifyCancel') && $('#branchVerifyCancel').addEventListener('click', () => { $('#branchVerifyModal').hidden = true; branchVerifCibles = null; });
$('#branchVerifyGo') && $('#branchVerifyGo').addEventListener('click', async (e) => {
  /* SEULES LES LIGNES COCHÉES PARTENT — et une ligne masquée par la recherche compte comme les
     autres : le filtre cache, il ne désélectionne pas. Une branche manquante sur une ligne
     décochée ne bloque plus rien, c'était le défaut de départ. */
  const verifierId = Number($('#branchVerifySelect').value);
  const targets = $$('#branchVerifyRows .verif-branche-row')
    .filter((row) => row.querySelector('.vb-pick').checked)
    .map((row) => ({
      repo_id: Number(row.dataset.repo),
      // `branch` OU `tag`, jamais les deux : le serveur résout l'un sur `origin/`, l'autre sur `refs/tags/`.
      [genreDeLigne(row)]: (row.querySelector('.vb-branch').value || '').trim(),
    }));
  if (!targets.length) { toast(tr('verify.branch.no-repo'), true); return; }
  if (targets.some((t) => !(t.branch || t.tag))) { toast(tr('verify.branch.missing'), true); return; }
  try {
    await busy(e.currentTarget, () => api('/verify/branches', {
      method: 'POST', body: { verifier_id: verifierId, targets, ...($('#branchVerifyHome') ? { isolated_home: $('#branchVerifyHome').checked } : {}) },
    }));
    for (const t of targets) {
      memoriserGenre(t.repo_id, t.tag ? 'tag' : 'branch');
      if (t.tag) memoriserTag(t.repo_id, t.tag); else memoriserBranche(t.repo_id, t.branch);
    }
    memoriserDepots(verifierId, targets.map((t) => t.repo_id));
    $('#branchVerifyModal').hidden = true;
    branchVerifCibles = null;
    toast(tr('verify.toast.started'));
    refreshStatus();
  } catch (err) { toast(explainError(err.message), true); }
});
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-vbranch]');
  if (b) ouvrirVerifBranche(Number(b.dataset.vbranch));
});

/* A/Git 3 — LES DEUX GESTES DE L'EXPLORATEUR. Ils n'inventent rien : ils ouvrent les écrans
   qui existent, avec le dépôt et la branche déjà posés. La branche est écrite dans la MÊME
   mémoire que « Vérifier une branche » utilise déjà — deux endroits pour dire « la branche du
   dépôt X » se seraient contredits au premier changement. */
document.addEventListener('click', (e) => {
  const v = e.target.closest && e.target.closest('[data-gitverif]');
  if (v) {
    memoriserBranche(Number(v.dataset.repo), v.dataset.gitverif);
    memoriserGenre(Number(v.dataset.repo), 'branch');
    ouvrirVerifBranche();
    return;
  }
  const c = e.target.closest && e.target.closest('[data-gitcode]');
  if (!c) return;
  /* Coder SUR une branche existante : la branche de travail est celle-là, et la branche de
     départ reste vide (c'est-à-dire « celle-ci ») — proposer un départ ferait croire qu'on
     va en créer une nouvelle. */
  navTab('task');
  openTaskModal('code').then(() => {
    renderTargetRows([{ repo_id: Number(c.dataset.repo), branch: c.dataset.gitcode }]);
    majVerificateursSession('');
  });
});

/* ---------- Lancer une vérification ---------- */

/* On CONFIRME toujours, même quand un seul vérificateur couvre le dépôt. La modale ne sert
   pas d'abord à choisir : lancer des commandes sur sa machine mérite un écran qui annonce
   lesquelles, dans quel dépôt et sur quels commits. */
async function lancerVerification(mrIds, { lotId = null, repoIds = null } = {}) {
  /* `repoIds` : les dépôts déjà connus de l'appelant (membres d'un lot). Sans eux, on retombe
     sur les listes Reviews — vides tant que l'onglet n'a pas été chargé, et un lot lancé
     depuis « Dev IA » échouerait à tort sur « aucun vérificateur ». */
  let choix = null;
  try {
    const mrs = await mrsConnues(mrIds);
    const repos = [...new Set(repoIds && repoIds.length ? repoIds : mrs.map((m) => m.repo_id).filter(Boolean))];
    const r = await api(`/verifiers/for?repos=${repos.join(',')}`);
    if (!r.verifiers.length) { toast(tr('err.verify.no-verifier'), true); return; }
    choix = await choisirVerifier(r.verifiers, mrs, lotId);
    if (!choix) return;
  } catch (e) { toast(explainError(e.message), true); return; }
  memoriserVerifLot(lotId, choix.id);   // le même lot repartira sur le même vérificateur
  try {
    const body = { verifier_id: choix.id, ...(choix.isolated_home === undefined ? {} : { isolated_home: choix.isolated_home }) };
    if (lotId) await api(`/lots/${lotId}/verify`, { method: 'POST', body });
    else await api('/verify/mrs', { method: 'POST', body: { ...body, mr_ids: mrIds } });
    toast(tr('verify.toast.started'));
    refreshStatus();
  } catch (e) { toast(explainError(e.message), true); }
}

function mrRepoId(mrId) {
  const m = toReviewRows.find((x) => x.id === mrId) || reportRows.find((x) => x.id === mrId);
  return m ? m.repo_id : null;
}

/* Les MR à vérifier : celles des listes Reviews si elles y sont, sinon relues du serveur. Ces listes ne se remplissent
   qu'à l'ouverture de l'onglet Reviews : appelé depuis Jira sur une page fraîche, le dépôt restait inconnu et l'écran
   répondait « aucun vérificateur » à tort. */
async function mrsConnues(mrIds) {
  return (await Promise.all((mrIds || []).map(async (id) => {
    const m = toReviewRows.find((x) => x.id === id) || reportRows.find((x) => x.id === id);
    if (m) return m;
    try { return (await api(`/mrs/${id}`)).mr || null; } catch { return null; }
  }))).filter(Boolean);
}

let verifyPickResolve = null;
let verifyPickListe = [];

/* A/Réglages 3 — LE VÉRIFICATEUR D'UN LOT SE RETIENT. Un lot se revérifie plusieurs fois
   (après corrections, après rebase) et c'est chaque fois le même vérificateur : le proposer
   d'office évite de le rechoisir dans une liste où un mauvais clic lance autre chose.
   Mémoire de navigateur : la perdre ne perd qu'une présélection. */
const LOT_VERIF_MEMO = 'aidevtools_lot_verif';
const lotVerifMemo = () => { try { return JSON.parse(localStorage.getItem(LOT_VERIF_MEMO) || '{}'); } catch { return {}; } };
function memoriserVerifLot(lotId, verifierId) {
  if (!lotId || !verifierId) return;
  try {
    const m = lotVerifMemo(); m[lotId] = verifierId;
    localStorage.setItem(LOT_VERIF_MEMO, JSON.stringify(m));
  } catch { /* stockage indisponible */ }
}

function choisirVerifier(listeBrute, mrs, lotId = null) {
  /* Les vérificateurs hérités de la famille « script » ne sont pas proposés : le serveur
     refuserait de les lancer, et offrir un choix qui échoue au clic suivant est pire que ne pas
     l'offrir. Ils restent visibles dans les Réglages, où l'on peut les réécrire. */
  const liste = (listeBrute || []).filter((v) => v.kind === 'commands');
  verifyPickListe = liste;
  $('#verifyPickWhat').textContent = mrs.length
    ? tr('verify.pick.what', { n: mrs.length, list: mrs.map((m) => `${m.project} !${m.iid}`).join(', ') })
    : '';
  /* Radio et non bouton-qui-lance : on choisit d'abord, on voit ce que ça implique, puis on
     lance. Le détail change sous les yeux à chaque sélection. */
  const dejaChoisi = lotId ? Number(lotVerifMemo()[lotId]) : 0;
  const iDefaut = Math.max(0, liste.findIndex((v) => v.id === dejaChoisi));
  $('#verifyPickList').innerHTML = liste.map((v, i) => `<label class="inline-check verify-pick-opt">
    <input type="radio" name="verifyPick" value="${v.id}" ${i === iDefaut ? 'checked' : ''} />
    <span>${esc(v.name)}</span>
  </label>`).join('');
  majDetailChoix();
  $('#verifyPickModal').hidden = false;
  return new Promise((resolve) => { verifyPickResolve = resolve; });
}

// Ce qui va réellement tourner : les commandes, le mode, le délai.
function majDetailChoix() {
  const sel = $('#verifyPickList input:checked');
  const v = verifyPickListe.find((x) => String(x.id) === (sel && sel.value));
  const box = $('#verifyPickDetail');
  if (!box) return;
  if (!v) { box.innerHTML = ''; return; }
  const modes = (v.repos || []).map((r) => `${esc(r.project || `#${r.repo_id}`)} <span class="tag ${r.mode === 'in_place' ? 'warn' : ''}">${esc(r.mode === 'in_place' ? tr('verify.mode.in-place-short') : tr('verify.mode.worktree-short'))}</span>`).join(' · ');
  box.innerHTML = `
    <p class="muted">${esc(tr('verify.pick.commands'))}</p><pre class="verify-log">${(v.commands || []).map((c) => `$ ${esc(c.command)}${c.scope === 'global' ? `   (${esc(tr('verify.cmd.global-title', { repo: c.project || tr('verify.cmd.global-first') }))})` : ''}`).join('\n')}</pre>
    <p class="muted">${modes}</p>
    <p class="muted">${esc(v.run_base ? tr('verify.pick.with-base') : tr('verify.pick.no-base'))} · ${esc(tr('verify.verifier.meta', { timeout: v.timeout_s }))}</p>
    ${(v.repos || []).some((r) => r.mode === 'in_place') ? `${/* B6 — l'état des services du répertoire « in place » : un plugin (Docker) le dit avant le clic, cible « verify-launch ». */''}${pluginsHtml('verify-launch', { dirs: [...new Set((v.repos || []).filter((r) => r.mode === 'in_place' && r.workdir).map((r) => r.workdir))] })}<p class="converge-note">${svgIco('alert')} <span>${esc(tr('verify.pick.in-place-warn'))}</span></p>` : ''}`;
  // Le HOME de ce run : la case suit ce que le vérificateur a mémorisé, et la note dit ce que ça change.
  const home = $('#verifyPickHome');
  if (home) { home.checked = !!v.isolated_home; majNoteHome(home, $('#verifyPickHomeNote')); }
}
/* « Ce run voit votre HOME » — ou pas. Une phrase sous la case, qui change avec elle : un run
   manuel sur la merge request d'un inconnu ne doit pas voir ~/.ssh par défaut sans qu'on le sache. */
function majNoteHome(cb, note) {
  if (!cb || !note) return;
  note.textContent = tr(cb.checked ? 'verify.pick.home-isolated' : 'verify.pick.home-real');
  note.classList.toggle('verify-home-warn', !cb.checked);
}
onEl($('#verifyPickHome'), 'change', () => majNoteHome($('#verifyPickHome'), $('#verifyPickHomeNote')));
onEl($('#branchVerifyHome'), 'change', () => majNoteHome($('#branchVerifyHome'), $('#branchVerifyHomeNote')));

function fermerChoixVerifier(v) {
  $('#verifyPickModal').hidden = true;
  const r = verifyPickResolve; verifyPickResolve = null;
  if (r) r(v);
}
$('#verifyPickCancel') && $('#verifyPickCancel').addEventListener('click', () => fermerChoixVerifier(null));
$('#verifyPickList') && $('#verifyPickList').addEventListener('change', majDetailChoix);
$('#verifyPickGo') && $('#verifyPickGo').addEventListener('click', () => {
  const sel = $('#verifyPickList input:checked');
  // Le choix rend le vérificateur ET le HOME de ce run : les deux partent ensemble.
  fermerChoixVerifier(sel ? { id: Number(sel.value), isolated_home: $('#verifyPickHome') ? $('#verifyPickHome').checked : undefined } : null);
});

