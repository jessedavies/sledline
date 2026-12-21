import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { generateCourse } from '../src/course.js';
import { Body, Sim, stepBody, CHUTE_TIME, CHUTE_COOLDOWN } from '../src/physics.js';
import { LineSystem, simplify, smoothPath, erasePath } from '../src/lines.js';

const course = generateCourse(4242);
function makeLines(segments = []) {
  const grid = new Map();
  for (const s of segments) {
    const c0 = Math.floor((Math.min(s.ax, s.bx) - 1) / 4);
    const c1 = Math.floor((Math.max(s.ax, s.bx) + 1) / 4);
    for (let c = c0; c <= c1; c++) {
      if (!grid.has(c)) grid.set(c, []);
      grid.get(c).push(s);
    }
  }
  return { grid, near: LineSystem.prototype.near };
}
function segment(ax, ay, bx, by, type = 'static') {
  const len = Math.hypot(bx - ax, by - ay);
  return { ax, ay, bx, by, len, tx: (bx - ax) / len, ty: (by - ay) / len, type };
}
const polyline = (pts) => pts.slice(1).map((p, i) => segment(pts[i][0], pts[i][1], p[0], p[1]));
function world(segments) {
  return { course, lines: makeLines(segments), rails: course.rails };
}

test('eraser cuts only the swept section, including long and crossing segments', () => {
  const line = [[0, 0], [20, 0]];
  assert.deepEqual(erasePath(line, [10, 0], [10, 0], 2), [
    [[0, 0], [8, 0]], [[12, 0], [20, 0]],
  ]);
  assert.deepEqual(erasePath(line, [5, 0], [15, 0], 1), [
    [[0, 0], [4, 0]], [[16, 0], [20, 0]],
  ]);
  assert.deepEqual(erasePath(line, [10, -5], [10, 5], 1), [
    [[0, 0], [9, 0]], [[11, 0], [20, 0]],
  ]);
  assert.equal(erasePath(line, [10, 3], [10, 3], 2), null);
  assert.deepEqual(erasePath(line, [-1, 0], [21, 0], 1), []);
  const loop = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
  const parts = erasePath(loop, [5, -1], [5, 11], 1.1);
  assert.equal(parts.length, 3, 'a sweep can cut multiple parts of a loop');
  assert.deepEqual(parts[0][0], loop[0]);
  assert.deepEqual(parts.at(-1).at(-1), loop.at(-1));
});

test('loading erased fragments preserves their direction and collision segments', () => {
  const lines = Object.create(LineSystem.prototype);
  Object.assign(lines, {
    strokes: [], grid: new Map(), nextId: 1, group: new THREE.Group(),
    buildMesh: () => new THREE.Group(),
  });
  const fragment = { type: 'antigrav', pts: [[10, 4], [6, 4]] };
  lines.load([fragment]);
  assert.deepEqual(lines.strokes[0].pts, fragment.pts);
  const hits = [];
  lines.near(8, 1, (s) => hits.push(s));
  assert.equal(hits.length, 1);
  assert.equal(hits[0].tx, -1);
});

test('an empty drawing lane has neither a rideable slope nor a hidden floor', () => {
  const b = new Body(0.45);
  b.p.set(20, course.baseAt(20) + 1, 0);
  for (let i = 0; i < 240; i++) stepBody(b, 1 / 240, world([]));
  assert.equal(course.groundAt(20, 0), null);
  assert.ok(course.heightAt(20, 0) < course.baseAt(20) - 20);
  assert.equal(b.ground, false);
  assert.equal(b.kind, null);
  assert.ok(b.p.y < course.baseAt(20) - 5);
});

test('a route below the old slope supports all lanes without terrain pushing it up', () => {
  const y = course.baseAt(100) - 12;
  const w = world([segment(80, y, 120, y)]);
  for (const z of [-4.1, 0, 4.1]) {
    const b = new Body(0.45);
    b.p.set(100, y + 0.57, z);
    b.v.set(5, 0, 0);
    stepBody(b, 1 / 240, w);
    assert.equal(b.ground, true);
    assert.equal(b.kind, 'line');
    assert.ok(Math.abs(b.p.y - (y + 0.58)) < 0.002);
  }
  const sim = new Sim(new THREE.Scene(), w);
  sim.setCount(1, course.seed);
  const r = sim.riders[0];
  r.state = 'riding';
  r.sled.p.set(100, y + 0.58, 0);
  r.sled.v.set(5, 0, 0);
  sim.step(1 / 60);
  assert.equal(r.state, 'riding', 'a low authored route must not count as a fall');
});

