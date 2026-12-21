import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Director, Ticker, bestMoment, gapSeconds, fmtGap, FRAME } from '../src/broadcast.js';

const rider = (name, x, { vx = 10, ground = true, air = 0, state = 'riding' } = {}) =>
  ({ name, state, finished: false, air, sled: { p: { x, y: 0, z: 0 }, v: { x: vx }, ground }, person: { p: { x, y: 0, z: 0 } } });

test('gaps are measured in seconds at the chaser’s speed', () => {
  assert.equal(gapSeconds(rider('a', 10, { vx: 10 }), rider('b', 15)), 0.5);
  assert.equal(gapSeconds(rider('a', 10, { vx: 0 }), rider('b', 13)), 1, 'a stopped rider counts as 3 m/s');
  assert.equal(fmtGap(0.44), '0.4s');
  assert.equal(fmtGap(12.6), '13s');
});

test('the best moment wins, and a tie goes to the later one', () => {
  assert.equal(bestMoment([]), null);
  const a = { score: 2, label: 'air' }, b = { score: 6, label: 'photo' }, c = { score: 6, label: 'later' };
  assert.equal(bestMoment([a, b]).label, 'photo');
  assert.equal(bestMoment([a, b, c]).label, 'later');
});

test('the director follows the leader, cuts to a long jump, and holds its shots', () => {
  const d = new Director();
  const lead = rider('Lead', 100), mid = rider('Mid', 80), flyer = rider('Fly', 60, { ground: false, air: 1.5 });
  const rank = [lead, mid, flyer];
  let shot = d.update(0.5, 1, () => rank, null);
  assert.equal(shot.rider, flyer, 'a rider 1.5 s into a jump beats a lonely leader');
  assert.equal(shot.frame, FRAME.wide);
  flyer.sled.ground = true; flyer.air = 0;
  shot = d.update(0.5, 1.5, () => rank, null);
  assert.equal(shot.rider, flyer, 'and the shot holds for a moment after landing');
  for (let t = 2; t < 5; t += 0.5) shot = d.update(0.5, t, () => rank, null);
  assert.equal(shot.rider, lead, 'then goes back to the leader');
  mid.sled.p.x = 99;
  for (let t = 5; t < 8; t += 0.5) shot = d.update(0.5, t, () => rank, null);
  assert.equal(shot.frame, FRAME.chase, 'a close battle for the lead gets the chase camera');
});

test('the ticker shows one line at a time, and only bigger news interrupts', () => {
  const t = new Ticker(null);
  assert.ok(t.say('A takes the lead', 2));
  t.update(0.5);
  assert.ok(!t.say('B flies for 2.3s', 1.5), 'smaller news waits');
  assert.ok(!t.say('C takes the lead', 2), 'equal news waits a moment too');
  assert.ok(t.say('Photo finish coming', 3), 'bigger news cuts in');
  t.update(3);
  assert.ok(t.say('anything', 1), 'once a line has had its moment, anything can follow');
});
