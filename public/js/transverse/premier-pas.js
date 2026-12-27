'use strict';
/* LE PREMIER PAS : un champ, en tête de l'assistant de démarrage. On y colle ce qu'on a sous la main — l'adresse
   d'une merge request, d'un ticket ou d'un dépôt — et l'outil en tire un premier résultat sur son propre code :

     une merge request → sa review ;
     un ticket         → une session de codage qui rend d'abord son PLAN (« Planifier d'abord ») ;
     un dépôt          → une exploration, sur la question qu'on pose.

   Le serveur reconnaît l'adresse et dit ce qui manque (`/api/premier-pas/reconnaitre`) ; ce qui manque est demandé
   ICI, sous le champ — un jeton, avec le lien de la page où le créer —, vérifié puis enregistré par les routes des
   réglages, les mêmes que Réglages → Git et Jira. Le dépôt est suivi par la route des dépôts. Rien n'est deviné :
   une adresse qu'on ne reconnaît pas est refusée avec des exemples.

   LE FORMULAIRE EST UN NŒUD GARDÉ. L'assistant est réécrit d'un bloc à chaque relecture de l'état ; le formulaire,
   lui, est bâti une fois et reposé à sa place (`[data-pp-ici]`) — ce qu'on tape, le curseur compris, y survit. */

const PP = {
  noeud: null, foyer: null, occupe: false,
  vu: null,           // ce que le serveur a reconnu de l'adresse
  besoins: [],        // les champs demandés sous l'adresse : 'jira', 'depot', 'choix-depot', 'jeton', 'question'
  cible: null,        // le dépôt visé (celui de l'adresse, ou celui donné pour un ticket)
  suivi: null,        // la merge request dont on attend la review
};

/* L'emplacement, dans le HTML de l'assistant : le nœud gardé y est reposé après chaque rendu. */
function premierPasHtml() { return '<div class="pp-ici" data-pp-ici></div>'; }

const ppChamp = (nom) => (PP.noeud ? PP.noeud.querySelector(`[data-pp="${nom}"]`) : null);
const ppValeur = (nom) => { const c = ppChamp(nom); return c ? String(c.value || '').trim() : ''; };

function ppBatir() {
  const f = document.createElement('form');
  f.className = 'pp';
  f.noValidate = true;
  f.innerHTML = `
    <label class="pp-titre" for="ppAdresse">${esc(tr('onboard.pp.title'))}</label>
    <p class="pp-aide">${esc(tr('onboard.pp.text'))}</p>
    <div class="pp-ligne">
      <input id="ppAdresse" type="text" data-pp="adresse" autocomplete="off" spellcheck="false" placeholder="${esc(tr('onboard.pp.ph'))}" />
      <button type="submit" class="btn btn-primary" data-pp-go>${esc(tr('onboard.pp.go'))}</button>
    </div>
    <p class="pp-vu" data-pp-vu hidden></p>
    <div class="pp-besoins" data-pp-besoins></div>
    <p class="pp-etat" data-pp-etat role="status" aria-live="polite"></p>`;
  f.addEventListener('submit', (e) => { e.preventDefault(); ppContinuer(); });
  /* L'adresse change : ce qu'on avait reconnu ne vaut plus. Les champs déjà remplis restent — un jeton tapé n'est
     pas à retaper parce qu'on a corrigé une faute dans l'adresse. */
  f.addEventListener('input', (e) => {
    if (e.target.dataset.pp !== 'adresse' || !PP.vu) return;
    PP.vu = null; PP.cible = null;
    ppDire('');
    ppPoserVu();
    ppBouton();
  });
  f.addEventListener('focusin', (e) => { PP.foyer = e.target; });
  /* Quitté pour de bon, on l'oublie. Mais le navigateur annonce AUSSI une sortie quand le champ est arraché avec
     l'assistant qu'on réécrit, et l'annonce AVANT de l'arracher : on juge donc un instant plus tard — le formulaire
     hors de la page, ou le curseur déjà rendu, ce n'était pas un départ. */
  f.addEventListener('focusout', () => queueMicrotask(() => { if (f.isConnected && !f.contains(document.activeElement)) PP.foyer = null; }));
  return f;
}
/* Reposer le formulaire dans l'assistant qui vient d'être réécrit — et rendre le curseur au champ qu'il occupait. */
function ppMonter() {
  const ici = $('#toReviewList [data-pp-ici]');
  if (!ici || ici.firstElementChild) return;
  if (!PP.noeud) PP.noeud = ppBatir();
  const foyer = PP.foyer;
  ici.appendChild(PP.noeud);
  // Personne n'a pris le curseur entre-temps : on le rend au champ qui l'avait.
  if (foyer && foyer.isConnected && (!document.activeElement || document.activeElement === document.body)) { foyer.focus({ preventScroll: true }); PP.foyer = foyer; }
}
const ppListe = $('#toReviewList');
if (ppListe) new MutationObserver(ppMonter).observe(ppListe, { childList: true });

