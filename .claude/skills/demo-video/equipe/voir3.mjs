import { ouvrir, poste, dors } from './lib.mjs';
const S = '/private/tmp/claude-501/s/702053616925/scratchpad/film';
const { nav, ctx } = await ouvrir({ viewport: { width: 1600, height: 1700 } });
const page = await ctx.newPage();
const p = poste(process.argv[2] || 'lea');
await page.goto(p.base, { waitUntil: 'networkidle' });
await page.locator('nav button[data-tab="task"]').click();
await dors(1500);
for (const sel of (process.argv[4] || '').split(';').filter(Boolean)) { await page.locator(sel).first().click(); await dors(1200); }
await page.screenshot({ path: `${S}/${process.argv[3] || 'vue'}.png` });
console.log(await page.locator('#taskList .card').first().evaluate((c) => [...c.querySelectorAll('button, a, textarea, input, summary')].filter((e) => e.offsetParent).map((e) => e.tagName[0] + '[' + [...e.attributes].filter((a) => a.name.startsWith('data-') || a.name === 'id').map((a) => a.name + (a.value ? '=' + a.value.slice(0, 18) : '')).join(' ') + '] ' + (e.textContent || e.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 40)).join('\n')));
await nav.close();
