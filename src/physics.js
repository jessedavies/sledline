import * as THREE from 'three';
import { LANE_HALF } from './course.js';
import { mulberry32 } from './rng.js';
import { buildRiderModel, buildCanopy } from './rider.js';
import { RaceEvents } from './events.js';

export const G = 14;
const DRAG = 0.0042;
const LINE_T = 0.13;
const RAIL_R = 0.09;
const CRASH_IMPACT = 19;
const AG_TANGENT = 0.4;
// Soft landings (a setting): a parachute opens once a rider has dropped this far from
// the top of a jump. It only lasts CHUTE_TIME, so it breaks a fall without stalling the
// race; a rider who then falls another CHUTE_DROP gets a fresh one.
const CHUTE_DROP = 6;
const CHUTE_SINK = 4; // m/s
const CHUTE_DRAG = 0.25; // forward speed lost per second
export const CHUTE_TIME = 2;
export const CHUTE_COOLDOWN = 2;
export const FINISH_BRAKE = 2; // per second, on the ground after the finish line // after one packs away, no new parachute for this long

function clampLean(value) { return Math.max(-0.35, Math.min(0.35, value)); }

const _n = new THREE.Vector3();
const _t = new THREE.Vector3();
const _v = new THREE.Vector3();
const _c = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);

export class Body {
  constructor(r) {
    this.p = new THREE.Vector3();
    this.v = new THREE.Vector3();
    this.r = r;
    this.n = new THREE.Vector3(0, 1, 0);
    this.ground = false;
    this.kind = null; // terrain | line | rail
    this.lineType = null;
    this.impact = 0;
    this.agTimer = 0;
    this.agN = new THREE.Vector3();
    this.mu = 0.035;
    this.events = { boost: 0, bounce: 0, grind: false };
  }
}

