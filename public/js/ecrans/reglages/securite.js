'use strict';
// @expose secuProposerCoffre
/* RÉGLAGES → SÉCURITÉ : le coffre des jetons (mot de passe maître) et la 2FA (src/data/coffre.js).
   Chaque action ouvre son petit formulaire ; un seul à la fois. Activer, désactiver, changer le mot de
   passe et la 2FA rendent l'état, que l'on redessine. Verrouiller recharge la page : le serveur sert
   alors la page de connexion. */
const SECU = { etat: null, proposer: false };
const SECU_FORMS = ['#secuFormActiver', '#secuFormDesactiver', '#secuFormMdp', '#secuFormTotp', '#secuFormTotpOff', '#secuFormOublier'];

function secuOuvrir(sel) {
  for (const f of SECU_FORMS) { const el = $(f); el.hidden = f !== sel; if (f !== sel) el.reset(); }
  const el = sel && $(sel);
  if (el) { const champ = el.querySelector('input'); if (champ) champ.focus(); }
}
function secuRendre(e) {
  SECU.etat = e;
  const actif = !!e.actif;
  $('#secuEtat').textContent = tr(actif ? (e.totp ? 'settings.security.state.on-totp' : 'settings.security.state.on') : 'settings.security.state.off');
  $('#secuEtat').classList.toggle('on', actif);
  $('#secuActiver').hidden = actif;
  for (const id of ['#secuDesactiver', '#secuChanger', '#secuVerrouiller']) $(id).hidden = !actif;
  $('#secuTotp').checked = !!e.totp;
  $('#secuTotp').disabled = !actif;
  /* Venu de l'assistant de démarrage : le formulaire s'ouvre de lui-même, une fois l'état connu. */
  const proposer = SECU.proposer && !actif;
  SECU.proposer = false;
  secuOuvrir(proposer ? '#secuFormActiver' : null);
}
/* L'assistant de démarrage propose le coffre : au prochain affichage du panneau, « Protéger les tokens » est déjà
   ouvert. Un drapeau, pas un appel direct — `showAdminSub` recharge l'état, et son rendu refermerait le formulaire. */
function secuProposerCoffre() { SECU.proposer = true; }
async function loadSecurite() {
  try { secuRendre(await api('/coffre')); } catch (e) { $('#secuEtat').textContent = explainError(e.message); }
}
/* Envoie un formulaire du panneau : ses champs nommés, tels quels. */
async function secuEnvoyer(form, chemin, succes) {
  const corps = Object.fromEntries(new FormData(form).entries());
  const bouton = form.querySelector('button[type="submit"]');
  bouton.disabled = true;
  try {
    const e = await api(chemin, { method: 'POST', body: corps });
    secuRendre(e);
    if (succes) toast(tr(succes));
    // L'assistant de démarrage proposait peut-être le coffre : il n'a plus à le faire (ou doit le refaire).
    if (typeof rafraichirDemarrage === 'function') rafraichirDemarrage();
  } catch (err) { toast(explainError(err.message), true); } finally { bouton.disabled = false; }
}

onEl($('#secuActiver'), 'click', () => secuOuvrir('#secuFormActiver'));
onEl($('#secuDesactiver'), 'click', () => secuOuvrir('#secuFormDesactiver'));
onEl($('#secuChanger'), 'click', () => secuOuvrir('#secuFormMdp'));
onEl($('#secuVerrouiller'), 'click', async () => {
  try { await api('/coffre/verrouiller', { method: 'POST' }); location.reload(); } catch (e) { toast(explainError(e.message), true); }
});
onEl($('#sub-security'), 'click', (e) => { if (e.target.closest('[data-secu-annuler]')) { secuOuvrir(null); if (SECU.etat) $('#secuTotp').checked = !!SECU.etat.totp; } });
onEl($('#secuFormActiver'), 'submit', (e) => { e.preventDefault(); secuEnvoyer(e.target, '/coffre/activer', 'settings.security.toast.enabled'); });
onEl($('#secuFormDesactiver'), 'submit', (e) => { e.preventDefault(); secuEnvoyer(e.target, '/coffre/desactiver', 'settings.security.toast.disabled'); });
onEl($('#secuFormMdp'), 'submit', (e) => { e.preventDefault(); secuEnvoyer(e.target, '/coffre/mot-de-passe', 'settings.security.toast.password'); });
onEl($('#secuFormTotp'), 'submit', (e) => { e.preventDefault(); secuEnvoyer(e.target, '/coffre/totp/activer', 'settings.security.toast.totp-on'); });
onEl($('#secuFormTotpOff'), 'submit', (e) => { e.preventDefault(); secuEnvoyer(e.target, '/coffre/totp/desactiver', 'settings.security.toast.totp-off'); });
/* « OUBLIER CE POSTE » (P8) : la liste des jetons à révoquer s'affiche à la place du formulaire. Le jeton local est
   renouvelé juste après la réponse : on laisse le temps de lire, la prochaine requête rechargera la page. */
onEl($('#secuOublier'), 'click', () => { $('#secuOubliResultat').hidden = true; secuOuvrir('#secuFormOublier'); });
onEl($('#secuFormOublier'), 'submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const bouton = form.querySelector('button[type="submit"]');
  bouton.disabled = true;
  try {
    const r = await api('/securite/oublier', { method: 'POST', body: { phrase: new FormData(form).get('phrase') } });
    secuOuvrir(null);
    $('#secuOubliListe').innerHTML = (r.revoquer || []).length
      ? r.revoquer.map((x) => `<li>${esc(x.quoi)}${x.url ? ` — <a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener noreferrer">${esc(x.url)}</a>` : ''}</li>`).join('')
      : `<li class="muted">${esc(tr('settings.security.forget.none'))}</li>`;
    $('#secuOubliResultat').hidden = false;
  } catch (err) { toast(explainError(err.message), true); } finally { bouton.disabled = false; }
});
/* La case de la 2FA n'agit pas d'elle-même : cochée, elle montre le QR code à valider ; décochée, elle
   demande le mot de passe. Elle ne change d'état qu'une fois le serveur d'accord. */
onEl($('#secuTotp'), 'change', async (e) => {
  const voulu = e.target.checked;
  e.target.checked = !!(SECU.etat && SECU.etat.totp);
  if (!voulu) { secuOuvrir('#secuFormTotpOff'); return; }
  try {
    const p = await api('/coffre/totp/preparer', { method: 'POST' });
    $('#secuQr').innerHTML = p.svg;   // SVG fabriqué par le serveur à partir de l'adresse otpauth://
    $('#secuSecret').textContent = p.secret.replace(/(.{4})/g, '$1 ').trim();
    secuOuvrir('#secuFormTotp');
  } catch (err) { toast(explainError(err.message), true); }
});

/* APRÈS UNE RÉINITIALISATION depuis la page de connexion, l'écran s'ouvre sur Réglages → Git : les jetons
   sont à ressaisir, et c'est là qu'est le premier. Lu une fois, la page chargée — après le démarrage, qui
   rouvre le dernier onglet. */
window.addEventListener('load', async () => {
  try {
    const e = await api('/coffre');
    if (!e.ressaisir) return;
    await api('/coffre/ressaisir-vu', { method: 'POST' });
    navTab('admin'); showAdminSub('gitcfg'); toast(tr('settings.security.toast.reset'), true);
  } catch { /* best-effort */ }
});
