// Visual smoke test: node scripts/shots.mjs [url] [outdir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import assert from 'node:assert/strict';

const url = process.argv[2] || 'http://localhost:5173/';
const out = process.argv[3] || 'shots';
const seed = process.env.SEED || '4242';
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'], headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (m) => { if (/^(EV|LANDCRASH)/.test(m.text())) console.log(m.text()); else if ((m.type() === 'error' || m.type() === 'warning') && !/Clock|PCFSoft/.test(m.text())) errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
await page.goto(`${url}?capture&seed=${seed}`);
await page.evaluate((n) => { localStorage.clear(); if (n) localStorage.setItem('sledline:riders', n); }, process.env.RIDERS || '');
await page.goto(`${url}?capture&seed=${seed}`);
await page.waitForTimeout(2500);
await page.screenshot({ path: `${out}/1-edit-empty.png` });

// Authored test route, independent of the terrain in the empty build lane.
if (process.env.MIX) await page.evaluate(() => { window.MIX = 1; });
const info = await page.evaluate(() => {
  const S = window.__sledline;
  const c = S.course;
  const pts = [];
  pts.push([c.start.x, c.start.y]);
  for (let x = c.startX + 0.6; x < c.finishX; x += 0.6) {
    const envelope = Math.min(1, (x - c.startX) / 15, (c.finishX - x) / 15);
    pts.push([x, c.baseAt(x) + Math.sin(x * 0.09) * envelope * 1.2]);
  }
  pts.push([c.finish.x, c.finish.y], [c.finish.x + 6, c.heightAt(c.finish.x + 6, 0)]);
  S.sim.on((t, r, a) => { if (t === 'crash' || t === 'fall') console.log('EV', t, r.i, Math.round(r.sled.p.x), r.sled.impact.toFixed(1), r.air.toFixed(2)); });
  if (window.MIX) {
    const types = ['static', 'boost', 'static', 'bounce', 'antigrav'];
    const n = 60;
    for (let i = 0, k = 0; i < pts.length - 1; i += n, k++) S.lines.addStroke(types[k % types.length], pts.slice(i, i + n + 1));
  } else S.lines.addStroke(window.DEMO_TYPE || 'static', pts);
  S.rebuildCaps();
  return { features: c.features.map((f) => f.type + '@' + Math.round(f.xa)), finishX: c.finishX, stars: c.stars.length };
});
console.log(info);
await page.waitForTimeout(500);
await page.screenshot({ path: `${out}/2-edit-line.png` });
await page.evaluate(() => window.__sledline.setMode('play'));
await page.waitForTimeout(700);
await page.mouse.click(720, 520);
console.log('pick after click', await page.evaluate(() => window.__sledline.race.pick));
for (const [i, s] of [[3, 2], [4, 7], [5, 9], [6, 18]]) {
  await page.waitForTimeout(s * 1000 - (i > 3 ? 0 : 0));
  await page.screenshot({ path: `${out}/${i}-play.png` });
  const st = await page.evaluate(() => {
    const S = window.__sledline;
    return S.sim.riders.map((r) => `${r.state[0]}${Math.round(r.sled.p.x)}`).join(' ') + ` | stars ${S.run.stars} fin ${S.run.finished} crash ${S.run.crashes}`;
  });
  console.log(i, st);
}
await page.evaluate(() => window.__sledline.setMode('play'));
await page.waitForFunction(() => window.__sledline.race.order.length > 0, null, { timeout: 60000, polling: 50 });
await page.waitForTimeout(400);
await page.screenshot({ path: `${out}/9-winner.png` });
console.log('podium', await page.evaluate(() => window.__sledline.race.order.slice(0, 3).map((r) => r.name + ' ' + r.finishTime.toFixed(2)).join(', ')));
await page.evaluate(() => { window.__sledline.camMode = 3; });
await page.waitForTimeout(1500);
await page.screenshot({ path: `${out}/7-overview.png` });
await page.waitForFunction(() => window.__sledline.run.resultsShown, null, { timeout: 60000 });
await page.waitForTimeout(400);
await page.screenshot({ path: `${out}/8-results.png` });
const fps = await page.evaluate(() => new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 2000) requestAnimationFrame(f); else res(n / 2); }; requestAnimationFrame(f); }));
console.log('fps', fps);
console.log(errors.slice(0, 20).join('\n') || 'no console errors');
assert.equal(errors.length, 0, errors.join('\n'));
assert.ok(await page.evaluate(() => window.__sledline.race.order.length > 0), 'the authored course must reach the finish');
await browser.close();
