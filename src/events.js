// Random events (a setting): an avalanche that chases the pack, an evil snowman on the
// line, or a snowstorm. They run inside the simulation and draw from the race's seed, so
// a replay shows exactly what happened. RaceEvents is physics; EventView draws it.
import * as THREE from 'three';
import { mulberry32 } from './rng.js';

export const EVENT_KINDS = ['avalanche', 'snowman', 'storm'];
const AVALANCHE_TIME = 9; // seconds it keeps coming
export const AVALANCHE_PACE = 1.18; // times the speed of the rider it's chasing
const SNOWMAN_TIME = 14; // seconds before it melts away
const STORM_TIME = 11;
const THROW_EVERY = 1.1;
const BALL_FLIGHT = 0.75;

const racing = (r) => r.state === 'riding' && !r.finished;

// what happens this race, decided up front from the race seed
export function planEvents(raceSeed) {
  const rng = mulberry32((raceSeed ^ 0x5eed1e5) >>> 0);
  const first = EVENT_KINDS[Math.floor(rng() * EVENT_KINDS.length)];
  const plan = [{ kind: first, at: 6 + rng() * 9 }];
  // sometimes a second, different one later on
  if (rng() < 0.3) {
    const rest = EVENT_KINDS.filter((k) => k !== first);
    plan.push({ kind: rest[Math.floor(rng() * rest.length)], at: plan[0].at + 9 + rng() * 6 });
  }
  return { plan, rng };
}

export class RaceEvents {
  constructor(sim) {
    this.sim = sim;
    this.enabled = false;
    this.reset(1);
  }

  reset(raceSeed) {
    const { plan, rng } = planEvents(raceSeed);
    this.plan = this.enabled ? plan : [];
    this.rng = rng;
    this.avalanche = null; // { x, y, v, age }
    this.snowman = null; // { x, y, z, age, hits, nextThrow }
    this.balls = []; // { from, to: rider, t0, t1, hit }
    this.storm = null; // { age, phase }
  }

  // 0..1, how hard it's snowing (for the view)
  get stormLevel() {
    const s = this.storm;
    if (!s) return 0;
    return Math.min(1, s.age / 2, (STORM_TIME - s.age) / 2);
  }

  step(dt) {
    const sim = this.sim;
    const t = sim.time;
    while (this.plan.length && t >= this.plan[0].at) this.begin(this.plan.shift().kind);
    if (this.avalanche) this.stepAvalanche(dt);
    if (this.snowman) this.stepSnowman(dt);
    if (this.storm) this.stepStorm(dt);
  }

  begin(kind) {
    const sim = this.sim;
    const live = sim.riders.filter(racing);
    if (live.length < 2) return;
    live.sort((a, b) => a.sled.p.x - b.sled.p.x);
    if (kind === 'avalanche') {
      // starts just behind the last rider and chases whoever is nearest
      const tail = live[0];
      this.avalanche = { x: tail.sled.p.x - 8, y: tail.sled.p.y + 3, v: Math.max(8, tail.sled.v.x), age: 0, buried: 0 };
    } else if (kind === 'snowman') {
      const spot = this.snowmanSpot(live[live.length - 1]);
      if (!spot) return this.begin('storm');
      this.snowman = { ...spot, age: 0, hits: 0, nextThrow: 1.2 };
    } else {
      this.storm = { age: 0, phase: this.rng() * 6 };
    }
    sim.emit('event', null, { kind, phase: 'start' });
  }

  // a point on a drawn line some way ahead of the leader
  snowmanSpot(lead) {
    const { lines, course } = this.sim.world;
    for (const ahead of [42, 55, 32, 68]) {
      const x = lead.sled.p.x + ahead;
      if (x > course.finishX - 12) continue;
      let y = null;
      lines.near(x, 0.5, (s) => {
        if (s.type === 'antigrav' || Math.min(s.ax, s.bx) > x || Math.max(s.ax, s.bx) < x || s.bx === s.ax) return;
        const sy = s.ay + ((s.by - s.ay) * (x - s.ax)) / (s.bx - s.ax);
        // riders head downhill, so the line below the leader, nearest to them
        if (sy < lead.sled.p.y + 2 && (y === null || sy > y)) y = sy;
      });
      if (y !== null) return { x, y: y + 0.13, z: (this.rng() - 0.5) * 7 };
    }
    return null;
  }

  stepAvalanche(dt) {
    const A = this.avalanche;
    const sim = this.sim;
    A.age += dt;
    // it chases the nearest rider ahead, a little quicker than them, so it gains on
    // anyone slow and loses the ones who keep their speed up
    let near = null;
    for (const r of sim.riders) if (racing(r) && r.sled.p.x > A.x - 4 && (!near || r.sled.p.x < near.sled.p.x)) near = r;
    if (A.age > AVALANCHE_TIME) A.v *= Math.exp(-dt * 1.5);
    else if (near) A.v += (Math.max(8, near.sled.v.x * AVALANCHE_PACE) - A.v) * (1 - Math.exp(-dt * 1.2));
    A.x += A.v * dt;
    if (near) A.y += (near.sled.p.y + 2.5 - A.y) * (1 - Math.exp(-dt * 2));
    if (A.age < AVALANCHE_TIME + 0.5) {
      for (const r of sim.riders) {
        if (!racing(r) || r.sled.p.x > A.x || Math.abs(r.sled.p.y - A.y) > 14) continue;
        A.buried++;
        sim.emit('buried', r);
        r.crash(sim);
      }
    }
    if (A.age > AVALANCHE_TIME + 3) {
      this.avalanche = null;
      sim.emit('event', null, { kind: 'avalanche', phase: 'end', count: A.buried });
    }
  }

