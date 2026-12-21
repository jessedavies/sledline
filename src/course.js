import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mulberry32, makeNoise, smoothstep, clamp, lerp } from './rng.js';

export const LANE_HALF = 5; // drawn lines are 10 m wide
const BUILD_HALF = LANE_HALF + 1;

// ---------------------------------------------------------------------------
// Course data (pure, no three.js) – used by physics and rendering
// ---------------------------------------------------------------------------
// Scenery profile that follows the player's drawn route (static/boost/bounce).
// The ground hugs the line where it's skiable; where the line is steeper than a
// real slope (or climbs), the ground stays low and the line stands as a ramp.
const ENV_DOWN = 0.7; // ~35° – steepest groomed pitch
const ENV_UP = 0.3; // ground can't climb faster than this
const ENV_GAP = 0.3; // snow sits just under the ribbon
function routeProfile(route, base, X0, res, nx, startX, finishX) {
  const low = new Float32Array(nx).fill(Infinity);
  const lowType = new Array(nx).fill(null);
  for (const st of route) {
    if (st.type === 'antigrav') continue;
    for (let k = 0; k < st.pts.length - 1; k++) {
      const [ax, ay] = st.pts[k], [bx, by] = st.pts[k + 1];
      const x0 = Math.min(ax, bx), x1 = Math.max(ax, bx);
      const i0 = Math.max(0, Math.ceil((x0 - X0) / res)), i1 = Math.min(nx - 1, Math.floor((x1 - X0) / res));
      for (let i = i0; i <= i1; i++) {
        const x = X0 + i * res;
        const y = x1 - x0 < 1e-6 ? Math.min(ay, by) : ay + (by - ay) * (x - ax) / (bx - ax);
        if (y < low[i]) { low[i] = y; lowType[i] = st.type; }
      }
    }
  }
  const iS = Math.round((startX - X0) / res), iF = Math.round((finishX - X0) / res);
  const target = Float32Array.from(base);
  // known heights: drawn lines plus the start/finish aprons; interpolate across gaps
  const known = [];
  for (let i = iS; i <= iF; i++) {
    if (i === iS || i === iF) known.push([i, base[i]]);
    else if (Number.isFinite(low[i])) known.push([i, low[i] - ENV_GAP]);
  }
  for (let k = 0; k < known.length - 1; k++) {
    const [ia, ya] = known[k], [ib, yb] = known[k + 1];
    for (let i = ia; i <= ib; i++) target[i] = ya + (yb - ya) * (i - ia) / Math.max(1, ib - ia);
  }
  // largest slope-limited profile that never rises above the target
  const env = Float32Array.from(target);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = iS + 1; i <= iF; i++) env[i] = Math.min(env[i], env[i - 1] + ENV_UP * res);
    for (let i = iF - 1; i >= iS; i--) env[i] = Math.min(env[i], env[i + 1] + ENV_DOWN * res);
  }
  // soften the knees, but never above the line
  const blur = (a, r) => {
    const out = Float32Array.from(a);
    for (let i = iS + 1; i < iF; i++) {
      let sum = 0, n = 0;
      for (let k = Math.max(iS, i - r); k <= Math.min(iF, i + r); k++) { sum += a[k]; n++; }
      out[i] = sum / n;
    }
    return out;
  };
  let soft = blur(blur(env, 6), 6);
  for (let i = iS; i <= iF; i++) soft[i] = Math.min(soft[i], target[i]);
  // clamping to the line can re-steepen a knee; re-limit (only ever lowers)
  for (let i = iS + 1; i <= iF; i++) soft[i] = Math.min(soft[i], soft[i - 1] + ENV_UP * res);
  for (let i = iF - 1; i >= iS; i--) soft[i] = Math.min(soft[i], soft[i + 1] + ENV_DOWN * res);
  // lane is snow-filled wherever a line runs overhead; gaps stay open gullies
  let fill = new Float32Array(nx);
  for (let i = iS; i <= iF; i++) fill[i] = Number.isFinite(low[i]) ? 1 : 0;
  fill = blur(fill, 2);
  return { env: soft, fill, low, lowType };
}