// One integration substep for a body against the world
export function stepBody(b, dt, world) {
  const { course, lines, rails } = world;
  const prevX = b.p.x, prevY = b.p.y;
  const ev = b.events;
  ev.grind = false;
  // gravity (anti-grav lines pull riders into their surface)
  if (b.agTimer > 0) {
    b.agTimer -= dt;
    _v.set(0, -G, 0);
    const along = _v.dot(b.agN);
    // weakened tangential gravity (loops are easy to carry), normal part replaced with suction
    b.v.addScaledVector(_v, AG_TANGENT * dt).addScaledVector(b.agN, -along * AG_TANGENT * dt - G * 1.15 * dt);
  } else {
    b.v.y -= G * dt;
  }
  const sp = b.v.length();
  b.v.multiplyScalar(1 / (1 + DRAG * (b.dragFactor ?? 1) * sp * dt));
  b.p.addScaledVector(b.v, dt);

  b.ground = false;
  b.kind = null;
  b.lineType = null;
  b.impact = 0;
  let nAcc = 0;
  _c.set(0, 0, 0);

  // --- terrain ---
  const h = course.groundAt(b.p.x, b.p.z);
  if (h !== null && b.p.y - b.r < h && (prevY - b.r >= h - 0.35 || h - (b.p.y - b.r) < 0.35)) {
    course.groundNormalAt(b.p.x, b.p.z, _n);
    const pen = (h - (b.p.y - b.r)) * _n.y;
    b.p.addScaledVector(_n, pen);
    if (b.p.y - b.r < h - 0.02) b.p.y = h + b.r - 0.02;
    const mu = b.p.x > course.finishX + 3 ? Math.max(b.mu, 0.5) : b.mu;
    resolve(b, _n, 0.04, mu, dt);
    b.kind = 'terrain';
    _c.add(_n); nAcc++;
  }

  // --- drawn lines (10 m wide lane) ---
  if (Math.abs(b.p.z) < LANE_HALF + 0.35) {
    const rr = b.r + LINE_T;
    let hit = null, hitN = null, hitT = 0;
    lines.near(b.p.x, rr + 1, (s) => {
      const t0 = (b.p.x - s.ax) * s.tx + (b.p.y - s.ay) * s.ty;
      const t = t0 < 0 ? 0 : t0 > s.len ? s.len : t0;
      const cx = s.ax + s.tx * t, cy = s.ay + s.ty * t;
      let dx = b.p.x - cx, dy = b.p.y - cy;
      const d = Math.hypot(dx, dy);
      if (d >= rr) return;
      // one-way surfaces (like Line Rider): bodies below a line pass through,
      // bodies just under it get scooped up on top (ramp-on)
      // while stuck to an anti-grav stroke, pass through distant parts of the
      // same stroke (a loop's exit crossing its own entry)
      if (s.type === 'antigrav' && b.agTimer > 0 && s.stroke && s.stroke === b.agStroke &&
          Math.abs(s.s0 + t - b.agS) > 4) return;
      let sd = dx * -s.ty + dy * s.tx;
      // anti-grav is two-sided: ride whichever face the body arrived from,
      // so ceilings and loops work regardless of stroke direction
      let side = 1;
      if (s.type === 'antigrav') {
        const psd = (prevX - s.ax) * -s.ty + (prevY - s.ay) * s.tx;
        side = Math.abs(psd) > 1e-4 ? Math.sign(psd) : (Math.sign(sd) || 1);
        sd *= side;
      } else if (sd < (t !== t0 ? 0 : -rr * 0.55)) return;
      if (sd < 0 || d < 1e-5) {
        // slightly tunnelled: always resolve onto the riding side
        dx = -s.ty * side; dy = s.tx * side;
        b.p.x = cx + dx * rr; b.p.y = cy + dy * rr;
      } else {
        dx /= d; dy /= d;
        b.p.x += dx * (rr - d);
        b.p.y += dy * (rr - d);
      }
      _n.set(dx, dy, 0);
      hit = s; hitN = _n.clone(); hitT = t;
      const e = s.type === 'bounce' ? 0.85 : 0.02;
      const vn = b.v.dot(_n);
      const sp0 = b.v.length();
      resolve(b, _n, e, s.type === 'antigrav' ? 0.012 : 0.03, dt);
      // anti-grav carries speed around curves: glancing contacts redirect
      // velocity along the surface instead of clipping it at every polyline corner
      if (s.type === 'antigrav' && vn > -0.35 * sp0 && b.v.lengthSq() > 1e-6) {
        b.v.setLength(Math.max(0, sp0 - 0.012 * G * dt));
      }
      if (s.type === 'bounce' && vn < -1.5) {
        b.v.addScaledVector(_n, 5.5);
        ev.bounce = Math.max(ev.bounce, -vn);
      }
    });
    if (hit) {
      b.kind = 'line';
      b.lineType = hit.type;
      _c.add(hitN); nAcc++;
      if (hit.type === 'boost') {
        const along = b.v.x * hit.tx + b.v.y * hit.ty;
        const dir = Math.abs(along) > 0.5 ? Math.sign(along) : 1;
        b.v.x += hit.tx * dir * 30 * dt;
        b.v.y += hit.ty * dir * 30 * dt;
        ev.boost = 0.15;
      }
      if (hit.type === 'antigrav') {
        b.agTimer = 0.2;
        b.agN.copy(hitN);
        b.agStroke = hit.stroke;
        b.agS = (hit.s0 ?? 0) + hitT;
      }
      // lane lips keep riders on the run
      const lim = LANE_HALF - 0.45;
      if (Math.abs(b.p.z) > lim) {
        const s = Math.sign(b.p.z);
        b.p.z = s * lim;
        if (b.v.z * s > 0) b.v.z = -b.v.z * 0.35;
      }
    }
  }

  // --- rails ---
  for (const r of rails) {
    if (b.p.x < r.a.x - 1 || b.p.x > r.b.x + 1) continue;
    _t.subVectors(r.b, r.a);
    const len = _t.length();
    _t.divideScalar(len);
    _v.subVectors(b.p, r.a);
    let s = _v.dot(_t);
    s = s < 0 ? 0 : s > len ? len : s;
    const cp = _v.copy(r.a).addScaledVector(_t, s);
    const d = new THREE.Vector3().subVectors(b.p, cp);
    const dist = d.length();
    const rr = b.r + RAIL_R;
    if (dist >= rr) continue;
    if (d.y > dist * 0.25 && b.v.y < 4) {
      // grind: lock on top of the rail
      _n.copy(UP).addScaledVector(_t, -_t.y).normalize();
      b.p.copy(cp).addScaledVector(_n, rr);
      const side = new THREE.Vector3().crossVectors(_t, _n);
      b.v.addScaledVector(side, -b.v.dot(side) * 0.9);
      resolve(b, _n, 0, 0.01, dt);
      ev.grind = true;
      b.kind = 'rail';
    } else {
      d.divideScalar(dist || 1);
      b.p.addScaledVector(d, rr - dist);
      _n.copy(d);
      resolve(b, _n, 0.3, 0.05, dt);
    }
    _c.add(_n); nAcc++;
  }

  if (nAcc) {
    b.ground = true;
    b.n.copy(_c).normalize();
  }
}