  stepSnowman(dt) {
    const S = this.snowman;
    const sim = this.sim;
    S.age += dt;
    for (const r of sim.riders) {
      if (!racing(r)) continue;
      const p = r.sled.p;
      if (Math.abs(p.x - S.x) < 0.9 && Math.abs(p.z - S.z) < 0.95 && Math.abs(p.y - S.y) < 2.6) {
        S.hits++;
        sim.emit('snowman', r);
        r.crash(sim);
      }
    }
    // lobs a snowball at the nearest rider coming down towards it
    S.nextThrow -= dt;
    if (S.nextThrow <= 0 && S.age < SNOWMAN_TIME - 1) {
      S.nextThrow = THROW_EVERY;
      let target = null;
      for (const r of sim.riders) {
        const d = S.x - r.sled.p.x;
        if (racing(r) && d > 6 && d < 30 && (!target || r.sled.p.x > target.sled.p.x)) target = r;
      }
      if (target) this.balls.push({ from: { x: S.x - 0.4, y: S.y + 2.2, z: S.z }, to: target, t0: S.age, t1: S.age + BALL_FLIGHT, hit: false });
    }
    for (const b of this.balls) {
      if (b.hit || S.age < b.t1) continue;
      b.hit = true;
      const r = b.to;
      if (!racing(r)) continue;
      // a snowball to the face: knocked back and sideways, but still riding
      r.sled.v.x *= 0.62;
      r.sled.v.y += 2.5;
      r.sled.v.z += (this.rng() - 0.5) * 3;
      sim.emit('snowball', r);
    }
    this.balls = this.balls.filter((b) => S.age < b.t1 + 0.4);
    if (S.age > SNOWMAN_TIME) {
      this.snowman = null;
      this.balls = [];
      sim.emit('event', null, { kind: 'snowman', phase: 'end', count: S.hits });
    }
  }

  stepStorm(dt) {
    const W = this.storm;
    const sim = this.sim;
    W.age += dt;
    const s = this.stormLevel;
    // gusts shove riders in the air sideways, and a headwind slows everyone a touch
    const gust = Math.sin(sim.time * 1.3 + W.phase) + 0.5 * Math.sin(sim.time * 3.1 + W.phase * 2);
    for (const r of sim.riders) {
      if (!racing(r)) continue;
      const b = r.sled;
      if (!b.ground) { b.v.z += gust * 2 * s * dt; b.v.x -= 1.2 * s * dt; }
      else b.v.x -= 0.5 * s * dt;
    }
    if (W.age > STORM_TIME) {
      this.storm = null;
      sim.emit('event', null, { kind: 'storm', phase: 'end' });
    }
  }
}

// ---------------------------------------------------------------------------------
// The look of it
// ---------------------------------------------------------------------------------
const WHITE = new THREE.MeshStandardMaterial({ color: '#f4f8fb', roughness: 0.95, flatShading: true });
const SHADE = new THREE.MeshStandardMaterial({ color: '#dde7ee', roughness: 1, flatShading: true });
const COAL = new THREE.MeshStandardMaterial({ color: '#1d2228', roughness: 0.6 });
const EYE = new THREE.MeshStandardMaterial({ color: '#ff3b2f', emissive: '#ff2a1a', emissiveIntensity: 2.2 });
const CARROT = new THREE.MeshStandardMaterial({ color: '#ff7a1a', roughness: 0.6 });

function buildSnowman() {
  const g = new THREE.Group();
  const ball = (r, y) => { const m = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 1), WHITE); m.position.y = y; m.castShadow = true; g.add(m); return m; };
  ball(0.95, 0.85);
  ball(0.7, 2.15);
  const head = ball(0.5, 3.1);
  // angry face looks uphill, at the riders coming down
  for (const z of [-0.18, 0.18]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), EYE);
    eye.position.set(-0.44, 3.2, z);
    g.add(eye);
    const brow = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.24), COAL);
    brow.position.set(-0.47, 3.33, z);
    brow.rotation.x = z > 0 ? 0.5 : -0.5;
    g.add(brow);
  }
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.5, 8), CARROT);
  nose.position.set(-0.68, 3.08, 0);
  nose.rotation.z = Math.PI / 2;
  g.add(nose);
  for (let k = 0; k < 3; k++) {
    const b = new THREE.Mesh(new THREE.SphereGeometry(0.07, 6, 4), COAL);
    b.position.set(-0.68 + k * 0.02, 1.9 + k * 0.28, 0);
    g.add(b);
  }
  const hat = new THREE.Group();
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.06, 16), COAL);
  const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.38, 0.6, 16), COAL);
  crown.position.y = 0.32;
  hat.add(brim, crown);
  hat.position.y = 3.5;
  hat.rotation.z = 0.18;
  g.add(hat);
  // stick arms, one raised to throw
  const stick = new THREE.MeshStandardMaterial({ color: '#5b4330', roughness: 0.9 });
  for (const s of [-1, 1]) {
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 1.2, 5), stick);
    arm.position.set(0, 2.4, s * 0.85);
    arm.rotation.x = s * 1.0;
    g.add(arm);
    if (s > 0) g.userData.arm = arm;
  }
  return g;
}

