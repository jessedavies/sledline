import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packRoute, unpackRoute, encodeRoute, decodeRoute, dailySeed, dailyNumber, nextStreak, fieldBar, dailyText } from '../src/share.js';

const route = {
  seed: 43434, score: 9457,
  strokes: [
    { type: 'static', pts: Array.from({ length: 400 }, (_, i) => [2 + i * 1.02, -0.14 - i * 0.35 + Math.sin(i / 9) * 2]) },
    { type: 'boost', pts: [[120.3, -40.2], [150.77, -48.9]] },
    { type: 'antigrav', pts: [[200, -60], [210, -55], [205, -50]] },
  ],
};

test('routes survive a round trip to within 5 cm', async () => {
  const back = await decodeRoute(await encodeRoute(route));
  assert.equal(back.seed, route.seed);
  assert.equal(back.score, route.score);
  assert.deepEqual(back.strokes.map((s) => s.type), ['static', 'boost', 'antigrav']);
  route.strokes.forEach((s, k) => s.pts.forEach(([x, y], i) => {
    assert.ok(Math.abs(back.strokes[k].pts[i][0] - x) <= 0.05 && Math.abs(back.strokes[k].pts[i][1] - y) <= 0.05);
  }));
});

test('a whole-course route fits a chat-safe link', async () => {
  const text = await encodeRoute(route);
  assert.ok(text.length < 1800, `link data is ${text.length} characters`);
  assert.match(text, /^[A-Za-z0-9_-]+$/);
});

test('broken links are rejected rather than loading garbage', async () => {
  await assert.rejects(decodeRoute('AQ'));
  assert.throws(() => unpackRoute(Uint8Array.from([0])));
  assert.throws(() => unpackRoute(packRoute({ ...route, strokes: [] }).subarray(0, 1)));
});

test('everyone gets the same daily mountain, and it changes each day', () => {
  assert.equal(dailySeed('2026-12-21'), dailySeed('2026-12-21'));
  assert.notEqual(dailySeed('2026-12-21'), dailySeed('2026-12-22'));
  const s = dailySeed('2027-03-01');
  assert.ok(s >= 1 && s <= 99999);
  assert.equal(dailyNumber('2026-12-21'), 1);
  assert.equal(dailyNumber('2027-01-01'), 12);
});

test('streaks count consecutive days and reset after a gap', () => {
  let s = nextStreak(null, '2026-12-21');
  s = nextStreak(s, '2026-12-22');
  assert.equal(nextStreak(s, '2026-12-22').count, 2, 'racing twice in a day is still one day');
  assert.equal(nextStreak(s, '2026-12-23').count, 3);
  assert.equal(nextStreak(s, '2026-12-25').count, 1);
});

test('daily share text is spoiler-free and fits a message', () => {
  const t = dailyText({ number: 1, finished: 27, crashed: 3, total: 30, stars: 5, starTotal: 7, pickPlace: 2, score: 9457, streak: 3, url: 'https://x/#d=2026-12-21' });
  assert.equal(fieldBar(27, 3, 30), '🟩🟩🟩🟩🟩🟩🟩🟩🟩🟥');
  assert.match(t, /Daily #1\n🛷 27\/30 down · ⭐ 5\/7 · 🎯 my pick 2nd\n🟩{9}🟥\nScore 9,457 · 🔥 3 days\nhttps/u);
});