export function generateCourse(seed, route = null) {
  const rand = mulberry32(seed);
  const noise = makeNoise(seed * 13 + 7);
  const R = (a, b) => a + (b - a) * rand();

  const L = 430;
  const X0 = -44, X1 = L + 44, W = 40;
  const res = 0.5;
  const nx = Math.round((X1 - X0) / res) + 1;
  const nz = Math.round((2 * W) / res) + 1;
  const runoutStart = L - 60;
  const finishX = L - 22;
  const startX = 2;

  // ---- base profile (integrated slope) ----
  const base = new Float32Array(nx);
  let y = 0;
  const slopeAt = (x) => {
    if (x < 0) return 0;
    let s = 0.42 + 0.17 * noise.n1(x / 58 + 3.1) + 0.06 * noise.n1(x / 15 + 9.7);
    s = clamp(s, 0.24, 0.7);
    s *= smoothstep(0, 16, x);
    s = lerp(s, 0.03, smoothstep(runoutStart, runoutStart + 34, x));
    if (x > L + 8) s = lerp(0.03, -0.3, smoothstep(L + 8, L + 26, x));
    return s;
  };
  for (let i = 0; i < nx; i++) {
    const x = X0 + i * res;
    base[i] = y;
    y -= slopeAt(x) * res;
  }

  // ---- features ----
  const features = [];
  const rails = [];
  const stepdowns = [];
  const bag = ['kicker', 'crevasse', 'rail', 'moguls', 'kicker', 'roller', 'stepdown', 'crevasse', 'kicker', 'rail', 'moguls', 'roller'];
  for (let i = bag.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [bag[i], bag[j]] = [bag[j], bag[i]];
  }
  // easy opener
  const first = bag.findIndex((t) => t === 'kicker' || t === 'moguls');
  [bag[0], bag[first]] = [bag[first], bag[0]];
  for (let i = 1; i < bag.length; i++) {
    if (bag[i] === 'crevasse' && (bag[i - 1] === 'stepdown' || bag[i - 1] === 'crevasse')) {
      const k = bag.findIndex((t, idx) => idx > i && t !== 'crevasse' && t !== 'stepdown');
      if (k > 0) [bag[i], bag[k]] = [bag[k], bag[i]];
    }
  }

  let cx = 34;
  let bi = 0;
  while (cx < runoutStart - 30 && bi < bag.length) {
    const type = bag[bi++];
    if (type === 'kicker') {
      const len = R(6, 8.5);
      const f = { type, xa: cx, xb: cx + len + 1, xk: cx + len, len, zc: R(-2.2, 2.2), wz: R(3.6, 5.4), h: R(1.8, 2.9) };
      features.push(f);
      cx += len + R(22, 34);
    } else if (type === 'moguls') {
      const len = R(34, 48);
      features.push({ type, xa: cx, xb: cx + len, ph: R(0, 6.28), amp: R(0.45, 0.65) });
      cx += len + R(10, 18);
    } else if (type === 'crevasse') {
      const w = R(8, 12.5);
      cx += 4;
      features.push({ type, xa: cx - 2, xb: cx + w + 2, xc: cx + w / 2, w, depth: R(14, 18), ridge: R(2.6, 3.6) });
      cx += w + R(18, 26);
    } else if (type === 'roller') {
      const len = R(18, 26);
      features.push({ type, xa: cx, xb: cx + len, len, amp: R(1.8, 3) });
      cx += len + R(10, 16);
    } else if (type === 'stepdown') {
      const drop = R(3.2, 5);
      stepdowns.push({ xs: cx + 4, drop });
      features.push({ type, xa: cx + 4, xb: cx + 6, drop });
      cx += R(26, 34);
    } else if (type === 'rail') {
      const len = R(15, 22);
      const two = rand() < 0.55;
      const zr = R(9, 10.5) * (two || rand() < 0.5 ? 1 : -1);
      const zs = two ? [zr, -zr] : [zr];
      for (const z of zs) {
        features.push({ type: 'railramp', xa: cx, xb: cx + 4.2, xk: cx + 4, len: 4, zc: z, wz: 0.75, h: 0.75 });
        rails.push({ xa: cx + 4, xb: cx + 4 + len, z });
      }
      cx += len + 4 + R(14, 22);
    }
  }

  // apply stepdowns into base profile
  for (const s of stepdowns) {
    for (let i = 0; i < nx; i++) {
      const x = X0 + i * res;
      base[i] -= s.drop * smoothstep(s.xs, s.xs + 1.3, x);
    }
  }
  const baseAt = (x) => {
    const fx = clamp((x - X0) / res, 0, nx - 1.001);
    const i = Math.floor(fx);
    return base[i] + (base[i + 1] - base[i]) * (fx - i);
  };

  const prof = route && route.length ? routeProfile(route, base, X0, res, nx, startX, finishX) : null;
  const sample = (arr, x) => {
    const fx = clamp((x - X0) / res, 0, nx - 1.001);
    const i = Math.floor(fx);
    return arr[i] + (arr[i + 1] - arr[i]) * (fx - i);
  };
  // scenery datum: the drawn route when there is one, else the seed's slope
  const envAt = prof ? (x) => sample(prof.env, x) : baseAt;
  const fillAt = prof ? (x) => sample(prof.fill, x) : () => 0;

  function featureDelta(x, z) {
    let d = 0;
    for (const f of features) {
      // the player's route replaces seeded landforms that would fight it
      if (prof && f.type !== 'railramp' && f.type !== 'moguls') continue;
      if (x < f.xa - 2 || x > f.xb + 2) continue;
      if (f.type === 'kicker' || f.type === 'railramp') {
        const sz = smoothstep(f.wz + 0.35, f.wz - 0.05, Math.abs(z - f.zc));
        if (sz <= 0) continue;
        const x0 = f.xk - f.len;
        let p = 0;
        if (x >= x0 && x <= f.xk) p = Math.pow((x - x0) / f.len, 1.7);
        else if (x > f.xk && x < f.xk + 0.45) p = 1 - (x - f.xk) / 0.45;
        d += f.h * p * sz;
      } else if (f.type === 'moguls') {
        const env = smoothstep(f.xa, f.xa + 6, x) * smoothstep(f.xb, f.xb - 6, x);
        const a = Math.sin(x * 0.6 + z * 0.45 + f.ph);
        const b = Math.sin(z * 0.62 - x * 0.22 + f.ph * 1.7);
        d += f.amp * env * (a * b * 1.6 + 0.25);
      } else if (f.type === 'crevasse') {
        const jag = 0.7 * noise.n2(z * 0.35, f.xc);
        const half = f.w / 2 + jag;
        const dx = Math.abs(x - f.xc);
        d -= f.depth * smoothstep(half, half - 1.3, dx);
        // snow cornice on the take-off edge
        const lipX = f.xc - half;
        d += 0.45 * smoothstep(lipX - 4, lipX - 0.4, x) * smoothstep(lipX + 0.3, lipX - 0.4, x);
        // raised far wall – you can't just fly over it
        const farX = f.xc + half;
        d += f.ridge * smoothstep(farX - 1.3, farX + 0.2, x) * (1 - smoothstep(farX + 1, farX + 13, x));
      } else if (f.type === 'roller') {
        const t = (x - f.xa) / f.len;
        if (t > 0 && t < 1) d += f.amp * Math.pow(Math.sin(Math.PI * t), 2);
      }
    }
    return d;
  }

  function naturalHeight(x, z) {
    const az = Math.abs(z);
    const datum = envAt(x);
    let h = datum;
    h += 0.011 * Math.min(az, 13) ** 2;
    h += 3.2 * Math.pow(smoothstep(12, 21, az), 1.4);
    h += 0.55 * noise.fbm(x * 0.09, z * 0.18, 3) * smoothstep(13, 19, az);
    const ripple = 0.16 * Math.sin(x * 0.72 + z * 0.48 + 1.6 * noise.n2(x * 0.03, z * 0.05));
    h += ripple * smoothstep(-6, 8, x) * smoothstep(L + 6, L - 30, x);
    h += 0.35 * noise.fbm(x * 0.025, z * 0.04, 2);
    h += featureDelta(x, z);
    const bank = smoothstep(7, 17, az);
    const crest = Math.pow(0.5 + 0.5 * noise.n2(x * 0.023, z * 0.031 + 17), 2);
    h += bank * (crest * 11 + 2.5 * noise.fbm(x * 0.045, z * 0.065, 4));
    h += bank * Math.pow(Math.max(0, Math.sin(x * 0.042 + z * 0.15)), 3) * 2.4;
    // The mountain frames the drawing lane; it must not supply a second route.
    if (x > startX && x < finishX) {
      const shoulder = BUILD_HALF + 2.5 + 1.4 * noise.n1(x * 0.07);
      const clearance = smoothstep(shoulder + 3, BUILD_HALF, az);
      const gully = datum - 24 + 3 * noise.fbm(x * 0.035, z * 0.08, 3);
      // visual snow bed under drawn lines (physics still ignores the lane)
      const bed = datum - 0.05 + 0.006 * az * az;
      h = lerp(h, lerp(gully, bed, fillAt(x)), clearance);
    }
    return h;
  }

  // The finish apron starts level across the whole lane, at the height lines arrive at.
  // The valley's bowl made it up to 0.4 m higher off-centre, a step that launched riders
  // at race speed. It blends back into the natural snow over the next 16 m.
  const apronY = naturalHeight(finishX, 0);
  function rawHeight(x, z) {
    const h = naturalHeight(x, z);
    if (x < finishX || x > finishX + 16) return h;
    const w = smoothstep(BUILD_HALF + 3, BUILD_HALF, Math.abs(z)) * smoothstep(finishX + 16, finishX + 6, x);
    return lerp(h, apronY, w);
  }

  const H = new Float32Array(nx * nz);
  for (let i = 0; i < nx; i++) {
    const x = X0 + i * res;
    for (let j = 0; j < nz; j++) {
      const z = -W + j * res;
      H[i * nz + j] = rawHeight(x, z);
    }
  }

  function heightAt(x, z) {
    const fx = (x - X0) / res, fz = (z + W) / res;
    if (fx < 0 || fz < 0 || fx >= nx - 1 || fz >= nz - 1) return -1e4;
    const i = fx | 0, j = fz | 0;
    const tx = fx - i, tz = fz - j;
    const k = i * nz + j;
    const a = H[k], b = H[k + nz], c = H[k + 1], d = H[k + nz + 1];
    return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
  }
  function normalAt(x, z, out) {
    const e = 0.3;
    const hx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e);
    const hz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
    out.set(-hx, 1, -hz).normalize();
    return out;
  }
  function groundAt(x, z) {
    if (x > startX && x < finishX && Math.abs(z) <= BUILD_HALF) return null;
    return heightAt(x, z);
  }
  function groundNormalAt(x, z, out) {
    // Do not sample across the vertical edges of the launch/finish aprons.
    if (Math.abs(z) <= BUILD_HALF) {
      if (x <= startX) x = Math.min(x, startX - 0.3);
      else if (x >= finishX) x = Math.max(x, finishX + 0.3);
    }
    return normalAt(x, z, out);
  }
  const start = { x: startX, y: heightAt(startX, 0) };
  const finish = { x: finishX, y: heightAt(finishX, 0) };

  // ---- rails: straight bars that clear the terrain ----
  for (const r of rails) {
    let ya = heightAt(r.xa, r.z) + 0.78;
    let yb = heightAt(r.xb, r.z) + 0.55;
    for (let k = 1; k < 20; k++) {
      const t = k / 20;
      const x = lerp(r.xa, r.xb, t);
      const need = heightAt(x, r.z) + 0.4 - lerp(ya, yb, t);
      if (need > 0) { ya += need; yb += need; }
    }
    r.a = new THREE.Vector3(r.xa, ya, r.z);
    r.b = new THREE.Vector3(r.xb, yb, r.z);
  }

  // ---- stars ----
  const stars = [];
  for (const f of features) {
    if (f.type === 'crevasse') {
      stars.push({ x: f.xc, y: baseAt(f.xc) + R(2.5, 5), z: R(-2.5, 2.5) });
    } else if (f.type === 'kicker') {
      const x = f.xk + R(10, 14);
      stars.push({ x, y: baseAt(x) + R(4, 6.5), z: f.zc });
    }
  }
  let sx = 40;
  while (stars.length < 9 && sx < runoutStart) {
    sx += R(25, 45);
    const nearFeature = features.some((f) => sx > f.xa - 3 && sx < f.xb + 3);
    if (nearFeature) continue;
    const high = rand() < 0.4;
    const z = R(-3, 3);
    stars.push({ x: sx, y: baseAt(sx) + (high ? R(7, 10) : 1.4), z });
  }

  // ---- trees & rocks & flags ----
  const trees = [];
  const avoid = (x, z) => {
    if (x > -40 && x < -15 && z < -6 && z > -22) return true; // cabin
    if (x > finishX - 4 && x < finishX + 4 && Math.abs(z) < 13) return true; // finish arch
    return false;
  };
  for (let n = 0; n < 2600 && trees.length < 250; n++) {
    const x = R(X0 + 2, X1 - 2);
    const z = R(-W + 1.2, W - 1.2);
    const az = Math.abs(z);
    let p = smoothstep(12, 19, az) * (0.2 + 0.8 * (0.5 + 0.5 * noise.n2(x * 0.045, z * 0.09)));
    if (az < 13) p *= 0.25;
    if (x < 0) p *= 0.6;
    if (rand() > p || avoid(x, z)) continue;
    const h = heightAt(x, z);
    if (h < envAt(x) - 1.5) continue;
    trees.push({ x, y: h - 0.12, z, s: R(0.48, 1.05), r: R(0, 6.28), v: Math.floor(rand() * 3) });
  }
  const rocks = [];
  for (let n = 0; n < 900 && rocks.length < 190; n++) {
    const x = R(X0 + 1, X1 - 1);
    const z = (rand() < 0.5 ? -1 : 1) * R(11, W - 0.6);
    if (avoid(x, z)) continue;
    const h = heightAt(x, z);
    if (h < envAt(x) - 1.5) continue;
    rocks.push({ x, y: h - 0.15, z, s: R(0.6, 2.5), r: R(0, 6.28) });
  }
  const flags = [];
  for (let x = 12; x < runoutStart; x += R(16, 26)) {
    const z = (flags.length % 2 ? 1 : -1) * R(7.5, 9.5);
    if (heightAt(x, z) < envAt(x) - 1.5) continue;
    flags.push({ x, y: heightAt(x, z), z, c: flags.length % 3 === 0 ? 1 : 0 });
  }
  for (const f of features) {
    if (f.type !== 'crevasse' || prof) continue;
    for (const s of [-1, 1]) {
      const x = f.xc - f.w / 2 - 1.8;
      const z = s * R(6.2, 7.5);
      flags.push({ x, y: heightAt(x, z), z, c: 2 });
    }
  }

  return {
    seed, L, X0, X1, W, res, nx, nz, H, base, baseAt, envAt, profile: prof, heightAt, normalAt, groundAt, groundNormalAt,
    features, rails, stars, trees, rocks, flags, finishX, runoutStart,
    startX, start, finish,
  };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