function resolve(b, n, e, mu, dt) {
  const vn = b.v.dot(n);
  if (vn < 0) {
    b.impact = Math.max(b.impact, -vn);
    b.v.addScaledVector(n, -vn * (1 + e));
  }
  // kinetic friction
  const vt = _t.copy(b.v).addScaledVector(n, -b.v.dot(n));
  const sp = vt.length();
  if (sp > 1e-4) {
    const press = Math.max(0.2, Math.abs(n.y)) * G;
    const dv = Math.min(sp, mu * press * dt);
    b.v.addScaledVector(vt, -dv / sp);
  }
}

// ---------------------------------------------------------------------------
export class Rider {
  constructor(i, seed, scene) {
    const rand = mulberry32(seed * 31 + i * 977);
    this.i = i;
    this.model = buildRiderModel(rand);
    this.scene = scene;
    scene.add(this.model.root);
    this.sled = new Body(this.model.kind === 'tube' ? 0.55 : 0.45);
    this.person = new Body(0.38);
    this.person.mu = 0.55;
    this.q = new THREE.Quaternion();
    this.pq = new THREE.Quaternion();
    this.w = new THREE.Vector3();
    this.personW = new THREE.Vector3();
    this.personQ = new THREE.Quaternion();
    this.color = this.model.person.userData.jacket;
    this.nerve = 0.75 + rand() * 0.5;
    this.phase = rand() * Math.PI * 2;
    this.sled.dragFactor = 0.86 + rand() * 0.28;
  }

  reset(x, z, delay) {
    const b = this.sled;
    b.p.set(x, 0, z);
    b.p.y = this.course.heightAt(x, z) + b.r + 0.02;
    b.v.set(0, 0, 0);
    b.agTimer = 0;
    this.state = 'ready';
    this.delay = delay;
    this.q.identity();
    this.w.set(0, 0, 0);
    this.air = 0;
    this.spin = 0;
    this.maxAir = 0;
    this.flips = 0;
    this.topSpeed = 0;
    this.doneTimer = 0;
    this.finished = false;
    this.wasGround = true;
    this.lane = z;
    this.sway = 0;
    this.compression = 0;
    this.lastVz = 0;
    this.apex = b.p.y;
    this.chute = false;
    this.chuteT = 0;
    this.chuteAge = 0;
    this.chuteCool = 0;
    this.attach();
    this.syncModel(0);
  }

  attach() {
    const { root, person, seat } = this.model;
    if (person.parent !== root) {
      root.add(person);
    }
    person.position.copy(seat);
    person.quaternion.identity();
    person.scale.setScalar(1.04 * person.userData.stature);
    const u = person.userData;
    u.arms.forEach((a) => (a.rotation.z = 1.25));
  }

  crash(sim) {
    if (this.state !== 'riding') return;
    this.state = 'crashed';
    const { person } = this.model;
    const pb = this.person;
    const up = _v.set(0, 1, 0).applyQuaternion(this.q);
    pb.p.copy(this.sled.p).addScaledVector(up, 0.7);
    pb.v.copy(this.sled.v).multiplyScalar(0.8).addScaledVector(up, 2.5);
    pb.v.y += 3;
    pb.agTimer = 0;
    this.sled.v.multiplyScalar(0.7);
    this.personQ.copy(this.q);
    this.personW.set((sim.rand() - 0.5) * 10, (sim.rand() - 0.5) * 6, -6 - sim.rand() * 6);
    this.scene.add(person);
    person.scale.setScalar(1.04 * person.userData.stature * 1.08);
    person.userData.arms.forEach((a) => (a.rotation.z = 2.8));
    sim.emit('crash', this);
  }

