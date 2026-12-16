import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Sim } from '../src/physics.js';
import { buildPerson } from '../src/rider.js';
import { mulberry32 } from '../src/rng.js';

test('seeded riders have varied winter outfits and people without losing animation controls', () => {
  const people = Array.from({ length: 30 }, (_, i) => buildPerson(mulberry32(42 * 31 + i * 977)));
  assert.equal(new Set(people.map((p) => p.userData.headgear)).size, 3);
  assert.equal(new Set(people.map((p) => p.userData.style)).size, 3);
  assert.ok(new Set(people.map((p) => p.userData.skin)).size >= 4);
  for (const person of people) {
    assert.equal(person.userData.arms.length, 2);
    assert.equal(person.userData.legs.length, 2);
    person.traverse((part) => {
      if (!part.isMesh) return;
      const positions = part.geometry.getAttribute('position');
      for (let i = 0; i < positions.count; i++) {
        assert.ok(Number.isFinite(positions.getX(i)) && Number.isFinite(positions.getY(i)) && Number.isFinite(positions.getZ(i)));
      }
    });
  }
  const a = buildPerson(mulberry32(42)), b = buildPerson(mulberry32(42));
  assert.deepEqual(
    [a.userData.jacket, a.userData.headgear, a.userData.style, a.userData.skin, a.userData.stature],
    [b.userData.jacket, b.userData.headgear, b.userData.style, b.userData.skin, b.userData.stature],
  );
});

test('detailed riders animate through a crash and release their geometry when replaced', () => {
  const scene = new THREE.Scene();
  const sim = new Sim(scene, { course: { heightAt: () => 0 } });
  sim.setCount(1, 42);
  const rider = sim.riders[0];
  const { person, root } = rider.model;
  assert.equal(person.parent, root);
  assert.equal(person.userData.arms.length, 2);
  assert.equal(person.userData.legs.length, 2);

  const geometries = new Set();
  root.traverse((object) => { if (object.isMesh) geometries.add(object.geometry); });
  const disposed = new Set();
  for (const geometry of geometries) geometry.addEventListener('dispose', () => disposed.add(geometry));
  rider.state = 'riding';
  rider.crash(sim);
  assert.equal(person.parent, scene);
  rider.syncModel(1);
  assert.ok(person.userData.arms[0].rotation.z > 1.8);
  sim.setCount(1, 42);
  assert.equal(person.parent, null);
  assert.equal(root.parent, null);
  assert.deepEqual(disposed, geometries);
  assert.equal(sim.riders[0].model.person.parent, sim.riders[0].model.root);
});