const SNOW = new THREE.Color('#f3f7fb');
const SNOW_SHADE = new THREE.Color('#d9e5f1');
const ROCK = new THREE.Color('#7f705f');
const ROCK2 = new THREE.Color('#a48f70');
const ROCK3 = new THREE.Color('#5e5248');
const ICE = new THREE.Color('#8fc3de');

// Tileable wind-ripple + grain normal map: gives the snow real surface relief
let _snowNormal = null;
export function snowNormalTexture() {
  if (_snowNormal) return _snowNormal;
  const N = 512;
  const r = mulberry32(99);
  // tileable value noise on a lattice
  const lat = (G) => { const a = new Float32Array(G * G); for (let i = 0; i < a.length; i++) a[i] = r(); return a; };
  const octs = [[8, lat(8)], [16, lat(16)], [64, lat(64)], [128, lat(128)]];
  const vnoise = (u, v, G, a) => {
    const x = u * G, y = v * G, xi = Math.floor(x), yi = Math.floor(y);
    let fx = x - xi, fy = y - yi; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
    const g = (i, j) => a[((j % G + G) % G) * G + ((i % G + G) % G)];
    return lerp(lerp(g(xi, yi), g(xi + 1, yi), fx), lerp(g(xi, yi + 1), g(xi + 1, yi + 1), fx), fy);
  };
  const h = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = x / N, v = y / N;
    const warp = vnoise(u, v, 8, octs[0][1]) * 2.2 + vnoise(u, v, 16, octs[1][1]) * 0.6;
    // asymmetric wind ripples (sastrugi), 9 crests per tile, warped
    const ph = (v * 14 + u * 3 + warp * 0.6) % 1;
    const rip = Math.pow(Math.sin(ph * Math.PI), 2.2) * (0.55 + 0.45 * vnoise(u, v, 16, octs[1][1]));
    const grain = vnoise(u, v, 128, octs[3][1]) * 0.25 + vnoise(u, v, 64, octs[2][1]) * 0.25;
    h[y * N + x] = rip + grain;
  }
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d');
  const img = g.createImageData(N, N);
  const S = 2.2;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const hx = h[y * N + ((x + 1) % N)] - h[y * N + ((x - 1 + N) % N)];
    const hy = h[((y + 1) % N) * N + x] - h[((y - 1 + N) % N) * N + x];
    let nx = -hx * S, ny = -hy * S, nz = 1;
    const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    const k = (y * N + x) * 4;
    img.data[k] = (nx * 0.5 + 0.5) * 255; img.data[k + 1] = (ny * 0.5 + 0.5) * 255; img.data[k + 2] = (nz * 0.5 + 0.5) * 255; img.data[k + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  _snowNormal = t;
  return t;
}