  step(dt, sim) {
    const b = this.sled;
    if (this.state === 'ready') {
      this.delay -= dt;
      if (this.delay <= 0) {
        this.state = 'riding';
        b.v.set(7 + sim.rand() * 1.5, 0, (sim.rand() - 0.5) * 0.8);
        sim.emit('go', this);
      } else return;
    }
    if (this.state === 'lost') return;

    stepBody(b, dt, sim.world);
    this.updateChute(dt, sim);
    if (this.state === 'riding' && b.ground && b.kind === 'line') {
      const target = this.lane + Math.sin(sim.time * 0.8 + this.phase) * 0.25;
      b.v.z += ((target - b.p.z) * 0.7 * this.nerve - b.v.z * 1.4) * dt;
    }
    this.sway += (clampLean((b.v.z - this.lastVz) / dt * -0.035) - this.sway) * (1 - Math.exp(-dt * 5));
    this.lastVz = b.v.z;
    this.compression = Math.max(this.compression * Math.exp(-dt * 7), Math.min(1, b.impact / 18));
    // riders paddle off the flat start pad if they've been jostled to a stop
    if (this.state === 'riding' && b.ground && b.p.x < 4 && b.v.x < 4) b.v.x += 9 * dt;
    const sp = b.v.length();
    if (this.state === 'riding') this.topSpeed = Math.max(this.topSpeed, sp);

    // orientation
    const prevQ = this.pq.copy(this.q);
    if (b.ground) {
      const n = b.n;
      const upNow = _v.set(0, 1, 0).applyQuaternion(this.q);
      const landing = !this.wasGround && this.air > 0.25;
      const onAG = b.kind === 'line' && b.lineType === 'antigrav';
      // judge landing in the pitch plane only (roll is cosmetic)
      const pu = Math.hypot(upNow.x, upNow.y) || 1, pn = Math.hypot(n.x, n.y) || 1;
      const pitchDot = (upNow.x * n.x + upNow.y * n.y) / (pu * pn);
      if (landing && pitchDot < -0.2 && this.air > 0.4 && !onAG && !this.finished) this.crash(sim);
      const fwd = _t.copy(b.v).addScaledVector(n, -b.v.dot(n));
      if (fwd.lengthSq() < 0.05) fwd.set(1, 0, 0).applyQuaternion(this.q).addScaledVector(n, -n.dot(fwd));
      fwd.normalize();
      const side = new THREE.Vector3().crossVectors(fwd, n).normalize();
      const f2 = new THREE.Vector3().crossVectors(n, side);
      _m.makeBasis(f2, n, side);
      _q.setFromRotationMatrix(_m);
      this.q.slerp(_q, 1 - Math.exp(-dt * 22));
      // angular velocity from orientation change
      const dq = _q.copy(this.q).multiply(prevQ.clone().invert());
      if (dq.w < 0) { dq.x = -dq.x; dq.y = -dq.y; dq.z = -dq.z; dq.w = -dq.w; }
      const ang = 2 * Math.acos(Math.min(1, dq.w));
      const s = Math.sqrt(1 - dq.w * dq.w);
      if (s > 1e-5) this.w.lerp(_v.set(dq.x / s, dq.y / s, dq.z / s).multiplyScalar(ang / dt), 0.08);
      else this.w.multiplyScalar(0.8);
      // only pitch carries into the air; clamp so bumps don't fling riders into spins
      this.w.x *= 0.3; this.w.y *= 0.3;
      if (this.w.length() > 5) this.w.setLength(5);
      if (!this.wasGround) this.land(sim);
      this.air = 0;
      this.spin = 0;
    } else {
      this.air += dt;
      const wl = this.w.length();
      if (wl > 1e-4) {
        _q.setFromAxisAngle(_v.copy(this.w).divideScalar(wl), wl * dt);
        this.q.premultiply(_q);
      }
      this.spin += this.w.z * dt;
      this.w.multiplyScalar(Math.exp(-dt * 0.15));
      if (this.chute) {
        // hanging under the gear: upright, facing the way it drifts, no tumbling
        this.w.multiplyScalar(Math.exp(-dt * 6));
        const fwd = _t.set(b.v.x, 0, b.v.z);
        if (fwd.lengthSq() < 0.01) fwd.set(1, 0, 0);
        fwd.normalize();
        const side = new THREE.Vector3().crossVectors(fwd, UP).normalize();
        _m.makeBasis(fwd, UP, side);
        _q.setFromRotationMatrix(_m);
        this.q.slerp(_q, 1 - Math.exp(-dt * 5));
      } else if (Math.abs(this.w.z) < 2.5 && sp > 3) {
        // gentle aero alignment so ordinary jumps land nose-first
        const fwd = _t.copy(b.v).normalize();
        const side = new THREE.Vector3().crossVectors(fwd, UP).normalize();
        const up = new THREE.Vector3().crossVectors(side, fwd);
        _m.makeBasis(fwd, up, side);
        _q.setFromRotationMatrix(_m);
        this.q.slerp(_q, 1 - Math.exp(-dt * 1.6));
      }
    }

    if (this.state === 'riding') {
      const finish = sim.course.finish;
      if (!this.finished && b.p.x > finish.x && Math.abs(b.p.z) <= LANE_HALF && b.p.y >= finish.y - 0.5 && b.p.y <= finish.y + 5) {
        this.finished = true;
        sim.emit('finish', this);
      }
      // a rider over the line has done their race: a rough landing on the apron is a skid
      if (b.impact > CRASH_IMPACT && !this.finished) this.crash(sim);
      // Over the line, riders dig in and skid to a stop in the finish area. Plain snow
      // alone takes 100 m+ from race speed, which carried them off the end of the mountain.
      if (this.finished) {
        const k = b.ground ? FINISH_BRAKE : FINISH_BRAKE * 0.3;
        b.v.x *= Math.exp(-dt * k);
        b.v.z *= Math.exp(-dt * k * 2);
      }
    }

    // crashed person tumbles
    if (this.state === 'crashed') {
      const pb = this.person;
      stepBody(pb, dt, sim.world);
      if (pb.ground) {
        this.personW.multiplyScalar(Math.exp(-dt * 6));
        if (pb.impact > 4) sim.emit('thud', this, pb);
      }
      const wl = this.personW.length();
      if (wl > 1e-4) {
        _q.setFromAxisAngle(_v.copy(this.personW).divideScalar(wl), wl * dt);
        this.personQ.premultiply(_q);
      }
      if (pb.v.length() < 0.6) this.doneTimer += dt;
    }

    // lost in a crevasse / off the edge
    const ref = this.state === 'crashed' ? this.person.p : b.p;
    const base = sim.course.envAt(ref.x);
    let floor = base - 40;
    sim.world.lines.near(ref.x, 24, (s) => { floor = Math.min(floor, s.ay - 16, s.by - 16); });
    if (ref.y < floor) {
      if (this.state === 'riding') sim.emit('fall', this);
      this.state = 'lost';
      this.model.root.visible = false;
      this.model.person.visible = false;
    }
    if (this.finished && sp < 1.5) this.doneTimer += dt;
    if (this.state === 'riding' && sp < 0.4) this.doneTimer += dt * 0.25;
    this.wasGround = b.ground;
  }

