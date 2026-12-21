// Plays Sledline with emulated multi-touch on phone and tablet sizes.
//   npm run dev -- --port 5240   then   npm run check:touch [outdir]
// URL=... checks another copy (such as the live site); ONLY=phone-portrait limits devices.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DEVICES, launch, openDevice, strokes, toScreen } from './touch-lib.mjs';

const out = process.argv[2] || 'shots/touch';
fs.mkdirSync(out, { recursive: true });
const browser = await launch();
const names = process.env.ONLY ? process.env.ONLY.split(',') : Object.keys(DEVICES);

// visible controls must be on screen, finger sized and not on top of each other
const layout = (page) => page.evaluate(() => {
  const seen = (e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const box = (e) => e.getBoundingClientRect();
  const bad = [];
  const modal = [...document.querySelectorAll('.card')].find(seen);
  for (const b of (modal || document).querySelectorAll('button')) {
    if (!seen(b) || b.closest('#toast') || b.classList.contains('gone') || b.disabled) continue;
    const r = box(b), n = b.id || b.className;
    if (r.width < 36 || r.height < 40) bad.push(`${n} is ${Math.round(r.width)}x${Math.round(r.height)}`);
    if (r.left < 0 || r.top < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) bad.push(`${n} is off screen`);
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    if (hit && !b.contains(hit)) bad.push(`${n} is covered by ${hit.id || hit.className}`);
  }
  if (!modal) {
    const panels = ['brand', 'stats', 'corner', 'board', 'toolbar', 'playbar', 'hint'].map((i) => document.getElementById(i)).filter(seen);
    for (const a of panels) for (const b of panels) {
      if (a.id >= b.id || getComputedStyle(a).opacity === '0' || getComputedStyle(b).opacity === '0') continue;
      const p = box(a), q = box(b);
      if (p.left < q.right && q.left < p.right && p.top < q.bottom && q.top < p.bottom) bad.push(`${a.id} overlaps ${b.id}`);
    }
  }
  return bad;
});

for (const name of names) {
  const { d, page, errors, touch, context } = await openDevice(browser, name);
  const shot = (s) => page.screenshot({ path: `${out}/${name}-${s}.png`, scale: 'css' });
  const ok = async (what) => assert.deepEqual(await layout(page), [], `${name}: ${what} layout`);
  const pause = (ms) => page.waitForTimeout(ms);
  const drag = async (a, b, n = 12) => {
    for (let i = 1; i <= n; i++) { await touch('touchMove', [[a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]]); await pause(16); }
  };
  const start = await page.evaluate(() => [window.__sledline.course.start.x, window.__sledline.course.start.y]);
  const cam = () => page.evaluate(() => ({ ...window.__sledline.editCam }));
  await ok('editor');
  await shot('1-editor');

  // two fingers pan and zoom without leaving a mark, and keep the spot between them still
  const mid = [d.width * 0.5, d.height * 0.45];
  const before = await cam();
  await touch('touchStart', [[mid[0] - 40, mid[1]]]);
  await pause(40);
  await touch('touchStart', [[mid[0] - 40, mid[1]], [mid[0] + 40, mid[1]]]);
  for (let i = 1; i <= 10; i++) { await touch('touchMove', [[mid[0] - 40 - i * 5, mid[1]], [mid[0] + 40 + i * 5, mid[1]]]); await pause(16); }
  await touch('touchEnd', []);
  const zoomed = await cam();
  assert.ok(zoomed.dist < before.dist * 0.6, `${name}: pinch zooms`);
  const k = (c) => (2 * c.dist * Math.tan((16 * Math.PI) / 180)) / d.height;
  const under = (c) => c.cy - (mid[1] - d.height / 2) * k(c);
  assert.ok(Math.abs(under(before) - under(zoomed)) < 0.5, `${name}: pinch stays anchored`);
  assert.equal((await strokes(page)).length, 0, `${name}: pinching draws nothing`);

  // pausing at the end of a rough line rules it straight
  await page.evaluate(() => window.__sledline.loadMountain(4242));
  await pause(700);
  let s = await toScreen(page, start);
  await touch('touchStart', [s]);
  const dx = Math.min(90, d.width * 0.2);
  for (let i = 1; i <= 12; i++) { await touch('touchMove', [[s[0] + (dx * i) / 12, s[1] + 20 * (i / 12) + Math.sin(i) * 2]]); await pause(16); }
  await pause(700);
  await touch('touchEnd', []);
  let st = await strokes(page);
  assert.equal(st.length, 1);
  {
    // past the eased run-off from the start deck (START_EASE, 4 m)
    const p = st[0].pts.filter(([x]) => x >= start[0] + 4), [ax, ay] = p[0], [bx, by] = p.at(-1);
    const bow = Math.max(...p.map(([x, y]) => Math.abs((x - ax) * (by - ay) - (y - ay) * (bx - ax)) / Math.hypot(bx - ax, by - ay)));
    assert.ok(bow < 0.03, `${name}: hold straightens (bow ${bow})`);
  }
  // an eraser pinch must not eat the line
  await page.locator('[data-tool="eraser"]').tap();
  const on = await toScreen(page, st[0].pts[Math.floor(st[0].pts.length / 2)]);
  await touch('touchStart', [on]);
  await pause(400); // a slow second finger
  await touch('touchStart', [on, [on[0] + 60, on[1] + 60]]);
  await touch('touchMove', [on, [on[0] + 70, on[1] + 70]]);
  await touch('touchEnd', []);
  assert.deepEqual(await strokes(page), st, `${name}: pinching with the eraser keeps the route`);
  await page.locator('[data-tool="static"]').tap();
  await page.locator('#btn-undo').tap();
  assert.equal((await strokes(page)).length, 0);

  // one finger, start to finish: move to the edge, then hold
  await page.evaluate(() => window.__sledline.loadMountain(4242));
  await pause(700);
  s = await toScreen(page, start);
  const edge = [d.width - 14, Math.min(s[1] + d.height * 0.12, d.height * 0.6)];
  await touch('touchStart', [s]);
  await drag(s, edge, 20);
  await pause(2500);
  await shot('2-drawing');
  const t0 = Date.now();
  for (let i = 0; i < 400 && await page.evaluate(() => document.body.classList.contains('drawing')); i++) {
    await touch('touchMove', [[edge[0], edge[1] + Math.sin(i / 9) * d.height * 0.02]]); // a living hand, with a few rollers
    await pause(60);
  }
  await touch('touchEnd', []);
  const secs = (Date.now() - t0) / 1000 + 2.8;
  st = await strokes(page);
  const finish = await page.evaluate(() => [window.__sledline.course.finish.x, window.__sledline.course.finish.y]);
  assert.equal(st.length, 1, `${name}: the run is one stroke`);
  assert.ok(Math.hypot(st[0].pts.at(-1)[0] - finish[0], st[0].pts.at(-1)[1] - finish[1]) < 0.1, `${name}: the stroke connects to the finish, ended ${st[0].pts.at(-1)}`);
  await page.locator('#btn-fit').tap();
  await pause(900);
  await shot('3-fit');
  await ok('finished route');

  // race it
  await page.locator('#btn-play').tap();
  await pause(1900);
  await ok('countdown');
  await shot('4-countdown');
  const was = await page.evaluate(() => window.__sledline.race.pick);
  const other = await page.evaluate((w) => {
    const S = window.__sledline;
    return S.sim.riders.map((r) => { const v = r.sled.p.clone().project(S.camera); return { i: r.i, x: (v.x * 0.5 + 0.5) * innerWidth, y: (-v.y * 0.5 + 0.5) * innerHeight }; })
      .find((r) => r.i !== w && document.elementFromPoint(r.x, r.y)?.tagName === 'CANVAS');
  }, was);
  assert.ok(other, `${name}: riders are on screen to pick`);
  await page.touchscreen.tap(other.x, other.y);
  assert.notEqual(await page.evaluate(() => window.__sledline.race.pick), was, `${name}: tapping a rider backs them`);
  await pause(5500);
  await shot('5-race');
  await ok('race');
  const fps = await page.evaluate(() => new Promise((r) => { let n = 0; const t = performance.now(); const f = () => { n++; if (performance.now() - t < 1500) requestAnimationFrame(f); else r(Math.round(n / 1.5)); }; requestAnimationFrame(f); }));
  await page.waitForFunction(() => window.__sledline.run.resultsShown, null, { timeout: 110000 });
  await pause(500);
  await shot('6-results');
  await ok('results');
  const res = await page.evaluate(() => ({ finished: window.__sledline.run.finished, n: window.__sledline.sim.riders.length, time: +window.__sledline.run.time.toFixed(1), q: window.__sledline.quality }));
  await page.locator('#res-edit').tap();
  await pause(1200);
  await page.locator('#btn-help').tap();
  await pause(400);
  await shot('7-help');
  await ok('help');
  await page.locator('#help-close').tap();

  // turning the device keeps the route in view
  await page.setViewportSize({ width: d.height, height: d.width });
  await pause(900);
  await ok('rotated');
  for (const p of [start, finish]) {
    const [x, y] = await toScreen(page, p);
    assert.ok(x > 0 && x < d.height && y > 0 && y < d.width, `${name}: route stays framed after rotating`);
  }
  assert.deepEqual(errors, []);
  console.log(`${name}: drew the course in ${secs.toFixed(1)}s, ${res.finished}/${res.n} finished in ${res.time}s, ${fps}fps at quality ${res.q}`);
  await context.close();
}
await browser.close();
console.log('Touch checks passed.');