export class TrackPainter {
  constructor(course) {
    this.course = course;
    this.canvas = document.createElement('canvas');
    this.canvas.width = 3072;
    this.canvas.height = 320;
    this.g = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    this.dirty = false;
    this.clear();
  }
  clear() {
    this.g.fillStyle = '#ffffff';
    this.g.fillRect(0, 0, this.canvas.width, this.canvas.height);
    this.texture.needsUpdate = true;
  }
  fade() {
    this.g.fillStyle = 'rgba(255,255,255,0.55)';
    this.g.fillRect(0, 0, this.canvas.width, this.canvas.height);
    this.texture.needsUpdate = true;
  }
  paint(x, z, width, strength) {
    const c = this.course;
    const u = ((x - c.X0) / (c.X1 - c.X0)) * this.canvas.width;
    const v = ((z + c.W) / (2 * c.W)) * this.canvas.height;
    const pxPerM = this.canvas.height / (2 * c.W);
    this.g.fillStyle = `rgba(150,172,198,${0.22 * strength})`;
    this.g.beginPath();
    this.g.ellipse(u, v, 1.6, Math.max(1, width * pxPerM * 0.5), 0, 0, Math.PI * 2);
    this.g.fill();
    this.dirty = true;
  }
  flush() {
    if (this.dirty) {
      this.texture.needsUpdate = true;
      this.dirty = false;
    }
  }
}

function mat(opts, clip) {
  const m = new THREE.MeshStandardMaterial(opts);
  if (clip) {
    m.clippingPlanes = [clip];
    m.clipShadows = true;
  }
  return m;
}

