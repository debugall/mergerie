'use strict';
/* MERGE REQUEST, on each repository of the perimeter: `open` (reuses an open one on the branch, never a
   duplicate), `ready` (the draft becomes ready), `comment` (the comment carrying this node's marker is updated
   rather than stacked). Outcomes: `fait`, `echec`. */
const forge = require('../lib/forge');
const { current } = require('../lib/deroule');
const { log } = require('../lib/journal');
const { t } = require('../lib/textes');
const { openMr } = require('./coder');

const linkOf = (perimetre) => (perimetre.find((p) => p.mr_url) || {}).mr_url || '';

async function open({ perimeter, title = '', draft = false, ticket = null }) {
  const perimetre = [];
  for (const p of perimeter || []) {
    const m = await openMr({ entry: p, ticket: title ? { key: '', summary: title } : ticket, summary: '', draft }); // eslint-disable-line no-await-in-loop
    perimetre.push({ ...p, mr_iid: m.iid, mr_url: m.url, brouillon: m.draft, titre: m.title });
  }
  if (!perimetre.length) log(t('mr.nothing'));
  return { issue: 'fait', outputs: { perimetre }, link: linkOf(perimetre) };
}

async function ready({ perimeter }) {
  const perimetre = [];
  for (const p of perimeter || []) {
    if (!p.mr_iid) { perimetre.push(p); continue; }
    await forge.markReady(p.projet, p.mr_iid); // eslint-disable-line no-await-in-loop
    log(t('mr.ready', { url: p.mr_url }));
    perimetre.push({ ...p, brouillon: false });
  }
  if (!perimetre.some((p) => p.mr_iid)) log(t('mr.nothing'));
  return { issue: 'fait', outputs: { perimetre }, link: linkOf(perimetre) };
}

async function comment({ perimeter, text }) {
  const { step } = current();
  for (const p of (perimeter || []).filter((x) => x.mr_iid)) {
    await forge.comment(p.projet, p.mr_iid, text, { marker: step.key }); // eslint-disable-line no-await-in-loop
    log(t('mr.commented', { url: p.mr_url }));
  }
  return { issue: 'fait', outputs: { perimetre: perimeter || [] }, link: linkOf(perimeter || []) };
}

module.exports = { open, ready, comment };
