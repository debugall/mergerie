'use strict';
/* LE 👍 SUR LA MERGE REQUEST, posé SUR LA FORGE (award emoji `thumbsup` GitLab, réaction `+1`
   GitHub) — un « pour moi c'est bon » plus léger qu'une approbation.

   On demande un ÉTAT VOULU (`on`), pas une bascule : deux clics rapprochés, ou un écran resté
   ouvert pendant qu'on posait le pouce depuis la forge, ne doivent pas l'enlever par surprise.
   On relit l'état sur la forge avant d'écrire, puis après : ce que l'écran affiche est ce que la
   forge rend, jamais ce qu'on suppose avoir fait. Le compte relu remplace `mr.upvotes`, que la
   carte affiche, pour qu'elle dise la même chose que le détail sans attendre la découverte. */
const db = require('../db');
const forge = require('../forge');
const { t } = require('../core/i18n');

function memoriserCompte(mr, etat) {
  db.prepare('UPDATE mr SET upvotes = ? WHERE id = ?').run(etat.count, mr.id);
}

async function etatPouce(cfg, mr, me) {
  return forge.clientFor(mr).mrThumbs(cfg, mr.project, mr.iid, me);
}

async function poserPouce(cfg, mr, me, on) {
  const client = forge.clientFor(mr);
  const label = forge.label(mr);
  if (!me) throw new Error(t('err.pouce.qui', { forge: label }));
  try {
    const avant = await client.mrThumbs(cfg, mr.project, mr.iid, me);
    if (on && !avant.byMe) await client.addMrThumb(cfg, mr.project, mr.iid);
    else if (!on && avant.byMe && avant.myId) await client.removeMrThumb(cfg, mr.project, mr.iid, avant.myId);
    const apres = await client.mrThumbs(cfg, mr.project, mr.iid, me);
    memoriserCompte(mr, apres);
    return apres;
  } catch (e) {
    throw new Error(t(on ? 'err.pouce.pose' : 'err.pouce.retrait', { forge: label, detail: e.message }));
  }
}

module.exports = { etatPouce, poserPouce, memoriserCompte };
