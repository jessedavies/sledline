import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordRace, nickname, headline, streak, careerLine, cleanName } from '../src/roster.js';

const riders = [{ i: 0, name: 'Pia' }, { i: 1, name: 'Eero' }, { i: 2, name: 'Mum' }];

test('careers count wins, podiums and wipeouts, and keep the last five results', () => {
  const c = {};
  for (let k = 0; k < 7; k++) recordRace(c, [{ i: 0, place: 1 }, { i: 1, place: 0 }, { i: 2, place: k + 2 }]);
  assert.deepEqual([c[0].races, c[0].wins, c[0].podiums, c[0].wipeouts], [7, 7, 7, 0]);
  assert.deepEqual([c[1].wins, c[1].wipeouts], [0, 7]);
  assert.equal(c[2].podiums, 2, 'second and third count as podiums');
  assert.deepEqual(c[2].last, [8, 7, 6, 5, 4], 'newest first, five kept');
  assert.equal(careerLine(c[0]), '7 wins · 7 podiums · 7 races');
  assert.equal(careerLine(undefined), 'First race');
});

test('nicknames are earned, and only after a few races', () => {
  const c = {};
  recordRace(c, [{ i: 0, place: 1 }, { i: 1, place: 0 }]);
  assert.equal(nickname(c[0]), '', 'one win is not a title');
  for (let k = 0; k < 4; k++) recordRace(c, [{ i: 0, place: 1 }, { i: 1, place: 0 }]);
  assert.equal(nickname(c[0]), 'the Champ');
  assert.equal(nickname(c[1]), 'Crash magnet');
});

test('the countdown headline finds a story in the records', () => {
  const c = {};
  assert.equal(headline(riders, c, 0), '', 'no story before anyone has raced');
  recordRace(c, [{ i: 0, place: 2 }, { i: 1, place: 1 }, { i: 2, place: 3 }]);
  assert.equal(headline(riders, c, 0), 'Eero won last time out');
  recordRace(c, [{ i: 0, place: 3 }, { i: 1, place: 1 }, { i: 2, place: 2 }]);
  assert.equal(streak(c[1]), 2);
  assert.equal(headline(riders, c, 0), 'Eero goes for 3 in a row');
  const dry = {};
  for (let k = 0; k < 9; k++) recordRace(dry, [{ i: 0, place: 0 }, { i: 1, place: k % 2 ? 1 : 2 }, { i: 2, place: k % 2 ? 2 : 1 }]);
  assert.match(headline(riders, dry, 0), /^Pia: no wins in 9/);
});

test('renames are trimmed and safe to show', () => {
  assert.equal(cleanName('  Grandad <3  '), 'Grandad 3');
  assert.equal(cleanName('A very long name indeed'), 'A very long na');
});