function ppDire(texte, erreur = false) {
  const p = PP.noeud && PP.noeud.querySelector('[data-pp-etat]');
  if (!p) return;
  p.textContent = texte || '';
  p.classList.toggle('err', !!erreur && !!texte);
}
function ppOccuper(on) {
  PP.occupe = on;
  if (!PP.noeud) return;
  PP.noeud.classList.toggle('pp-occupe', on);
  const b = PP.noeud.querySelector('[data-pp-go]');
  b.disabled = on;
  b.setAttribute('aria-busy', on ? 'true' : 'false');
}
function ppBouton() {
  const b = PP.noeud.querySelector('[data-pp-go]');
  b.textContent = tr(PP.vu ? `onboard.pp.go.${PP.vu.genre}` : 'onboard.pp.go');
}
/* Ce qui a été reconnu, dit en une ligne : l'utilisateur voit ce qu'on va faire AVANT de donner un jeton. */
function ppPoserVu() {
  const p = PP.noeud.querySelector('[data-pp-vu]');
  const v = PP.vu;
  p.hidden = !v;
  if (!v) { PP.besoins = []; PP.noeud.querySelector('[data-pp-besoins]').innerHTML = ''; return; }
  const forge = v.forge === 'github' ? 'GitHub' : 'GitLab';
  p.textContent = v.genre === 'mr' ? tr('onboard.pp.vu.mr', { forge, iid: v.iid, project: v.projet })
    : v.genre === 'ticket' ? tr('onboard.pp.vu.ticket', { key: v.cle })
      : tr(v.local ? 'onboard.pp.vu.depot-local' : 'onboard.pp.vu.depot', { forge, project: v.projet });
}

/* ---------- Ce qui manque, demandé sous l'adresse ---------- */

