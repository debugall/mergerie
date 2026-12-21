'use strict';
/* LA POLITIQUE DE SÉCURITÉ DE L'ORGANISATION, VUE DE N'IMPORTE QUEL ÉCRAN (secu_action_plan.md, P0).
 *
 * Le badge d'en-tête dit « Politique appliquée » ou « Poste non conforme » ; le bandeau explique le
 * mode restreint (consultation seule) ou annonce l'expiration à J-14. Sans politique — l'usage
 * ordinaire —, rien ne s'affiche. Le serveur la relit toutes les 5 minutes : on la redemande
 * chaque minute, une lecture qui ne coûte rien. */
(() => {
  const dateCourte = (iso) => { try { return new Date(iso).toLocaleDateString(); } catch { return iso; } };
  const afficher = (p) => {
    const badge = $('#politiqueBadge');
    const bandeau = $('#politiqueBanner');
    if (!badge || !bandeau) return;
    const etat = p && p.etat;
    badge.hidden = !etat || etat === 'absente';
    badge.dataset.etat = etat || '';
    badge.textContent = etat === 'restreint' ? tr('ui.policy.nonconform') : tr('ui.policy.applied');
    badge.title = p && p.version ? tr('ui.policy.tip', { version: p.version, date: dateCourte(p.expire_le) }) : '';
    let texte = '';
    if (etat === 'restreint') {
      texte = tr('ui.policy.restricted', { reason: tr(`err.politique.raison.${p.raison}`) });
      bandeau.dataset.niveau = 'restreint';
    } else if (etat === 'appliquee' && p.coffre_requis) {
      // P8 : une seule cause, dite une fois — pas une erreur dans chaque écran qui appelle une forge.
      texte = tr('err.politique.coffre-obligatoire');
      bandeau.dataset.niveau = 'alerte';
    } else if (etat === 'appliquee' && p.agent_bloque) {
      // Une configuration de l'agent que la politique refuse : chaque lancement le serait (P1).
      texte = tr(`err.politique.agent.${p.agent_bloque.motif}`, { detail: p.agent_bloque.detail });
      bandeau.dataset.niveau = 'alerte';
    } else if (etat === 'appliquee' && p.verif_bloque) {
      // P4 : l'isolation des vérificateurs exigée ne peut pas tenir sur ce poste — chaque run serait refusé.
      texte = tr(p.verif_bloque.raison === 'limites-systemd' ? 'err.politique.limites-systemd' : `err.politique.isolation.${p.verif_bloque.raison}`);
      bandeau.dataset.niveau = 'alerte';
    } else if (etat === 'appliquee' && p.expiration_proche) {
      texte = tr('ui.policy.expiring', { n: p.jours_restants });
      bandeau.dataset.niveau = 'alerte';
    } else if (etat === 'appliquee' && (p.jetons || []).some((j) => j.valide === false || j.expire_bientot)) {
      // P8 : un jeton de forge refusé (révoqué ?) ou qui expire sous 14 jours.
      const j = p.jetons.find((x) => x.valide === false) || p.jetons.find((x) => x.expire_bientot);
      texte = j.valide === false ? tr('ui.policy.token-rejected', { forge: j.forge }) : tr('ui.policy.token-expiring', { forge: j.forge, n: j.jours_restants });
      bandeau.dataset.niveau = 'alerte';
    } else if (etat === 'appliquee' && p.tls && p.tls.retirees.length) {
      // B2 : une variable qui coupait la vérification TLS, ignorée sous la politique — un écart à corriger.
      texte = tr('ui.policy.tls-removed', { vars: p.tls.retirees.join(', ') });
      bandeau.dataset.niveau = 'alerte';
    }
    $('#politiqueBannerText').textContent = texte;
    bandeau.hidden = !texte;
  };
  const charger = () => api('/politique').then(afficher).catch(() => { /* hors ligne : le prochain tour réessaiera */ });
  charger();
  setInterval(charger, 60000);
})();