  updateChute(dt, sim) {
    const b = this.sled;
    if (this.chuteCool > 0) this.chuteCool -= dt;
    if (b.ground || this.state !== 'riding') {
      this.apex = b.p.y;
      if (this.chute) { this.chute = false; sim.emit('chuteaway', this); }
      return;
    }
    this.apex = Math.max(this.apex, b.p.y);
    if (!this.chute && sim.parachutes && !(this.chuteCool > 0) && b.agTimer <= 0 && b.v.y < -10 && this.apex - b.p.y > CHUTE_DROP) {
      this.chute = true;
      this.chuteT = 0;
      this.chuteAge = 0;
      sim.emit('chute', this);
    }
    if (!this.chute) return;
    this.chuteAge += dt;
    if (this.chuteAge > CHUTE_TIME) {
      // cut away: the next fall is measured from here, after a cooldown
      this.chute = false;
      this.chuteCool = CHUTE_COOLDOWN;
      this.apex = b.p.y;
      sim.emit('chuteaway', this);
      return;
    }
    if (b.v.y < -CHUTE_SINK) b.v.y += (-CHUTE_SINK - b.v.y) * (1 - Math.exp(-dt * 4));
    b.v.x *= Math.exp(-dt * CHUTE_DRAG);
    b.v.z *= Math.exp(-dt * 0.6);
  }