// Le lien vient du serveur, bâti sur l'hôte collé : on ne pose qu'une adresse web.
const ppLienJeton = (url) => (/^https?:\/\//i.test(String(url || '')) ? ` <a href="${esc(safeUrl(url))}" target="_blank" rel="noopener noreferrer">${esc(tr('onboard.pp.jeton.lien'))}</a>` : '');
const PP_BESOIN_HTML = {
  jira: (v) => `<div class="pp-besoin" data-besoin="jira">
      <span class="pp-besoin-t">${esc(tr('onboard.pp.jira.title'))}${ppLienJeton(v.lien_jeton)}</span>
      ${v.manque.jira_url ? `<input type="text" data-pp="jira_url" autocomplete="off" spellcheck="false" aria-label="${esc(tr('onboard.pp.jira.url'))}" placeholder="${esc(tr('onboard.pp.jira.url-ph'))}" />` : ''}
      <input type="email" data-pp="jira_email" autocomplete="off" spellcheck="false" aria-label="${esc(tr('onboard.pp.jira.email'))}" placeholder="${esc(tr('onboard.pp.jira.email'))}" />
      <input type="password" data-pp="jira_token" autocomplete="off" aria-label="${esc(tr('onboard.pp.jira.token'))}" placeholder="${esc(tr('onboard.pp.jira.token'))}" />
    </div>`,
  depot: () => `<div class="pp-besoin" data-besoin="depot">
      <span class="pp-besoin-t">${esc(tr('onboard.pp.depot.title'))}</span>
      <input type="text" data-pp="depot_url" autocomplete="off" spellcheck="false" aria-label="${esc(tr('onboard.pp.depot.title'))}" placeholder="${esc(tr('onboard.pp.depot.ph'))}" />
    </div>`,
  /* Plusieurs dépôts suivis : un choix À RECHERCHE — il peut y en avoir quarante. */
  'choix-depot': () => `<div class="pp-besoin" data-besoin="choix-depot" data-row>
      <span class="pp-besoin-t">${esc(tr('onboard.pp.depot.title'))}</span>
      ${comboHtml('pp-depot', { ph: tr('onboard.pp.depot.choisir') })}
    </div>`,
  jeton: (v, cible) => `<div class="pp-besoin" data-besoin="jeton">
      <span class="pp-besoin-t">${esc(tr(`onboard.pp.jeton.${cible.manque.forge}`, { hote: cible.hote || '' }))}${ppLienJeton(cible.lien_jeton)}</span>
      <input type="password" data-pp="jeton" autocomplete="off" aria-label="${esc(tr('onboard.pp.jeton.label'))}" placeholder="${esc(tr('onboard.pp.jeton.label'))}" />
    </div>`,
  question: () => `<div class="pp-besoin" data-besoin="question">
      <span class="pp-besoin-t">${esc(tr('onboard.pp.question.title'))}</span>
      <textarea data-pp="question" rows="2" aria-label="${esc(tr('onboard.pp.question.title'))}">${esc(tr('onboard.pp.question.defaut'))}</textarea>
    </div>`,
};
/* Poser les champs demandés, sans toucher à ceux qui sont déjà là (leur saisie reste). Rend vrai si l'un d'eux
   vient d'apparaître : on s'arrête alors pour le laisser lire et remplir. */
function ppPoserBesoins(besoins, cible) {
  const zone = PP.noeud.querySelector('[data-pp-besoins]');
  let nouveau = false;
  /* DES IDENTIFIANTS SONT TAPÉS POUR UN HÔTE, celui que leur libellé nomme. L'adresse corrigée vers un autre hôte,
     le bloc est refait VIDE : un jeton saisi pour une forge ne part jamais vers une autre. */
  const lie = { jeton: cible && cible.manque ? `${cible.manque.forge}|${cible.hote}` : '', jira: PP.vu.jira_url || '' };
  for (const el of $$('[data-besoin]', zone)) {
    const b = el.dataset.besoin;
    if (!besoins.includes(b) || (b in lie && el.dataset.lie !== lie[b])) el.remove();
  }
  for (const b of besoins) {
    if (zone.querySelector(`[data-besoin="${b}"]`)) continue;
    zone.insertAdjacentHTML('beforeend', PP_BESOIN_HTML[b](PP.vu, cible));
    if (b in lie) zone.lastElementChild.dataset.lie = lie[b];
    nouveau = true;
  }
  if (besoins.includes('choix-depot')) wireCombo(zone, 'pp-depot', async () => { await loadRepoOptions(); return repoOptions.map((r) => ({ value: r.id, label: r.project })); });
  PP.besoins = besoins;
  return nouveau;
}
/* Le premier champ demandé resté vide. */
function ppVide() {
  const requis = { jira: ['jira_url', 'jira_email', 'jira_token'], depot: ['depot_url'], jeton: ['jeton'], question: ['question'] };
  for (const b of PP.besoins) {
    for (const nom of requis[b] || []) { const c = ppChamp(nom); if (c && !String(c.value || '').trim()) return c; }
    if (b === 'choix-depot') { const c = PP.noeud.querySelector('.pp-depot'); if (c && !c.value) return PP.noeud.querySelector('[data-combo="pp-depot"]'); }
  }
  return null;
}

const ppRefus = (v) => new Error(tr(`onboard.pp.err.${v.refus}`, { hote: v.hote || v.jira_url || '' }));
const ppReconnaitre = (adresse) => api('/premier-pas/reconnaitre', { method: 'POST', body: { adresse } });

/* ---------- Avancer ---------- */

async function ppContinuer() {
  if (PP.occupe) return;
  const adresse = ppValeur('adresse');
  if (!adresse) { ppChamp('adresse').focus(); return; }
  /* SANS AGENT, RIEN À MONTRER DE VRAI : le lancement tomberait sur un rapport simulé. On le dit ici, avant de
     demander un jeton pour rien. */
  if (!agentPret() && !/^mergerie-equipe:/i.test(adresse)) { ppDire(tr('onboard.pp.err.agent'), true); return; }
  ppOccuper(true);
  ppDire(tr('onboard.pp.lecture'));
  try {
    const v = await ppReconnaitre(adresse);
    if (!v.genre) throw new Error(tr('onboard.pp.err.inconnu'));
    if (v.refus) throw ppRefus(v);
    /* L'INVITATION D'UN COLLÈGUE : pas de review à lancer, on rejoint. L'adresse, qu'on n'a pas tapée soi-même, est d'abord montrée et confirmée ;
       le rattachement de Réglages → Données partagées montre ensuite ce qui arrive et ce qui part. */
    if (v.genre === 'equipe') {
      ppDire('');
      closeBulk();
      const onglet = $('nav button[data-tab="admin"]');
      if (onglet) onglet.click();
      showAdminSub('datasync');
      partageRejoindre(v.url, { invitation: true });
      return;
    }
    PP.vu = v;
    ppPoserVu();
    ppBouton();

    // Ce qu'il faut demander, d'après ce qu'on sait à cet instant.
    const besoins = [];
    let cible = v.genre === 'ticket' ? null : v;
    if (v.genre === 'ticket') {
      if (v.manque.jira) besoins.push('jira');
      if (v.manque.depot) {
        besoins.push('depot');
        const urlDepot = ppValeur('depot_url');
        if (urlDepot) {
          cible = await ppReconnaitre(urlDepot);
          if (cible.genre !== 'depot') throw new Error(tr('onboard.pp.err.pas-un-depot'));
          if (cible.refus) throw ppRefus(cible);
        }
      } else if (v.depots_suivis > 1) besoins.push('choix-depot');
    }
    if (cible && cible.manque && cible.manque.forge) besoins.push('jeton');
    if (v.genre === 'depot') besoins.push('question');
    const nouveau = ppPoserBesoins(besoins, cible);
    const vide = ppVide();
    if (nouveau || vide) {
      ppDire(vide ? tr('onboard.pp.manque') : '');
      (vide || PP.noeud.querySelector('[data-pp-go]')).focus();
      return;
    }
    PP.cible = cible;
    await ppLancer(v, cible);
  } catch (e) {
    ppDire(explainError(e.message), true);
  } finally {
    ppOccuper(false);
  }
}

/* Vérifier le jeton AVANT de l'enregistrer : un jeton refusé ne remplace rien dans les réglages. */
async function ppConnecterForge(cible) {
  const jeton = ppValeur('jeton');
  ppDire(tr('onboard.pp.connexion'));
  if (cible.manque.forge === 'github') {
    // L'hôte part TOUJOURS avec le jeton : sans lui, le serveur viserait l'adresse GitHub déjà en réglages, quelle qu'elle soit.
    const corps = { github_token: jeton, github_url: cible.hote };
    await api('/github/test', { method: 'POST', body: corps });
    await api('/config', { method: 'PUT', body: corps });
  } else {
    const corps = { gitlab_url: cible.hote, access_token: jeton };
    await api('/gitlab/test', { method: 'POST', body: corps });
    await api('/config', { method: 'PUT', body: corps });
  }
}
async function ppConnecterJira(v) {
  const corps = { jira_url: ppValeur('jira_url') || v.jira_url, jira_email: ppValeur('jira_email'), jira_token: ppValeur('jira_token') };
  /* L'adresse de Jira a pu être TAPÉE (clé nue) : même règle que pour une adresse collée — https, ou ce poste. */
  let u = null;
  try { u = new URL(corps.jira_url); } catch { /* jugée ci-dessous */ }
  if (!u || !(u.protocol === 'https:' || (u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname)))) throw new Error(tr('onboard.pp.err.http', { hote: corps.jira_url }));
  ppDire(tr('onboard.pp.connexion'));
  await api('/jira/test', { method: 'POST', body: { ...corps, key: v.cle } });
  await api('/config', { method: 'PUT', body: corps });
}
/* Le dépôt visé, suivi : celui qui l'est déjà, sinon ajouté par la route des dépôts. Rend son id. */
async function ppSuivreDepot(cible) {
  if (cible.depot) return cible.depot.id;
  ppDire(tr('onboard.pp.ajout-depot', { project: cible.projet }));
  const r = await api('/repos', { method: 'POST', body: { url: cible.url_depot, project: cible.projet, forge: cible.forge } });
  return r.id;
}
const ppSlug = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean).slice(0, 6).join('-').slice(0, 40);