export class EventView {
  constructor(scene) {
    this.scene = scene;
    // avalanche: a churning tongue of snow, tallest at the front, across the whole lane.
    // One instanced mesh, so it's a single draw call on a phone.
    const ROWS = 5, ACROSS = 6;
    this.lumps = [];
    for (let row = 0; row < ROWS; row++) {
      for (let k = 0; k < ACROSS; k++) {
        const i = row * ACROSS + k;
        this.lumps.push({
          x: -row * 3.2 + Math.sin(i * 3.7) * 0.8,
          z: -6.5 + (13 * (k + (row % 2) * 0.5)) / ACROSS,
          s: (2.3 - row * 0.32) * (0.8 + ((i * 53) % 7) * 0.06),
          ph: i * 1.7,
        });
      }
    }
    this.wall = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), WHITE, this.lumps.length);
    this.wall.castShadow = true;
    this.wall.frustumCulled = false;
    this.wall.visible = false;
    this._m = new THREE.Object3D();
    scene.add(this.wall);
    this.snowman = buildSnowman();
    this.snowman.visible = false;
    scene.add(this.snowman);
    this.balls = [];
    for (let i = 0; i < 4; i++) {
      const m = new THREE.Mesh(new THREE.IcosahedronGeometry(0.22, 1), WHITE);
      m.visible = false;
      scene.add(m);
      this.balls.push(m);
    }
    this.fade = 0;
  }

  // ev: the simulation's RaceEvents; burst(x, y, z, n) throws snow particles
  update(ev, t, dt, burst) {
    const A = ev.avalanche;
    this.wall.visible = !!A;
    if (A) {
      const fade = Math.min(1, A.age / 0.6, Math.max(0, (AVALANCHE_TIME + 3 - A.age) / 2));
      this.wall.position.set(A.x, A.y - 2.2, 0);
      const o = this._m;
      this.lumps.forEach((u, i) => {
        const sc = u.s * fade * (1 + 0.18 * Math.sin(t * 7 + u.ph));
        o.position.set(u.x + Math.sin(t * 5 + u.ph) * 0.6, sc * 0.7 + Math.abs(Math.sin(t * 4 + u.ph)) * 0.9, u.z);
        o.rotation.set(t * 3 + u.ph, t * 1.7 + u.ph, 0);
        o.scale.setScalar(Math.max(0.01, sc));
        o.updateMatrix();
        this.wall.setMatrixAt(i, o.matrix);
      });
      this.wall.instanceMatrix.needsUpdate = true;
      // powder thrown up off the front
      if (fade > 0.3 && burst) for (let k = 0; k < 3; k++) burst(A.x + 1.5, A.y + 1, (Math.random() - 0.5) * 13, 2);
    }
    const S = ev.snowman;
    this.snowman.visible = !!S;
    if (S) {
      const pop = Math.min(1, S.age / 0.5);
      const melt = Math.max(0, Math.min(1, (SNOWMAN_TIME - S.age) / 1.5));
      const k = pop < 1 ? 1 + 0.25 * Math.sin(pop * Math.PI) : 1;
      this.snowman.scale.set(k, Math.max(0.02, pop * melt * k), k);
      this.snowman.position.set(S.x, S.y, S.z);
      this.snowman.rotation.y = Math.sin(t * 1.5) * 0.15;
      const arm = this.snowman.userData.arm;
      arm.rotation.x = 1.0 + Math.max(0, Math.sin(Math.min(1, (THROW_EVERY - S.nextThrow) / 0.3) * Math.PI)) * 1.2;
    }
    this.balls.forEach((m, i) => {
      const b = ev.balls[i];
      m.visible = !!(S && b && !b.hit);
      if (!m.visible) return;
      const k = Math.max(0, Math.min(1, (S.age - b.t0) / (b.t1 - b.t0)));
      const to = b.to.sled.p;
      m.position.set(b.from.x + (to.x - b.from.x) * k, b.from.y + (to.y + 1.2 - b.from.y) * k + Math.sin(k * Math.PI) * 3, b.from.z + (to.z - b.from.z) * k);
    });
  }

  hide() { this.wall.visible = false; this.snowman.visible = false; for (const m of this.balls) m.visible = false; }
}