test('erasing a line produces a real gap instead of falling back to terrain', () => {
  const y = course.baseAt(100);
  const b = new Body(0.45);
  const w = world([segment(90, y, 110, y)]);
  b.p.set(100, y + 0.57, 0);
  stepBody(b, 1 / 240, w);
  assert.equal(b.kind, 'line');
  w.lines = makeLines();
  for (let i = 0; i < 120; i++) stepBody(b, 1 / 240, w);
  assert.equal(b.ground, false);
  assert.equal(b.kind, null);
  assert.ok(b.p.y < y - 1);
});

test('launch and finish aprons support riders, but never scoop up missed finishes', () => {
  for (const p of [{ x: -6, y: course.heightAt(-6, 0) }, course.finish]) {
    const b = new Body(0.45);
    b.p.set(p.x, p.y + 0.44, 0);
    stepBody(b, 1 / 240, world([]));
    assert.equal(b.kind, 'terrain');
    assert.ok(Math.abs(b.p.y - p.y - 0.45) < 0.03);
  }
  const sim = new Sim(new THREE.Scene(), world([]));
  sim.setCount(1, course.seed);
  const r = sim.riders[0];
  r.state = 'riding';
  r.sled.p.set(course.finish.x + 0.1, course.finish.y - 12, 0);
  r.sled.v.set(5, 0, 0);
  sim.step(1 / 60);
  assert.equal(r.finished, false);
  assert.ok(r.sled.p.y < course.finish.y - 10);
});

test('spatial queries resolve a segment once, including across cell boundaries', () => {
  const s = segment(3, 0, 5, 0, 'boost');
  const lines = makeLines([s]);
  let hits = 0;
  lines.near(4, 2, () => hits++);
  assert.equal(hits, 1);
});

test('only crossing through the finish gate records a finish', () => {
  const sim = new Sim(new THREE.Scene(), world([]));
  sim.setCount(1, course.seed);
  const r = sim.riders[0];
  r.state = 'riding';
  r.sled.p.set(course.finish.x + 0.1, course.finish.y + 0.45, 0);
  r.sled.v.set(5, 0, 0);
  sim.step(1 / 60);
  assert.equal(r.finished, true);
});

test('smoothing preserves a drawn closed loop and its exact connection points', () => {
  const loop = [[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]];
  const path = smoothPath(simplify(loop, 0.06));
  assert.ok(path.length > 8);
  assert.deepEqual(path[0], loop[0]);
  assert.deepEqual(path.at(-1), loop.at(-1));
  assert.ok(Math.max(...path.map((p) => p[1])) > 3);
});

function strokeSegments(pts, type) {
  const stroke = { type };
  const segs = [];
  let s0 = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const seg = segment(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], type);
    seg.s0 = s0; seg.stroke = stroke;
    s0 += seg.len;
    segs.push(seg);
  }
  return segs;
}

test('anti-grav ceilings hold riders underneath in either draw direction', () => {
  const y = course.baseAt(100) - 12;
  for (const pts of [[[80, y], [120, y]], [[120, y], [80, y]]]) {
    const w = world(strokeSegments(pts, 'antigrav'));
    const b = new Body(0.45);
    b.p.set(90, y - 0.7, 0);
    b.v.set(8, 2, 0);
    for (let i = 0; i < 240; i++) stepBody(b, 1 / 240, w);
    assert.ok(Math.abs(b.p.y - (y - 0.58)) < 0.05, `stuck under ceiling (y=${b.p.y - y})`);
    assert.ok(b.p.x > 95);
  }
});