function buildTerrain(course, clip, trackTex) {
  const { nx, nz, H, X0, res, W, X1 } = course;
  const pos = new Float32Array(nx * nz * 3);
  const col = new Float32Array(nx * nz * 3);
  const uv = new Float32Array(nx * nz * 2);
  const tmp = new THREE.Color();
  const n = new THREE.Vector3();
  for (let i = 0; i < nx; i++) {
    const x = X0 + i * res;
    for (let j = 0; j < nz; j++) {
      const z = -W + j * res;
      const k = i * nz + j;
      const h = H[k];
      pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
      uv[k * 2] = (x - X0) / (X1 - X0);
      uv[k * 2 + 1] = (z + W) / (2 * W);
      // curvature-based shading (snow is bluer in hollows)
      const im = Math.max(0, i - 2), ip = Math.min(nx - 1, i + 2);
      const jm = Math.max(0, j - 2), jp = Math.min(nz - 1, j + 2);
      const lap = (H[im * nz + j] + H[ip * nz + j] + H[i * nz + jm] + H[i * nz + jp]) / 4 - h;
      course.normalAt(x, z, n);
      tmp.copy(SNOW).lerp(SNOW_SHADE, clamp(lap * 1.6, 0, 1));
      const steep = smoothstep(0.78, 0.5, n.y);
      const depth = smoothstep(-2, -9, h - course.envAt(x));
      const rockC = ROCK.clone().lerp(ROCK2, 0.5 + 0.5 * Math.sin(h * 1.7 + x * 0.05));
      tmp.lerp(rockC, steep * 0.9);
      tmp.lerp(ICE, depth * 0.55);
      if (x > course.finishX) tmp.multiplyScalar(0.985);
      col[k * 3] = tmp.r; col[k * 3 + 1] = tmp.g; col[k * 3 + 2] = tmp.b;
    }
  }
  const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
  let p = 0;
  for (let i = 0; i < nx - 1; i++) {
    for (let j = 0; j < nz - 1; j++) {
      const a = i * nz + j, b = (i + 1) * nz + j, c = a + 1, d = b + 1;
      idx[p++] = a; idx[p++] = c; idx[p++] = b;
      idx[p++] = b; idx[p++] = c; idx[p++] = d;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  const nm = snowNormalTexture();
  nm.repeat.set((X1 - X0) / 4, (2 * W) / 4);
  const m = mat({ vertexColors: true, roughness: 0.82, metalness: 0, map: trackTex, normalMap: nm, normalScale: new THREE.Vector2(0.32, 0.32) }, clip);
  applyRockDetail(m, true);
  const mesh = new THREE.Mesh(g, m);
  mesh.receiveShadow = true;
  mesh.castShadow = true;
  return mesh;
}

function buildCliffs(course, clip) {
  const noise = makeNoise(course.seed + 555);
  const { X0, X1, W } = course;
  const sides = [];
  const step = 1;
  const mk = (pts, out) => sides.push({ pts, out });
  const a = [], b = [], c = [], d = [];
  for (let x = X0; x <= X1 + 1e-6; x += step) { a.push([x, -W + 0.001]); c.push([x, W - 0.001]); }
  for (let z = -W; z <= W + 1e-6; z += step) { b.push([X1 - 0.001, z]); d.push([X0 + 0.001, z]); }
  mk(a, [0, -1]); mk(c.reverse(), [0, 1]); mk(b, [1, 0]); mk(d.reverse(), [-1, 0]);

  const geoms = [];
  const rows = [0, 0.45, 1.1, 1.7, 3.5, 5.5, 8, 13, 22, 36];
  const tmp = new THREE.Color();
  for (const s of sides) {
    const N = s.pts.length;
    const pos = [], col = [], idx = [];
    for (let i = 0; i < N; i++) {
      const [x, z] = s.pts[i];
      const top = course.heightAt(x, z);
      const bottom = course.envAt(x) - 36 + 2 * noise.n2(x * 0.08, z * 0.08);
      const taper = Math.min(1, i / 3, (N - 1 - i) / 3);
      for (let r = 0; r < rows.length; r++) {
        const t = rows[r];
        let yy = r === rows.length - 1 ? bottom : Math.max(bottom + 0.5, top - t);
        let o = 0;
        if (r === 1) o = 0.38;
        else if (r === 2) o = 0.12;
        else if (r > 2) o = 0.9 * noise.fbm(x * 0.15 + z * 0.15, yy * 0.22, 3) + 0.25;
        o *= taper;
        pos.push(x + s.out[0] * o, yy, z + s.out[1] * o);
        if (r <= 2) tmp.copy(r < 2 ? SNOW : SNOW_SHADE);
        else {
          const band = 0.5 + 0.5 * Math.sin(yy * 0.9 + noise.n2(x * 0.05, yy * 0.1) * 2.5);
          tmp.copy(ROCK).lerp(ROCK2, band).lerp(ROCK3, smoothstep(10, 22, top - yy) * 0.6);
          tmp.multiplyScalar(0.9 + 0.2 * noise.n2(x * 0.7 + z * 0.7, yy * 0.7));
        }
        col.push(tmp.r, tmp.g, tmp.b);
      }
    }
    const R = rows.length;
    for (let i = 0; i < N - 1; i++) {
      for (let r = 0; r < R - 1; r++) {
        const p0 = i * R + r, p1 = (i + 1) * R + r;
        idx.push(p0, p1, p0 + 1, p1, p1 + 1, p0 + 1);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    geoms.push(g);
  }
  const g = mergeGeometries(geoms);
  const m = mat({ vertexColors: true, roughness: 0.97, side: THREE.DoubleSide }, clip);
  applyRockDetail(m);
  const mesh = new THREE.Mesh(g, m);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function applyRockDetail(material, snow = false) {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = 'varying vec3 vStone;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvStone = (modelMatrix * vec4(position, 1.0)).xyz;');
    shader.fragmentShader = `varying vec3 vStone;
      float stoneHash(vec3 p) { return fract(sin(dot(p, vec3(127.1,311.7,74.7))) * 43758.5453); }
      float stoneNoise(vec3 p) {
        vec3 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
        return mix(mix(mix(stoneHash(i),stoneHash(i+vec3(1,0,0)),f.x),mix(stoneHash(i+vec3(0,1,0)),stoneHash(i+vec3(1,1,0)),f.x),f.y),
          mix(mix(stoneHash(i+vec3(0,0,1)),stoneHash(i+vec3(1,0,1)),f.x),mix(stoneHash(i+vec3(0,1,1)),stoneHash(i+vec3(1,1,1)),f.x),f.y),f.z);
      }\n` + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      float coarse = stoneNoise(vStone * vec3(0.3,0.7,0.3));
      float grain = stoneNoise(vStone * 4.0);
      float band = sin(vStone.y * 3.2 + coarse * 4.0 + sin(vStone.x * 0.1) * 2.0);
      float seams = smoothstep(0.82,0.99,band);
      float rockMix = ${snow ? 'smoothstep(0.65,0.95, 1.0 - abs(normalize(vNormal).y))' : '1.0'};
      diffuseColor.rgb *= mix(1.0, 0.76 + coarse*0.3 + grain*0.14 - seams*0.14, rockMix);
    `);
  };
  material.customProgramCacheKey = () => `alpine-rock-${snow}`;
}

// Cut-away face shown at z = 0 while editing: crisp per-pixel strata
const CAP_VS = `
attribute float depth;
varying float vDepth;
varying vec2 vXY;
#include <fog_pars_vertex>
void main() {
  vDepth = depth;
  vXY = position.xy;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const CAP_FS = `
uniform vec3 uSnow, uSnowShade, uRockA, uRockB, uRockC, uDark;
varying float vDepth;
varying vec2 vXY;
#include <fog_pars_fragment>
float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vn(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  float d = vDepth;
  // wavy snow/rock boundary
  float edge = 1.05 + 0.35 * vn(vec2(vXY.x * 0.35, 3.0)) + 0.15 * vn(vec2(vXY.x * 1.7, 7.0));
  vec3 col;
  if (d < edge) {
    col = mix(uSnow, uSnowShade, smoothstep(0.0, edge, d));
    if (d > edge - 0.12) col = mix(col, uRockC, 0.25);
  } else {
    // warped, posterised strata
    float warp = vn(vXY * vec2(0.04, 0.09)) * 5.0 + vn(vXY * 0.25) * 0.8 + vXY.x * 0.05;
    float y = vXY.y + warp;
    float layer = floor(y * 0.62);
    float k = h21(vec2(layer, 1.7));
    col = k < 0.33 ? uRockA : (k < 0.7 ? uRockB : uRockC);
    // thin dark seams between layers
    float fy = fract(y * 0.62);
    col *= 1.0 - 0.22 * (1.0 - smoothstep(0.0, 0.06, fy));
    col *= 1.0 + 0.1 * smoothstep(0.75, 1.0, fy);
    // pebbles / grit
    float peb = vn(vXY * vec2(2.2, 3.0));
    col *= 0.93 + 0.12 * step(0.72, peb);
    // darken with depth, and a soft shadow under the snow lip
    col = mix(col, uDark, smoothstep(4.0, 22.0, d) * 0.45);
    col *= 0.72 + 0.28 * smoothstep(edge, edge + 0.9, d);
  }
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;
function buildCap(course) {
  const pos = [], dep = [], idx = [];
  const rows = [0, 0.5, 1.0, 1.6, 2.5, 4, 7, 11, 16, 58];
  let n = 0;
  for (let x = course.X0; x <= course.X1; x += 0.5) {
    const top = course.heightAt(x, 0.001);
    const bottom = course.envAt(x) - 58;
    for (let r = 0; r < rows.length; r++) {
      const yy = r === rows.length - 1 ? bottom : Math.max(bottom + 0.3, top - rows[r]);
      pos.push(x, yy, 0.02);
      dep.push(top - yy);
    }
    n++;
  }
  const R = rows.length;
  for (let i = 0; i < n - 1; i++) {
    for (let r = 0; r < R - 1; r++) {
      const p0 = i * R + r, p1 = (i + 1) * R + r;
      idx.push(p0, p0 + 1, p1, p1, p0 + 1, p1 + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('depth', new THREE.Float32BufferAttribute(dep, 1));
  g.setIndex(idx);
  const m = new THREE.ShaderMaterial({
    vertexShader: CAP_VS, fragmentShader: CAP_FS, side: THREE.DoubleSide, fog: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      uSnow: { value: SNOW.clone() }, uSnowShade: { value: new THREE.Color('#c9d8ea') },
      uRockA: { value: new THREE.Color('#9a8467') }, uRockB: { value: new THREE.Color('#7c6b58') },
      uRockC: { value: new THREE.Color('#b29c7a') }, uDark: { value: new THREE.Color('#4a3f37') },
    }]),
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.receiveShadow = false;
  return mesh;
}

function colorize(g, color) {
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function jitter(g, amt, seed) {
  const r = mulberry32(seed);
  const p = g.attributes.position;
  const map = new Map();
  for (let i = 0; i < p.count; i++) {
    const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    if (!map.has(key)) map.set(key, [(r() - 0.5) * amt, (r() - 0.5) * amt * 0.5, (r() - 0.5) * amt]);
    const o = map.get(key);
    p.setXYZ(i, p.getX(i) + o[0], p.getY(i) + o[1], p.getZ(i) + o[2]);
  }
  return g;
}

export function makeTreeGeometry(variant) {
  const rand = mulberry32(1234 + variant * 99);
  const parts = [];
  const top = [9.5, 7.8, 11][variant];
  const trunk = new THREE.CylinderGeometry(0.035, 0.2, top, 7);
  trunk.translate(0, top / 2, 0);
  parts.push(colorize(trunk, '#58493a'));
  const pos = [], col = [];
  const greens = ['#263e32', '#304b3b', '#3d5845', '#253e35'];
  const c = new THREE.Color();
  const tri = (a, b, d, colour) => {
    pos.push(...a, ...b, ...d);
    c.set(colour).multiplyScalar(0.9 + rand() * 0.18);
    for (let i = 0; i < 3; i++) col.push(c.r, c.g, c.b);
  };
  const tiers = 15;
  for (let tier = 0; tier < tiers; tier++) {
    const f = tier / tiers;
    const y = 0.85 + f * (top - 0.9);
    const radius = (2.1 * (1 - f) ** 0.85 + 0.1) * (variant === 1 ? 1.05 : 1);
    const phase = tier * 2.399 + rand();
    for (let arm = 0; arm < 7; arm++) {
      const angle = phase + arm * Math.PI * 2 / 7;
      const dx = Math.cos(angle), dz = Math.sin(angle);
      const len = radius * (0.7 + rand() * 0.5);
      const point = (t, side = 0, lift = 0) => [
        dx * len * t - dz * side,
        y - Math.sin(t * Math.PI * 0.75) * len * 0.2 + t * t * len * 0.15 + lift,
        dz * len * t + dx * side,
      ];
      for (let k = 1; k <= 6; k++) {
        const t = k / 7;
        const width = len * (0.27 * (1 - t) + 0.055);
        for (const sign of [-1, 1]) {
          for (let leaf = 0; leaf < 3; leaf++) {
            const s = width * sign;
            const base = point(t - 0.15 + leaf * 0.04, s * 0.3, 0.01);
            const tip = point(t + 0.12 + rand() * 0.1, s * (0.9 + rand() * 0.4), -0.07 - leaf * 0.025);
            const edge = point(t - 0.08 + leaf * 0.04, s * 0.72, 0.035);
            tri(base, tip, edge, greens[(tier + arm + leaf) % greens.length]);
          }
        }
      }
      // Broken cushions of settled snow, following individual boughs rather than a cone.
      if (rand() > 0.2) {
        const snow = new THREE.SphereGeometry(1, 7, 4);
        const t = 0.35 + rand() * 0.3;
        const [x, sy, z] = point(t, 0, 0.085);
        snow.scale(len * (0.22 + rand() * 0.09), 0.08 + len * 0.05, len * 0.12);
        snow.rotateY(-angle);
        snow.translate(x, sy, z);
        parts.push(colorize(snow, '#eaf1f3'));
      }
    }
  }
  const needles = new THREE.BufferGeometry();
  needles.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  needles.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  needles.computeVertexNormals();
  parts.push(needles);
  return mergeGeometries(parts.map((g) => {
    const out = g.index ? g.toNonIndexed() : g;
    out.deleteAttribute('uv');
    return out;
  }));
}

function buildTrees(course, clip) {
  const group = new THREE.Group();
  const m = mat({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide }, clip);
  for (const v of [0, 1, 2]) {
    const list = course.trees.filter((t) => t.v === v);
    const im = new THREE.InstancedMesh(makeTreeGeometry(v), m, list.length);
    const o = new THREE.Object3D();
    const c = new THREE.Color();
    list.forEach((t, i) => {
      o.position.set(t.x, t.y, t.z);
      o.rotation.set(0, t.r, 0);
      o.scale.setScalar(t.s);
      o.updateMatrix();
      im.setMatrixAt(i, o.matrix);
      c.setScalar(0.92 + 0.12 * ((i * 0.618) % 1));
      im.setColorAt(i, c);
    });
    im.castShadow = true;
    im.receiveShadow = true;
    group.add(im);
  }
  return group;
}

function buildRocks(course, clip) {
  const group = new THREE.Group();
  const g = new THREE.IcosahedronGeometry(1, 2);
  jitter(g, 0.32, 5);
  g.scale(1.2, 0.7, 0.9);
  g.computeVertexNormals();
  const m = mat({ color: '#ffffff', roughness: 0.97, flatShading: true }, clip);
  applyRockDetail(m);
  const im = new THREE.InstancedMesh(g, m, course.rocks.length);
  const sourceGeometry = g.index ? g.toNonIndexed() : g;
  const source = sourceGeometry.attributes.position;
  const capPositions = [];
  for (let i = 0; i < source.count; i += 3) {
    const centerY = (source.getY(i) + source.getY(i + 1) + source.getY(i + 2)) / 3;
    if (centerY < 0.08) continue;
    for (let j = 0; j < 3; j++) {
      capPositions.push(source.getX(i + j) * 0.96, source.getY(i + j) + 0.06, source.getZ(i + j) * 0.96);
    }
  }
  const snowGeo = new THREE.BufferGeometry();
  snowGeo.setAttribute('position', new THREE.Float32BufferAttribute(capPositions, 3));
  if (sourceGeometry !== g) sourceGeometry.dispose();
  snowGeo.computeVertexNormals();
  const capMat = mat({ color: '#edf2f2', roughness: 0.9, flatShading: true }, clip);
  const caps = new THREE.InstancedMesh(snowGeo, capMat, course.rocks.length);
  const rockColors = ['#565b5a', '#706c63', '#857b6c', '#646b70'];
  const rockColor = new THREE.Color();
  const o = new THREE.Object3D();
  course.rocks.forEach((r, i) => {
    o.position.set(r.x, r.y, r.z);
    o.rotation.set(0, r.r, 0);
    o.scale.set(r.s * 1.2, r.s, r.s);
    o.updateMatrix();
    im.setMatrixAt(i, o.matrix);
    caps.setMatrixAt(i, o.matrix);
    im.setColorAt(i, rockColor.set(rockColors[i % rockColors.length]));
  });
  im.castShadow = true;
  im.receiveShadow = true;
  caps.castShadow = caps.receiveShadow = true;
  group.add(im, caps);
  return group;
}

function buildFlags(course, clip) {
  const group = new THREE.Group();
  const poleG = new THREE.CylinderGeometry(0.05, 0.05, 2.4, 5);
  poleG.translate(0, 1.2, 0);
  const pennG = new THREE.BufferGeometry();
  pennG.setAttribute('position', new THREE.Float32BufferAttribute([0, 2.35, 0, 0, 1.75, 0, 0.9, 2.08, 0], 3));
  pennG.computeVertexNormals();
  const poles = new THREE.InstancedMesh(poleG, mat({ color: '#f4f4f4', roughness: 0.5 }, clip), course.flags.length);
  const pen = new THREE.InstancedMesh(pennG, mat({ color: '#ffffff', roughness: 0.7, side: THREE.DoubleSide }, clip), course.flags.length);
  const cols = [new THREE.Color('#e2463b'), new THREE.Color('#f2a93b'), new THREE.Color('#ff5a1f')];
  const o = new THREE.Object3D();
  course.flags.forEach((f, i) => {
    o.position.set(f.x, f.y - 0.1, f.z);
    o.rotation.set(0, (f.z > 0 ? 1 : -1) * 0.4, 0);
    o.updateMatrix();
    poles.setMatrixAt(i, o.matrix);
    pen.setMatrixAt(i, o.matrix);
    pen.setColorAt(i, cols[f.c]);
  });
  poles.castShadow = pen.castShadow = true;
  group.add(poles, pen);
  group.userData.pennants = pen;
  return group;
}

function buildRails(course, clip) {
  const group = new THREE.Group();
  const barM = mat({ color: '#c9d2dc', metalness: 0.85, roughness: 0.28 }, clip);
  const postM = mat({ color: '#e2463b', roughness: 0.5 }, clip);
  for (const r of course.rails) {
    const dir = r.b.clone().sub(r.a);
    const len = dir.length();
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, len, 10), barM);
    bar.position.copy(r.a).addScaledVector(dir, 0.5);
    bar.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    bar.castShadow = true;
    group.add(bar);
    const nPosts = Math.max(2, Math.round(len / 4));
    for (let i = 0; i <= nPosts; i++) {
      const p = r.a.clone().addScaledVector(dir, i / nPosts);
      const ground = course.heightAt(p.x, p.z);
      const h = p.y - ground;
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, h, 0.14), postM);
      post.position.set(p.x, ground + h / 2 - 0.08, p.z);
      post.castShadow = true;
      group.add(post);
    }
  }
  return group;
}

// Timber scaffolding under drawn lines that stand clear of the snow (ramps)
function buildScaffold(course, clip) {
  const group = new THREE.Group();
  const prof = course.profile;
  if (!prof) return group;
  const { low, lowType } = prof;
  const posts = [], beams = [];
  const sampleLow = (x) => {
    const i = Math.round((x - course.X0) / course.res);
    return i >= 0 && i < low.length && Number.isFinite(low[i]) ? [low[i], lowType[i]] : null;
  };
  for (let x = course.startX + 1.5; x < course.finishX - 1; x += 2.6) {
    const hit = sampleLow(x);
    if (!hit) continue;
    const [y, type] = hit;
    const top = y - (type === 'static' ? 1.35 : 0.14);
    const ground = course.heightAt(x, 0) - 0.3;
    const h = top - ground;
    if (h < 0.6) continue;
    for (const z of [-LANE_HALF + 0.55, 0, LANE_HALF - 0.55]) posts.push([x, ground + h / 2, z, 0.22, h, 0.22]);
    beams.push([x, top - 0.12, 0, 0.26, 0.24, 2 * LANE_HALF - 0.6]);
    // cross ties every few metres of height
    for (let yy = top - 2.6; yy > ground + 0.8; yy -= 2.6) beams.push([x, yy, 0, 0.16, 0.16, 2 * LANE_HALF - 0.8]);
  }
  const box = new THREE.BoxGeometry(1, 1, 1);
  const wood = mat({ color: '#8a6a4c', roughness: 0.86 }, clip);
  const add = (list, m) => {
    if (!list.length) return;
    const im = new THREE.InstancedMesh(box, m, list.length);
    const o = new THREE.Object3D();
    list.forEach(([x, y, z, sx, sy, sz], i) => {
      o.position.set(x, y, z);
      o.scale.set(sx, sy, sz);
      o.updateMatrix();
      im.setMatrixAt(i, o.matrix);
    });
    im.castShadow = im.receiveShadow = true;
    group.add(im);
  };
  add(posts, wood);
  add(beams, wood);
  return group;
}

function bannerTexture(text, bg, fg) {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 160;
  const g = c.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, 1024, 160);
  g.fillStyle = 'rgba(255,255,255,0.18)';
  for (let i = 0; i < 1024; i += 64) g.fillRect(i, 0, 32, 10), g.fillRect(i + 32, 150, 32, 10);
  g.fillStyle = fg;
  g.font = '900 104px ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 512, 86);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function buildArch(course, x, text, bg, clip) {
  const g = new THREE.Group();
  const span = 12;
  const yL = course.heightAt(x, -span / 2), yR = course.heightAt(x, span / 2);
  const top = Math.max(yL, yR) + 4.6;
  const postM = mat({ color: '#3b2a20', roughness: 0.8 }, clip);
  for (const [z, yb] of [[-span / 2, yL], [span / 2, yR]]) {
    const h = top - yb + 0.3;
    const p = new THREE.Mesh(new THREE.BoxGeometry(0.35, h, 0.35), postM);
    p.position.set(x, yb + h / 2 - 0.3, z);
    p.castShadow = true;
    g.add(p);
  }
  const tex = bannerTexture(text, bg, '#ffffff');
  const face = mat({ map: tex, roughness: 0.6 }, null);
  const banner2 = new THREE.Mesh(new THREE.BoxGeometry(span + 0.4, 1.5, 0.15), [postM, postM, postM, postM, face, face]);
  banner2.rotation.y = Math.PI / 2;
  banner2.position.set(x, top - 0.4, 0);
  banner2.castShadow = true;
  g.add(banner2);
  const snowTop = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.22, span + 0.6), mat({ color: '#f6f9fc', roughness: 0.9 }, clip));
  snowTop.position.set(x, top + 0.42, 0);
  g.add(snowTop);
  return g;
}

function buildCabin(course, clip) {
  const g = new THREE.Group();
  const x = -28, z = -14;
  const y = course.heightAt(x, z);
  const red = mat({ color: '#b5352d', roughness: 0.75 }, clip);
  const white = mat({ color: '#f3f6f9', roughness: 0.85 }, clip);
  const trim = mat({ color: '#efe6d8', roughness: 0.7 }, clip);
  const win = mat({ color: '#ffd27a', emissive: '#ffb347', emissiveIntensity: 0.9 }, clip);
  const body = new THREE.Mesh(new THREE.BoxGeometry(8, 4.2, 6), red);
  body.position.set(0, 2.1, 0);
  g.add(body);
  for (const s of [-1, 1]) {
    const roof = new THREE.Mesh(new THREE.BoxGeometry(9.2, 0.5, 4.2), white);
    roof.position.set(0, 5.2, s * 1.75);
    roof.rotation.x = s * 0.62;
    g.add(roof);
  }
  const gable = new THREE.Shape();
  gable.moveTo(-3, 0); gable.lineTo(3, 0); gable.lineTo(0, 2.4); gable.closePath();
  for (const s of [-1, 1]) {
    const gm = new THREE.Mesh(new THREE.ShapeGeometry(gable), red);
    gm.position.set(s * 4.01, 4.2, 0);
    gm.rotation.y = s * Math.PI / 2;
    g.add(gm);
  }
  const chim = new THREE.Mesh(new THREE.BoxGeometry(0.8, 2, 0.8), mat({ color: '#6f5a4b' }, clip));
  chim.position.set(2.2, 6.2, -1.2);
  g.add(chim);
  for (const wx of [-2.3, 2.3]) {
    const w = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.1, 0.1), win);
    w.position.set(wx, 2.4, 3.02);
    g.add(w);
    const fr = new THREE.Mesh(new THREE.BoxGeometry(1.45, 1.35, 0.06), trim);
    fr.position.set(wx, 2.4, 3.0);
    g.add(fr);
  }
  const door = new THREE.Mesh(new THREE.BoxGeometry(1.3, 2.4, 0.1), mat({ color: '#5a3a2a' }, clip));
  door.position.set(0, 1.2, 3.03);
  g.add(door);
  const deck = new THREE.Mesh(new THREE.BoxGeometry(9, 0.3, 2.4), mat({ color: '#8b6a4c' }, clip));
  deck.position.set(0, 0.15, 4.1);
  g.add(deck);
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  g.position.set(x, y - 0.1, z);
  g.rotation.y = Math.PI * 0.08;
  return g;
}

function buildFence(course, clip) {
  const parts = [];
  const add = (x, z, horizontal) => {
    const y = course.heightAt(x, z);
    const post = new THREE.BoxGeometry(0.18, 1.4, 0.18);
    post.translate(x, y + 0.6, z);
    parts.push(post);
    for (const hy of [0.55, 1.05]) {
      const rail = horizontal ? new THREE.BoxGeometry(0.08, 0.14, 2.2) : new THREE.BoxGeometry(2.2, 0.14, 0.08);
      rail.translate(horizontal ? x : x + 1.1, y + hy, horizontal ? z + 1.1 : z);
      parts.push(rail);
    }
  };
  const xe = course.L + 30;
  for (let z = -18; z < 18; z += 2) add(xe, z, true);
  for (const s of [-1, 1]) for (let x = course.finishX - 8; x < xe; x += 2) add(x, s * 15, false);
  for (let z = -16; z < 16; z += 2) add(-38, z, true);
  const g = mergeGeometries(parts);
  const mesh = new THREE.Mesh(g, mat({ color: '#7b5537', roughness: 0.85 }, clip));
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

export class Crowd {
  constructor(course, clip) {
    const r = mulberry32(course.seed + 4242);
    this.people = [];
    const spots = [
      { x0: -36, x1: -14, z0: 4, z1: 17, n: 70 },
      { x0: course.finishX + 3, x1: course.finishX + 20, z0: 15.8, z1: 20, n: 45 },
      { x0: course.finishX + 3, x1: course.finishX + 20, z0: -20, z1: -15.8, n: 45 },
    ];
    for (const s of spots) {
      for (let i = 0; i < s.n; i++) {
        const x = lerp(s.x0, s.x1, r()), z = lerp(s.z0, s.z1, r());
        this.people.push({ x, z, y: course.heightAt(x, z), ph: r() * 6.28, hop: 0, s: 0.85 + r() * 0.3 });
      }
    }
    const jackets = ['#e2463b', '#2f6fd6', '#f2a93b', '#1f9d74', '#8b5cf6', '#f45d9a', '#1d2b44', '#ffd23f', '#ff7a1a'];
    const bodyG = new THREE.CapsuleGeometry(0.28, 0.6, 3, 8);
    bodyG.translate(0, 0.62, 0);
    const headG = new THREE.SphereGeometry(0.2, 10, 8);
    headG.translate(0, 1.3, 0);
    const hatG = new THREE.SphereGeometry(0.21, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2);
    hatG.translate(0, 1.35, 0);
    const n = this.people.length;
    this.body = new THREE.InstancedMesh(bodyG, mat({ roughness: 0.8 }, clip), n);
    this.head = new THREE.InstancedMesh(headG, mat({ color: '#f1c7a5', roughness: 0.7 }, clip), n);
    this.hat = new THREE.InstancedMesh(hatG, mat({ roughness: 0.8 }, clip), n);
    const c = new THREE.Color();
    this.people.forEach((p, i) => {
      this.body.setColorAt(i, c.set(jackets[Math.floor(r() * jackets.length)]));
      this.hat.setColorAt(i, c.set(jackets[Math.floor(r() * jackets.length)]));
    });
    for (const m of [this.body, this.head, this.hat]) m.castShadow = true;
    this.group = new THREE.Group();
    this.group.add(this.body, this.head, this.hat);
    this.o = new THREE.Object3D();
    this.cheer = 0;
    this.update(0, 0);
  }
  update(t, dt) {
    this.cheer = Math.max(0, this.cheer - dt * 0.4);
    const o = this.o;
    this.people.forEach((p, i) => {
      const hop = Math.max(0, Math.sin(t * (6 + (i % 5)) + p.ph)) * (0.06 + this.cheer * 0.45);
      o.position.set(p.x, p.y + hop, p.z);
      o.rotation.set(0, p.ph, Math.sin(t * 1.3 + p.ph) * 0.06);
      o.scale.setScalar(p.s);
      o.updateMatrix();
      this.body.setMatrixAt(i, o.matrix);
      this.head.setMatrixAt(i, o.matrix);
      this.hat.setMatrixAt(i, o.matrix);
    });
    this.body.instanceMatrix.needsUpdate = this.head.instanceMatrix.needsUpdate = this.hat.instanceMatrix.needsUpdate = true;
  }
}

export function buildCourseScene(course, clip, trackTex, { cap: withCap = true } = {}) {
  const group = new THREE.Group();
  const terrain = buildTerrain(course, clip, trackTex);
  group.add(terrain);
  group.add(buildCliffs(course, clip));
  group.add(buildTrees(course, clip));
  group.add(buildRocks(course, clip));
  const flags = buildFlags(course, clip);
  group.add(flags);
  group.add(buildRails(course, clip));
  group.add(buildScaffold(course, clip));
  group.add(buildArch(course, -3, 'START', '#1f6fd6', clip));
  group.add(buildArch(course, course.finishX, 'FINISH', '#e2463b', clip));
  group.add(buildCabin(course, clip));
  group.add(buildFence(course, clip));
  const crowd = new Crowd(course, clip);
  group.add(crowd.group);
  const cap = withCap ? buildCap(course) : null;
  return { group, terrain, cap, crowd, flags };
}