async function ppLancer(v, cible) {
  if (v.genre === 'ticket' && v.manque.jira) await ppConnecterJira(v);
  if (cible && cible.manque && cible.manque.forge) await ppConnecterForge(cible);
  let repoId;
  if (cible) repoId = await ppSuivreDepot(cible);
  else if (v.depots_suivis > 1) repoId = Number(PP.noeud.querySelector('.pp-depot').value);
  else { await loadRepoOptions(); repoId = (repoOptions[0] || {}).id; }
  if (!repoId) throw new Error(tr('onboard.pp.err.pas-un-depot'));

  if (v.genre === 'mr') {
    ppDire(tr('onboard.pp.lance.mr', { iid: v.iid }));
    const r = await api('/premier-pas/mr', { method: 'POST', body: { repo_id: repoId, iid: v.iid } });
    ppFini();
    toast(tr(r.job ? 'onboard.pp.fait.mr' : 'onboard.pp.fait.mr-deja', { iid: v.iid }));
    await rafraichirDemarrage();
    if (!r.job) { await navMrReport(r.mr.id); return; }
    await loadSegment('to_review');
    refreshStatus();
    ppAttendreRapport(r.mr.id);
    return;
  }
  if (v.genre === 'depot') {
    ppDire(tr('onboard.pp.lance.depot'));
    const s = await api('/tasks', { method: 'POST', body: { kind: 'explore', label: tr('onboard.pp.nom.depot'), prompt: ppValeur('question'), targets: [{ repo_id: repoId }] } });
    await api(`/tasks/${s.id}/run`, { method: 'POST', body: {} });
    ppFini();
    toast(tr('onboard.pp.fait.depot'));
    refreshStatus();
    rafraichirDemarrage();   // la forge et le dépôt viennent d'être réglés : leurs étapes se cochent
    await ouvrirSession(s.id, 'explore');
    return;
  }
  // Un ticket : son contexte fait la consigne, la session rend d'abord son plan — coder vient après, sur approbation.
  ppDire(tr('onboard.pp.lance.ticket', { key: v.cle }));
  /* La consigne est composée par le SERVEUR : ce qui vient de Jira y est balisé comme une donnée, pas comme une
     instruction — ici la session part sans que personne n'ait relu le ticket. */
  const ticket = await api('/premier-pas/ticket', { method: 'POST', body: { key: v.cle } });
  const slug = ppSlug(ticket.summary);
  const s = await api('/tasks', { method: 'POST', body: {
    kind: 'code', plan_first: true, jira_key: ticket.key, label: tr('onboard.pp.nom.ticket', { key: ticket.key }),
    prompt: ticket.prompt,
    commit_message: `${ticket.key} ${ticket.summary || ''}`.trim(),
    targets: [{ repo_id: repoId, branch: `feature/${ticket.key}${slug ? `-${slug}` : ''}` }],
  } });
  await api(`/tasks/${s.id}/run`, { method: 'POST', body: {} });
  ppFini();
  toast(tr('onboard.pp.fait.ticket', { key: ticket.key }));
  refreshStatus();
  rafraichirDemarrage();
  await ouvrirSession(s.id, 'code');
}
/* Parti : le champ se vide, les jetons saisis ne restent pas dans la page. */
function ppFini() {
  for (const c of $$('[data-pp]', PP.noeud)) c.value = '';
  PP.vu = null; PP.cible = null;
  ppPoserVu();
  ppBouton();
  ppDire('');
}

/* LA REVIEW EST PARTIE : quand elle a rendu son rapport, on l'ouvre — c'est lui, le premier résultat. Seulement si
   la personne est restée sur Reviews sans rien ouvrir d'autre : on ne tire personne hors de ce qu'il regarde. */
function ppAttendreRapport(mrId) {
  clearInterval(PP.suivi);
  const debut = Date.now();
  PP.suivi = setInterval(async () => {
    if (Date.now() - debut > 30 * 60 * 1000 || !$('#tab-review.active') || $$('.modal').some((m) => !m.hidden)) { clearInterval(PP.suivi); return; }
    let rangees;
    try { rangees = await api('/mrs?status=reviewed'); } catch { return; }
    if (!(rangees || []).some((m) => m.id === mrId)) return;
    clearInterval(PP.suivi);
    if ($('#tab-review.active') && !$$('.modal').some((m) => !m.hidden)) navMrReport(mrId);
  }, 2000);
}
