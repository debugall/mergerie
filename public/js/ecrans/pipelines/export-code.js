'use strict';
/* Pipelines : « Exporter en code » (export-pipeline.md § 7.2). La modale choisit la forge et la langue du
   livrable, montre d'abord ce que le serveur en dit (`apercu=1`) — les nœuds retirés et pourquoi, les chemins
   qu'aucun test ne prouve, les commandes de vérification qui partent telles quelles, et les refus qui empêchent
   l'export — puis télécharge l'archive. Rien ne change sur le
   pipeline : l'export lit sa dernière version enregistrée. */

const PL_CODE = { uid: null, forge: 'gitlab', langue: 'fr', apercu: null, seq: 0 };

function plCodeListe(titre, items, rendu, classe) {
  if (!items.length) return '';
  return `<div class="pl-code-bloc ${classe}"><h4>${esc(titre)}</h4><ul>${items.map((x) => `<li>${rendu(x)}</li>`).join('')}</ul></div>`;
}
function plCodeRendre() {
  for (const r of $$('#plCodeModal input[name="plCodeForge"]')) r.checked = r.value === PL_CODE.forge;
  for (const r of $$('#plCodeModal input[name="plCodeLangue"]')) r.checked = r.value === PL_CODE.langue;
  const a = PL_CODE.apercu;
  const corps = $('#plCodeApercu');
  const bouton = $('#plCodeTelecharger');
  if (!a) { corps.innerHTML = `<p class="muted">${esc(tr('plui.code.chargement'))}</p>`; bouton.disabled = true; return; }
  if (a.erreur) { corps.innerHTML = `<p class="pl-code-erreur" role="alert">${esc(a.erreur)}</p>`; bouton.disabled = true; return; }
  const nomNoeud = (x) => `<strong>${esc(x.nom || x.cle || x.noeud || '')}</strong>`;
  corps.innerHTML = [
    `<p class="pl-code-nom">${esc(tr('plui.code.dossier', { nom: `${a.nom}.zip` }))}</p>`,
    plCodeListe(tr('plui.code.refus', { n: a.refus.length, count: a.refus.length }), a.refus, (x) => `${x.cle ? `${nomNoeud(x)} — ` : ''}${esc(x.raison)}`, 'pl-code-refus'),
    plCodeListe(tr('plui.code.retires', { n: a.retires.length, count: a.retires.length }), a.retires, (x) => `${nomNoeud(x)} — ${esc(x.raison)}`, 'pl-code-retires'),
    plCodeListe(tr('plui.code.non-prouves', { n: a.non_prouvees.length, count: a.non_prouvees.length }), a.non_prouvees, (x) => `${nomNoeud(x)} · ${esc(x.issue)} — ${esc(x.raison)}`, 'pl-code-non-prouves'),
    plCodeListe(tr('plui.code.verificateurs', { n: (a.verificateurs || []).length, count: (a.verificateurs || []).length }), a.verificateurs || [], (x) => `${nomNoeud(x)} — ${x.commandes.map((c) => `<code>${esc(c)}</code>`).join(' ')}`, 'pl-code-verificateurs'),
    !a.refus.length && !a.non_prouvees.length ? `<p class="pl-code-ok">${esc(tr('plui.code.tout-prouve'))}</p>` : '',
  ].join('');
  bouton.disabled = a.refus.length > 0;
}
const plCodeUrl = (apercu) => `/pipelines/${encodeURIComponent(PL_CODE.uid)}/export-code?forge=${PL_CODE.forge}&lang=${PL_CODE.langue}${apercu ? '&apercu=1' : ''}`;
async function plCodeCharger() {
  const seq = ++PL_CODE.seq;
  PL_CODE.apercu = null;
  plCodeRendre();
  let a;
  try { a = await api(plCodeUrl(true)); } catch (e) { a = { erreur: explainError(e.message) }; }
  if (seq !== PL_CODE.seq) return;
  PL_CODE.apercu = a;
  plCodeRendre();
}
function plCodeFermer() { const m = $('#plCodeModal'); if (m) m.hidden = true; PL_CODE.seq += 1; }

PL_ACTIONS.code = (b) => {
  const p = PL.pipelines.find((x) => x.uid === b.dataset.uid);
  PL_CODE.uid = b.dataset.uid;
  PL_CODE.langue = readLang() === 'en' ? 'en' : 'fr';
  $('#plCodeTitre').textContent = tr('plui.code.titre', { nom: p ? p.name : '' });
  $('#plCodeModal').hidden = false;
  return plCodeCharger();
};
/* La forge et la langue : deux groupes de boutons radio ; chaque changement relit l'aperçu. */
onEl($('#plCodeModal'), 'change', (ev) => {
  const r = ev.target;
  if (r.name === 'plCodeForge') PL_CODE.forge = r.value;
  else if (r.name === 'plCodeLangue') PL_CODE.langue = r.value;
  else return;
  plCodeCharger();
});
PL_ACTIONS['code-fermer'] = () => plCodeFermer();
/* Le téléchargement passe par fetch : un refus arrivé entre l'aperçu et le clic se dit dans la modale, au lieu
   d'enregistrer sa réponse JSON sous le nom de l'archive. */
PL_ACTIONS['code-telecharger'] = async (b) => {
  b.disabled = true;
  try {
    const res = await fetch(`/api${plCodeUrl(false)}`, { cache: 'no-store', headers: { 'X-Mergerie-Lang': readLang() } });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      PL_CODE.apercu = Array.isArray(d.refus) ? { ...(PL_CODE.apercu || {}), refus: d.refus } : { erreur: explainError(d.error || String(res.status)) };
      plCodeRendre();
      return;
    }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(PL_CODE.apercu && PL_CODE.apercu.nom) || 'pipeline'}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    toast(tr('plui.code.telecharge'));
  } catch (e) { toast(explainError(e.message), true); } finally { b.disabled = !!(PL_CODE.apercu && (PL_CODE.apercu.erreur || (PL_CODE.apercu.refus || []).length)); }
};
fermerAuFond('#plCodeModal', plCodeFermer, { salissable: false });
