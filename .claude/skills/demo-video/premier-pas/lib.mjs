import { chromium } from '../../../../node_modules/playwright/index.mjs';
import fs from 'node:fs';
import path from 'node:path';
export const ICI = path.dirname(new URL(import.meta.url).pathname);
export const TRAVAIL = path.join(ICI, '..', 'travail', 'premier-pas');
export const PLATEAU = '/tmp/mergerie-premier-pas';
export const P = JSON.parse(fs.readFileSync(path.join(PLATEAU, 'plateau.json'), 'utf8'));
export const LARGEUR = 1600; export const HAUTEUR = 900;
export const api = async (method, chemin, body) => {
  const r = await fetch(P.base + chemin, { method, headers: { Authorization: `Bearer ${P.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* texte */ }
  return { status: r.status, body: j, text: t };
};
export const dors = (ms) => new Promise((r) => setTimeout(r, ms));
export async function jobsFinis(ms = 90000) {
  const fin = Date.now() + ms; await dors(400);
  for (;;) { const b = (await api('GET', '/api/jobs/current')).body; if (b && !b.running && !b.queued) return; if (Date.now() > fin) throw new Error('job sans fin'); await dors(250); }
}
export async function ouvrir(options = {}) {
  const nav = await chromium.launch({ headless: true });
  const ctx = await nav.newContext({ viewport: { width: LARGEUR, height: HAUTEUR }, deviceScaleFactor: 1, locale: 'fr-FR', colorScheme: 'dark', ...options });
  await ctx.addInitScript(() => { try { localStorage.setItem('aidevtools_lang', 'fr'); localStorage.setItem('aidevtools_theme', 'dark'); } catch { /* indisponible */ } });
  return { nav, ctx };
}