  land(sim) {
    if (this.air > 0.5) {
      this.maxAir = Math.max(this.maxAir, this.air);
      const flips = Math.floor((Math.abs(this.spin) + 0.9) / (Math.PI * 2));
      if (flips > 0 && this.state === 'riding') {
        this.flips += flips;
        sim.emit('flip', this, flips);
      }
      if (this.air > 1.6 && this.state === 'riding') sim.emit('bigair', this, this.air);
    }
    sim.emit('land', this, this.sled.impact);
  }

  get done() {
    return this.state === 'lost' || this.doneTimer > 2.2;
  }

  syncModel(t, dt = 1 / 60) {
    const { root, person } = this.model;
    const b = this.sled;
    const up = _v.set(0, 1, 0).applyQuaternion(this.q);
    root.position.copy(b.p).addScaledVector(up, -b.r);
    root.quaternion.copy(this.q);
    const u = person.userData;
    const sp = b.v.length();
    this.syncChute(t, dt);
    u.scarf.rotation.z = 0.3 + Math.sin(t * 22 + this.i) * Math.min(0.5, sp * 0.03);
    u.scarf.rotation.y = Math.sin(t * 17 + this.i * 2) * 0.25;
    if (this.state === 'crashed') {
      person.position.copy(this.person.p).addScaledVector(UP, -0.3);
      person.quaternion.copy(this.personQ);
      u.arms.forEach((a, k) => (a.rotation.z = 2.4 + Math.sin(t * 14 + k * 2) * 0.6));
      u.legs.forEach((l, k) => (l.rotation.z = 0.6 + Math.sin(t * 11 + k * 3) * 0.6));
    } else if (this.state === 'riding' || this.state === 'ready' || this.state === 'stuck') {
      const airPose = this.chute || (!b.ground && this.air > 0.35);
      const target = airPose ? 2.6 : 1.25;
      const ease = 1 - Math.exp(-dt * 9);
      u.arms.forEach((a, k) => {
        const brace = Math.sin(t * 2.1 + this.phase + k) * Math.min(0.07, sp * 0.002);
        a.rotation.z += (target + brace + this.compression * 0.16 - a.rotation.z) * ease;
      });
      u.torso.rotation.z += ((airPose ? 0.13 : -0.08 - Math.min(0.35, sp * 0.009)) - u.torso.rotation.z) * ease;
      u.torso.rotation.x += (this.sway + Math.sin(t * 1.7 + this.phase) * 0.018 - u.torso.rotation.x) * ease;
      u.torso.position.y = -this.compression * 0.1;
      u.legs.forEach((leg, k) => { leg.rotation.z += ((airPose ? -0.22 : 0.06) + this.compression * 0.2 + Math.sin(t * 2 + this.phase + k) * 0.015 - leg.rotation.z) * ease; });
      if (this.finished && sp < 3) u.arms.forEach((a, k) => (a.rotation.z = 2.8 + Math.sin(t * 9 + k) * 0.25));
    }
  }

  syncChute(t, dt) {
    // pops open with a little overshoot, packs away fast on touchdown
    this.chuteT = this.chute ? Math.min(1, this.chuteT + dt / 0.35) : Math.max(0, this.chuteT - dt / 0.18);
    let c = this.model.canopy;
    if (!c) {
      if (this.chuteT <= 0) return;
      c = this.model.canopy = buildCanopy(this.color);
      this.model.root.add(c);
    }
    c.visible = this.chuteT > 0;
    if (!c.visible) return;
    const k = this.chuteT - 1;
    const s = this.chute ? 1 + 2.7 * k ** 3 + 1.7 * k ** 2 : this.chuteT; // ease out with overshoot
    c.scale.set(s, Math.max(0.05, s), s);
    c.rotation.x = Math.sin(t * 2.3 + this.phase) * 0.07;
    c.rotation.z = Math.sin(t * 1.9 + this.phase * 2) * 0.09;
  }

