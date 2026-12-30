import { chromium } from '../../../../node_modules/playwright/index.mjs';
import path from 'node:path';
export const ICI = path.dirname(new URL(import.meta.url).pathname);
export const LANGUE = process.env.LANGUE === 'en' ? 'en' : 'fr';
export const TRAVAIL = path.join(ICI, '..', 'travail', LANGUE === 'en' ? 'review-en' : 'review');
export const BASE = 'http://127.0.0.1:4343';
export const LARGEUR = 1600; export const HAUTEUR = 900;
export async function ouvrir(options = {}) {
  const nav = await chromium.launch({ headless: true });
  const ctx = await nav.newContext({ viewport: { width: LARGEUR, height: HAUTEUR }, deviceScaleFactor: 1, locale: LANGUE === 'en' ? 'en-US' : 'fr-FR', colorScheme: 'dark', ...options });
  await ctx.addInitScript((l) => { try { localStorage.setItem('aidevtools_lang', l); localStorage.setItem('aidevtools_theme', 'dark'); } catch { /* indisponible */ } }, LANGUE);
  return { nav, ctx };
}