test('riders complete an anti-grav loop whose exit crosses its own entry', () => {
  const y0 = course.baseAt(100) - 12, R = 5, k = 0.6;
  const pts = [];
  for (let x = 60; x < 100; x += 1) pts.push([x, y0]);
  for (let a = 0; a <= Math.PI * 2; a += 0.12) pts.push([100 + R * Math.sin(a) + k * a, y0 + R - R * Math.cos(a)]);
  for (let x = 100 + k * Math.PI * 2 + 1; x < 140; x += 1) pts.push([x, y0]);
  for (const order of [pts, pts.slice().reverse()]) {
    const w = world(strokeSegments(order, 'antigrav'));
    const b = new Body(0.45);
    b.p.set(70, y0 + 0.58, 0);
    b.v.set(14, 0, 0);
    let top = -Infinity;
    for (let i = 0; i < 240 * 8; i++) { stepBody(b, 1 / 240, w); top = Math.max(top, b.p.y); }
    assert.ok(top > y0 + 2 * R - 1, `reached loop top (${(top - y0).toFixed(2)})`);
    assert.ok(b.p.x > 115 && Math.abs(b.p.y - (y0 + 0.58)) < 0.1, `exited loop (x=${b.p.x.toFixed(1)}, dy=${(b.p.y - y0).toFixed(2)})`);
  }
});

test('scenery follows a drawn route but stays low under steep sections', () => {
  const { start, finish } = course;
  const pts = [];
  for (let x = start.x; x <= 150; x += 1) pts.push([x, start.y - (x - start.x) * 0.3]);
  const top = pts.at(-1)[1];
  for (let x = 151; x <= 170; x += 1) pts.push([x, top - (x - 150) * 1.7]);
  const bottom = pts.at(-1)[1];
  for (let x = 171; x <= finish.x + 3; x += 1) pts.push([x, bottom + (finish.y - bottom) * (x - 170) / (finish.x + 3 - 170)]);
  const lineAt = (x) => { const i = pts.findIndex((p) => p[0] >= x); return pts[i][1]; };
  const c = generateCourse(4242, [{ type: 'static', pts }, { type: 'antigrav', pts: [[60, start.y + 30], [90, start.y + 30]] }]);
  for (const x of [40, 80, 250]) {
    assert.ok(Math.abs(c.heightAt(x, 0) - lineAt(x)) < 1.2, `snow bed under the line at x=${x}`);
    assert.ok(Math.abs(c.heightAt(x, 9) - lineAt(x)) < 2, `banks level with the line at x=${x}`);
  }
  assert.ok(lineAt(150) - c.heightAt(150, 0) > 8, 'a steep drop stands clear as a ramp');
  for (let x = 120; x < 175; x += 1) assert.ok(c.envAt(x) - c.envAt(x + 1) < 0.75, 'ground never steeper than a ski slope');
  assert.equal(c.groundAt(80, 0), null, 'the lane stays non-colliding');
  assert.deepEqual(c.stars, course.stars, 'collectibles do not move with the scenery');
});

test('parachutes turn a long drop into a soft landing, and only when switched on', () => {
  let top = -Infinity;
  for (let x = 30; x <= 160; x += 1) top = Math.max(top, course.heightAt(x, 0));
  const deck = top + 4;
  const drop = (parachutes, height = 30) => {
    const sim = new Sim(new THREE.Scene(), world([segment(30, deck, 160, deck)]));
    sim.setCount(1, 7);
    sim.parachutes = parachutes;
    const events = [];
    sim.on((type) => events.push(type));
    const r = sim.riders[0];
    r.state = 'riding';
    r.delay = 0;
    r.sled.p.set(40, deck + height, 0);
    r.sled.v.set(8, 0, 0);
    r.apex = r.sled.p.y;
    r.wasGround = false;
    for (let i = 0; i < 60 * 8; i++) sim.step(1 / 60);
    return { events, r };
  };
  const off = drop(false);
  assert.ok(off.events.includes('crash'), 'a 30 m drop wipes out without a parachute');
  assert.ok(!off.events.includes('chute'));
  const on = drop(true);
  assert.ok(on.events.includes('chute'), 'the canopy opens');
  assert.ok(!on.events.includes('crash'), 'and the rider lands without crashing');
  assert.equal(on.r.state, 'riding');
  assert.equal(on.r.chute, false, 'the canopy packs away on landing');
  assert.ok(on.r.sled.p.x > 60, 'the rider keeps gliding forward');
  // a really long fall needs more than one: each lasts CHUTE_TIME, then a fresh one opens
  const long = drop(true, 70);
  assert.ok(long.events.filter((e) => e === 'chute').length >= 2, 'a long fall opens another parachute');
  assert.ok(!long.events.includes('crash'), 'and still lands safely');
});

