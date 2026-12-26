import { chromium } from '../../../../node_modules/playwright/index.mjs';
import fs from 'node:fs';
import path from 'node:path';
export const ICI = path.dirname(new URL(import.meta.url).pathname);
export const LANGUE = process.env.LANGUE === 'en' ? 'en' : 'fr';
export const TRAVAIL = path.join(ICI, '..', 'travail', LANGUE === 'en' ? 'equipe-en' : 'equipe');
export const PLATEAU = '/tmp/mergerie-film';
export const P = JSON.parse(fs.readFileSync(path.join(PLATEAU, 'plateau.json'), 'utf8'));
if ((P.langue || 'fr') !== LANGUE) throw new Error(`le plateau est monté en ${P.langue || 'fr'}, le film demandé en ${LANGUE} : LANGUE=${LANGUE} ./relance.sh`);
export const LARGEUR = 1600; export const HAUTEUR = 900;
export const poste = (cle) => {
  const p = P.postes.find((x) => x.cle === cle);
  p.api = async (method, chemin, body) => {
    const r = await fetch(p.base + chemin, { method, headers: { Authorization: `Bearer ${p.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* texte */ }
    return { status: r.status, body: j, text: t };
  };
  return p;
};
export const dors = (ms) => new Promise((r) => setTimeout(r, ms));
export async function jobsFinis(p, ms = 90000) {
  const fin = Date.now() + ms; await dors(400);
  for (;;) { const b = (await p.api('GET', '/api/jobs/current')).body; if (b && !b.running && !b.queued) return; if (Date.now() > fin) throw new Error('job sans fin'); await dors(250); }
}
export async function synchro() { for (let k = 0; k < 2; k += 1) for (const c of ['lea', 'claire', 'ali']) await poste(c).api('POST', '/api/data-sync/now'); }
export async function ouvrir(options = {}) {
  const nav = await chromium.launch({ headless: true });
  const ctx = await nav.newContext({ viewport: { width: LARGEUR, height: HAUTEUR }, deviceScaleFactor: 1, locale: LANGUE === 'en' ? 'en-US' : 'fr-FR', colorScheme: 'dark', ...options });
  await ctx.addInitScript((l) => { try { localStorage.setItem('aidevtools_lang', l); localStorage.setItem('aidevtools_theme', 'dark'); } catch { /* indisponible */ } }, LANGUE);
  return { nav, ctx };
}
