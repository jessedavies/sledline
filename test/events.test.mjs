import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { generateCourse } from '../src/course.js';
import { Sim } from '../src/physics.js';
import { LineSystem, easeStart } from '../src/lines.js';
import { planEvents, EVENT_KINDS } from '../src/events.js';

const course = generateCourse(4242);
const S = course.start, F = course.finish;
function world() {
  const pts = [[S.x, S.y]];
  for (let x = S.x + 0.6; x <= F.x; x += 0.6) pts.push([x, S.y + (F.y - S.y) * ((x - S.x) / (F.x - S.x)) + Math.sin(x / 9) * 2 * Math.min(1, (x - S.x) / 12)]);
  const eased = easeStart(pts, course);
  const grid = new Map();
  for (let i = 1; i < eased.length; i++) {
    const [ax, ay] = eased[i - 1], [bx, by] = eased[i];
    const len = Math.hypot(bx - ax, by - ay);
    const s = { ax, ay, bx, by, len, tx: (bx - ax) / len, ty: (by - ay) / len, type: 'static' };
    for (let c = Math.floor((Math.min(ax, bx) - 1) / 4); c <= Math.floor((Math.max(ax, bx) + 1) / 4); c++) { if (!grid.has(c)) grid.set(c, []); grid.get(c).push(s); }
  }
  return { course, lines: { grid, near: LineSystem.prototype.near }, rails: course.rails };
}
function race(kind, raceSeed = 11, on = true) {
  const sim = new Sim(new THREE.Scene(), world());
  sim.setCount(30, 1);
  sim.events.enabled = on;
  sim.reset(raceSeed);
  if (kind) sim.events.plan = [{ kind, at: 7 }];
  const log = [];
  sim.on((type, r, a) => log.push({ type, r, a, x: r?.sled.p.x, z: r?.sled.p.z }));
  let snowman = null;
  for (let i = 0; i < 60 * 50 && !sim.allDone; i++) { sim.step(1 / 60); snowman ??= sim.events.snowman && { ...sim.events.snowman }; }
  return { sim, log, snowman, count: (t) => log.filter((e) => e.type === t).length };
}

test('each race plans its own events from its seed', () => {
  assert.deepEqual(planEvents(5).plan, planEvents(5).plan);
  const kinds = new Set();
  for (let s = 1; s <= 40; s++) for (const e of planEvents(s).plan) { kinds.add(e.kind); assert.ok(e.at >= 6, 'nothing happens at the start line'); }
  assert.deepEqual([...kinds].sort(), [...EVENT_KINDS].sort(), 'every kind of event turns up');
  const sim = new Sim(new THREE.Scene(), world());
  sim.setCount(3, 1);
  sim.reset(5);
  assert.equal(sim.events.plan.length, 0, 'nothing happens with the setting off');
});

test('an avalanche buries stragglers, not the whole field', () => {
  const { sim, count } = race('avalanche');
  const buried = count('buried'), finished = sim.riders.filter((r) => r.finished).length;
  assert.ok(buried >= 1 && buried <= 12, `buried ${buried}`);
  assert.ok(finished >= 15, `${finished} still finished`);
});

test('the evil snowman stands on the line and only flattens riders in its lane', () => {
  const { log, snowman, count } = race('snowman');
  assert.ok(snowman, 'it appeared');
  assert.ok(snowman.y > course.heightAt(snowman.x, 0) - 50 && Math.abs(snowman.z) <= 3.5);
  const hits = log.filter((e) => e.type === 'snowman');
  assert.ok(hits.length >= 1 && hits.length <= 12, `${hits.length} flattened`);
  for (const h of hits) assert.ok(Math.abs(h.z - snowman.z) < 1, 'only riders in its lane');
  assert.ok(count('snowball') >= 1, 'and it throws snowballs');
  const balls = new Set(log.filter((e) => e.type === 'snowball').map((e) => e.r));
  const flattened = new Set(hits.map((e) => e.r));
  assert.ok([...balls].some((r) => !flattened.has(r) && r.finished), 'a snowball knocks a rider about without ending their race');
});

test('a snowstorm comes and goes', () => {
  const { count, log } = race('storm');
  assert.equal(log.filter((e) => e.type === 'event' && e.a.kind === 'storm').map((e) => e.a.phase).join(), 'start,end');
  assert.ok(count('crash') + count('fall') <= 8);
});

test('races with events replay exactly', () => {
  const a = race('avalanche', 23), b = race('avalanche', 23);
  assert.deepEqual(a.sim.riders.map((r) => [r.state, r.sled.p.x.toFixed(3)]), b.sim.riders.map((r) => [r.state, r.sled.p.x.toFixed(3)]));
});

test('riders pull up in the finish area instead of sliding off the mountain', () => {
  const { sim } = race(null, 11, false);
  const L = course.finishX + 22; // the mountain ends here
  const done = sim.riders.filter((r) => r.finished);
  assert.ok(done.length >= 25, `${done.length} finished`);
  for (const r of done) {
    assert.ok(r.sled.p.x < L, `stopped at ${r.sled.p.x.toFixed(0)} m, before the end at ${L} m`);
    assert.ok(Math.abs(r.sled.p.z) <= 5.5, 'and stayed in the lane');
    assert.notEqual(r.state, 'lost');
  }
});