test('ordinary hops never open a parachute', () => {
  let top = -Infinity;
  for (let x = 30; x <= 160; x += 1) top = Math.max(top, course.heightAt(x, 0));
  const sim = new Sim(new THREE.Scene(), world([segment(30, top + 4, 160, top + 4)]));
  sim.setCount(1, 7);
  sim.parachutes = true;
  const events = [];
  sim.on((type) => events.push(type));
  const r = sim.riders[0];
  r.state = 'riding';
  r.sled.p.set(40, top + 8, 0);
  r.sled.v.set(10, 0, 0);
  r.apex = r.sled.p.y;
  r.wasGround = false;
  for (let i = 0; i < 60 * 3; i++) sim.step(1 / 60);
  assert.ok(!events.includes('chute'));
});

test('a parachute only lasts a couple of seconds, and waits before reopening', () => {
  const sim = new Sim(new THREE.Scene(), world([]));
  sim.setCount(1, 7);
  sim.parachutes = true;
  const r = sim.riders[0];
  const events = [];
  let clock = 0;
  const times = [];
  sim.on((type) => { events.push(type); times.push([type, clock]); });
  r.state = 'riding';
  r.sled.p.set(60, course.heightAt(60, 0) + 400, 0);
  r.sled.v.set(14, -12, 0);
  r.apex = r.sled.p.y + 10;
  r.wasGround = false;
  let openFor = 0, longest = 0;
  for (let t = 0; t < 8; t += 1 / 60) {
    sim.step(1 / 60);
    clock += 1 / 60;
    openFor = r.chute ? openFor + 1 / 60 : 0;
    longest = Math.max(longest, openFor);
  }
  assert.ok(longest <= CHUTE_TIME + 0.05, `open for ${longest.toFixed(2)} s`);
  assert.ok(events.filter((e) => e === 'chute').length >= 2, 'and redeploys on a long fall');
  // and a new one waits out the cooldown after the last packs away
  for (let k = 1; k < times.length; k++) {
    if (times[k][0] === 'chute' && times[k - 1][0] === 'chuteaway') {
      assert.ok(times[k][1] - times[k - 1][1] >= CHUTE_COOLDOWN - 1e-6, `reopened after ${(times[k][1] - times[k - 1][1]).toFixed(2)} s`);
    }
  }
});

test('a stroke from the start pin runs flush off the deck, however the finger wobbled', async () => {
  const { easeStart, START_EASE } = await import('../src/lines.js');
  const S = course.start;
  const top = course.heightAt(S.x - 0.3, 0) - 0.13;
  for (const wobble of [0, 0.15, 0.3, -0.3]) {
    const drawn = [[S.x, S.y + wobble], [S.x + 1, S.y + wobble], [S.x + 40, S.y - 12]];
    const eased = easeStart(drawn, course);
    assert.ok(eased[0][0] < S.x - 1, 'it starts back on the deck');
    for (const [x, y] of eased) if (x < S.x + START_EASE) assert.ok(y <= top + 1e-9, `never above the deck at ${x.toFixed(1)}`);
    for (let i = 2; i < eased.length; i++) {
      const s1 = (eased[i - 1][1] - eased[i - 2][1]) / (eased[i - 1][0] - eased[i - 2][0]);
      const s2 = (eased[i][1] - eased[i - 1][1]) / (eased[i][0] - eased[i - 1][0]);
      if (eased[i][0] <= S.x + START_EASE) assert.ok(Math.abs(Math.atan(s2) - Math.atan(s1)) < 0.2, 'no kinks in the run-off');
    }
    assert.deepEqual(easeStart(eased, course), eased, 'easing twice changes nothing');
  }
  const far = [[S.x + 30, S.y - 5], [S.x + 60, S.y - 15]];
  assert.equal(easeStart(far, course), far, 'strokes away from the pin are left alone');
});

