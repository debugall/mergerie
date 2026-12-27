/* REPÉRAGE : joue les trois chemins sans tenir la pose et photographie chaque écran (travail/premier-pas/reperage/),
   pour retrouver un sélecteur quand l'application a bougé. À lancer sur un plateau neuf (`./relance.sh`).
   L'ordre est celui du film — dépôt, ticket, merge request : l'assistant se retire après la première review. */
import fs from 'node:fs';
import path from 'node:path';
import { ouvrir, api, jobsFinis, dors, P, TRAVAIL } from './lib.mjs';

const D = path.join(TRAVAIL, 'reperage');
fs.mkdirSync(D, { recursive: true });
const { nav, ctx } = await ouvrir();
const page = await ctx.newPage();
page.on('pageerror', (e) => console.error('ERREUR PAGE :', e.message));
const photo = (nom) => page.screenshot({ path: path.join(D, `${nom}.png`) });
const PP = '#toReviewList .pp';
const repos = () => page.waitForFunction(() => { const f = document.querySelector('#toReviewList .pp'); return f && !f.classList.contains('pp-occupe'); });
const boutons = async (racine) => console.log(await page.locator(racine).first().evaluate((c) => [...c.querySelectorAll('button, a, textarea, input, summary, details')].filter((e) => e.offsetParent).map((e) => `${e.tagName[0]}[${[...e.attributes].filter((a) => a.name.startsWith('data-') || a.name === 'id' || a.name === 'class').map((a) => a.name + (a.value ? `=${a.value.slice(0, 26)}` : '')).join(' ')}] ${(e.textContent || e.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 40)}`).join('\n')));
const versAssistant = async () => {
  await page.locator('nav button[data-tab="review"]').click();
  await page.evaluate(() => loadSegment('to_review'));
  await page.waitForSelector(`${PP} [data-pp="adresse"]`, { timeout: 15000 });
};

await page.goto(P.base, { waitUntil: 'domcontentloaded' });
await page.waitForSelector(`${PP} [data-pp="adresse"]`);
await photo('00-vierge');

// Le dépôt
await page.fill(`${PP} [data-pp="adresse"]`, `${P.forge}/${P.projet}`);
await page.click(`${PP} [data-pp-go]`);
await page.waitForSelector(`${PP} [data-besoin="jeton"]`); await repos();
await photo('01-jeton-question');
await page.fill(`${PP} [data-pp="jeton"]`, P.jetonForge);
await page.click(`${PP} [data-pp-go]`);
await page.waitForSelector('#tab-task.active', { timeout: 30000 });
await dors(1200); await photo('02-exploration-partie');
await jobsFinis(); await dors(2500); await photo('03-reponse');
console.log('— carte d’exploration :'); await boutons('#taskList .card');

// Le ticket
await versAssistant();
await page.fill(`${PP} [data-pp="adresse"]`, `${P.forge}/browse/${P.ticket}`);
await page.click(`${PP} [data-pp-go]`);
await page.waitForSelector(`${PP} [data-besoin="jira"]`); await repos();
await photo('04-jira');
await page.fill(`${PP} [data-pp="jira_email"]`, 'lea@boutique.test');
await page.fill(`${PP} [data-pp="jira_token"]`, 'jeton-jira');
await page.click(`${PP} [data-pp-go]`);
for (let k = 0; k < 120 && (await api('GET', '/api/tasks')).body.length < 2; k += 1) await dors(250);
await page.waitForSelector('#tab-task.active', { timeout: 30000 });
await dors(1200); await photo('05-session-partie');
await jobsFinis(); await dors(2500); await photo('06-plan');
console.log('— cartes :', await page.locator('#taskList .card').count()); await boutons('#taskList');

// La merge request
await versAssistant();
await page.fill(`${PP} [data-pp="adresse"]`, `${P.forge}/${P.projet}/-/merge_requests/${P.mr}`);
await page.click(`${PP} [data-pp-go]`);
await dors(1500); await photo('07-review-partie');
await page.waitForFunction(() => /^#\/reviews\/\d+/.test(location.hash), null, { timeout: 120000 });
await dors(2500); await photo('08-rapport');
console.log('appels agent:', fs.readFileSync(path.join(P.agentDir, 'appels.ndjson'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).genre).join(', '));
console.log((await api('GET', '/api/tasks')).body.map((t) => `${t.id} ${t.kind} ${t.status}`).join(' | '));
await nav.close();