  dispose() {
    const geometries = new Set();
    const collect = (obj) => { if (obj.isMesh && obj.geometry) geometries.add(obj.geometry); };
    this.model.root.traverse(collect);
    this.model.person.traverse(collect);
    for (const geometry of geometries) geometry.dispose();
    this.scene.remove(this.model.root);
    this.scene.remove(this.model.person);
  }
}

// ---------------------------------------------------------------------------
export class Sim {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.riders = [];
    this.listeners = [];
    this.time = 0;
    this.seed = 1;
    this.parachutes = false;
    this.events = new RaceEvents(this);
  }
  get course() { return this.world.course; }
  on(fn) { this.listeners.push(fn); }
  emit(type, rider, a) { for (const fn of this.listeners) fn(type, rider, a); }

  setCount(n, seed) {
    for (const r of this.riders) r.dispose();
    this.riders = [];
    for (let i = 0; i < n; i++) {
      const r = new Rider(i, seed, this.scene);
      r.course = this.course;
      this.riders.push(r);
    }
    this.reset();
  }

  // Each race draws from its own seed, so the same race can be run again exactly (replays).
  reset(raceSeed = (Math.random() * 2 ** 32) >>> 0) {
    this.raceSeed = raceSeed;
    this.rand = mulberry32(raceSeed);
    this.events.reset(raceSeed);
    this.time = 0;
    const n = this.riders.length;
    const perRow = Math.min(n > 20 ? 6 : 5, n);
    this.riders.forEach((r, i) => {
      r.course = this.course;
      const row = Math.floor(i / perRow), col = i % perRow;
      const cols = Math.min(perRow, n - row * perRow);
      const z = cols === 1 ? 0 : -4.1 + (8.2 * col) / (cols - 1);
      r.model.root.visible = true;
      r.model.person.visible = true;
      r.reset(-6 - row * 2.4, z + (row % 2) * 0.5, 0.05 + row * 0.14 + col * 0.03);
    });
  }

  step(dt) {
    this.time += dt;
    const SUB = 4;
    const h = dt / SUB;
    for (let s = 0; s < SUB; s++) {
      for (const r of this.riders) r.step(h, this);
      this.collideRiders();
    }
    this.events.step(dt);
  }

  collideRiders() {
    const bodies = [];
    for (const r of this.riders) {
      // finished riders are out of the race and brake hard, so they pass through each
      // other rather than getting rammed off the mountain by the next rider in
      if (r.state === 'ready' || r.state === 'lost' || r.finished) continue;
      bodies.push({ b: r.sled, rad: 0.75, r });
      if (r.state === 'crashed') bodies.push({ b: r.person, rad: 0.45, r });
    }
    for (let i = 0; i < bodies.length; i++) {
      const A = bodies[i];
      for (let j = i + 1; j < bodies.length; j++) {
        const B = bodies[j];
        const dx = B.b.p.x - A.b.p.x;
        if (dx > 2 || dx < -2) continue;
        const dy = B.b.p.y - A.b.p.y, dz = B.b.p.z - A.b.p.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        const R = A.rad + B.rad;
        if (d2 >= R * R || d2 < 1e-8) continue;
        const d = Math.sqrt(d2);
        _n.set(dx / d, dy / d, dz / d);
        const pen = (R - d) * 0.5;
        A.b.p.addScaledVector(_n, -pen);
        B.b.p.addScaledVector(_n, pen);
        const rv = _v.subVectors(B.b.v, A.b.v).dot(_n);
        if (rv < 0) {
          const j2 = -rv * 0.65;
          A.b.v.addScaledVector(_n, -j2);
          B.b.v.addScaledVector(_n, j2);
          if (-rv > 3 && A.r !== B.r) this.emit('bump', A.r, -rv);
        }
      }
    }
  }

  get allDone() {
    return this.riders.every((r) => r.done);
  }
}