test('a wobbly start no longer costs riders', async () => {
  const { easeStart } = await import('../src/lines.js');
  const S = course.start;
  const lost = (ease) => {
    let n = 0;
    for (const lip of [0.15, 0.3]) {
      let pts = [[S.x, S.y + lip]];
      for (let x = S.x + 0.6; x < S.x + 100; x += 0.6) pts.push([x, S.y - (x - S.x) * 0.3]);
      if (ease) pts = easeStart(pts, course);
      const sim = new Sim(new THREE.Scene(), world(polyline(pts)));
      sim.setCount(30, 3);
      sim.on((type, r) => { if ((type === 'crash' || type === 'fall') && r.sled.p.x < S.x + 25) n++; });
      for (let i = 0; i < 60 * 10; i++) sim.step(1 / 60);
      n += sim.riders.filter((r) => r.state === 'riding' && r.sled.p.x < S.x + 20).length;
    }
    return n;
  };
  const before = lost(false), after = lost(true);
  assert.ok(before >= 6, `the lip costs riders without easing (${before})`);
  assert.ok(after <= 1, `and almost none with it (${after})`);
});

test('a race run again from its seed plays out exactly the same (replays depend on it)', () => {
  const S = course.start;
  const pts = [[S.x, S.y]];
  for (let x = S.x + 1; x < S.x + 160; x += 1) pts.push([x, S.y - (x - S.x) * 0.3 + Math.sin(x / 5) * 1.5]);
  const sim = new Sim(new THREE.Scene(), world(polyline(pts)));
  sim.parachutes = true;
  sim.setCount(20, 9);
  const seed = sim.raceSeed;
  const run = () => {
    for (let i = 0; i < 60 * 14; i++) sim.step(1 / 60);
    return { at: sim.riders.map((r) => [r.state, +r.sled.p.x.toFixed(4), +r.sled.p.y.toFixed(4)]) };
  };
  const first = run();
  sim.reset(seed);
  const again = run();
  assert.deepEqual(again.at, first.at);
  assert.ok(first.at.some(([st]) => st !== 'ready'), 'the race actually ran');
  sim.reset();
  assert.notEqual(sim.raceSeed, seed, 'a new race gets a new seed');
});

test('the pack finishes cleanly and pulls up before the end of the mountain', async () => {
  const { easeStart } = await import('../src/lines.js');
  const S = course.start, F = course.finish, L = course.finishX + 22;
  for (const power of [1, 2]) {
    // drawn to the arch the way a finger does it: points every 0.6 m, the last just short
    const drawn = [];
    for (let x = S.x; x <= F.x; x += 0.6) drawn.push([x, S.y + (F.y - S.y) * ((x - S.x) / (F.x - S.x)) ** power]);
    drawn.push([F.x - 0.2, F.y + 0.1]);
    const sim = new Sim(new THREE.Scene(), world(polyline(easeStart(drawn, course))));
    sim.setCount(30, 1);
    sim.reset(5);
    let crashes = 0, air = 0;
    sim.on((type, r) => { if (type === 'crash' && r.sled.p.x > F.x - 30) crashes++; });
    for (let i = 0; i < 60 * 70 && !sim.allDone; i++) {
      sim.step(1 / 60);
      for (const r of sim.riders) if (r.finished) air = Math.max(air, r.sled.p.y - course.heightAt(r.sled.p.x, r.sled.p.z));
    }
    assert.ok(air < 1.2, `nobody gets launched off the apron (${air.toFixed(2)} m up)`);
    assert.ok(crashes <= 1, `${crashes} crashed at the finish`);
    assert.ok(sim.riders.filter((r) => r.finished).length >= 29);
    for (const r of sim.riders) assert.ok(r.sled.p.x < L + 8, `stopped at ${r.sled.p.x.toFixed(0)} m, before the end ramp`);
  }
});
