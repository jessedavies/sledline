import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LANE_HALF, snowNormalTexture } from './course.js';

export const LINE_TYPES = {
  static: { label: 'Track', hint: 'Packed-snow run. Solid & dependable.', color: '#dfeaf4', key: '1' },
  boost: { label: 'Boost', hint: 'Rocket strip. Accelerates riders.', color: '#ff6a2b', key: '2' },
  antigrav: { label: 'Anti-grav', hint: 'Riders stick to it — loops & ceilings!', color: '#9b6bff', key: '3' },
  bounce: { label: 'Bounce', hint: 'Trampoline rubber. Springs riders up.', color: '#2fd27a', key: '4' },
};

const T = 0.13; // half thickness of a ribbon

function stripeTexture(type) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 256;
  const g = c.getContext('2d');
  if (type === 'static') {
    g.fillStyle = '#eef4fa'; g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 900; i++) {
      g.fillStyle = `rgba(160,185,210,${Math.random() * 0.12})`;
      g.fillRect(Math.random() * 256, Math.random() * 256, 30 + Math.random() * 60, 1.5);
    }
    g.fillStyle = 'rgba(120,150,185,0.18)';
    for (const v of [70, 186]) g.fillRect(0, v, 256, 10);
  } else if (type === 'boost') {
    g.fillStyle = '#ff5a1f'; g.fillRect(0, 0, 256, 256);
    g.fillStyle = '#ffb02e';
    g.beginPath();
    for (const o of [0, 128]) {
      g.moveTo(o + 20, 30); g.lineTo(o + 70, 30); g.lineTo(o + 118, 128); g.lineTo(o + 70, 226); g.lineTo(o + 20, 226); g.lineTo(o + 68, 128); g.closePath();
    }
    g.fill();
    g.fillStyle = 'rgba(255,255,255,0.55)';
    g.fillRect(0, 0, 256, 6); g.fillRect(0, 250, 256, 6);
  } else if (type === 'antigrav') {
    const gr = g.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, '#5b2bd6'); gr.addColorStop(0.5, '#9d6bff'); gr.addColorStop(1, '#5b2bd6');
    g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 4; i++) {
      g.fillStyle = 'rgba(160,250,255,0.85)';
      g.beginPath(); g.arc(32 + i * 64, 128, 9, 0, Math.PI * 2); g.fill();
      g.fillStyle = 'rgba(160,250,255,0.25)';
      g.fillRect(i * 64, 60, 6, 136);
    }
  } else {
    g.fillStyle = '#21c76f'; g.fillRect(0, 0, 256, 256);
    g.fillStyle = '#15a058';
    for (let i = 0; i < 256; i += 64) g.fillRect(i, 0, 28, 256);
    g.fillStyle = 'rgba(255,255,255,0.3)';
    for (let i = 0; i < 256; i += 64) { g.beginPath(); g.arc(i + 46, 128, 7, 0, Math.PI * 2); g.fill(); }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

function makeMaterials() {
  const tex = {};
  for (const k of Object.keys(LINE_TYPES)) tex[k] = stripeTexture(k);
  const m = {
    static: {
      top: new THREE.MeshStandardMaterial({ map: tex.static, roughness: 0.88, side: THREE.DoubleSide }),
      lip: new THREE.MeshStandardMaterial({ color: '#e5edf0', roughness: 0.94 }),
    },
    boost: {
      top: new THREE.MeshStandardMaterial({ map: tex.boost, emissive: '#ff4a10', emissiveMap: tex.boost, emissiveIntensity: 0.55, roughness: 0.5, side: THREE.DoubleSide }),
      lip: new THREE.MeshStandardMaterial({ color: '#2b2b33', roughness: 0.6, metalness: 0.3 }),
    },
    antigrav: {
      top: new THREE.MeshStandardMaterial({ map: tex.antigrav, emissive: '#7c4dff', emissiveMap: tex.antigrav, emissiveIntensity: 0.9, roughness: 0.25, metalness: 0.1, transparent: true, opacity: 0.88, side: THREE.DoubleSide }),
      lip: new THREE.MeshStandardMaterial({ color: '#8ff7ff', emissive: '#5ff0ff', emissiveIntensity: 1.6, roughness: 0.3 }),
    },
    bounce: {
      top: new THREE.MeshStandardMaterial({ map: tex.bounce, roughness: 0.55, side: THREE.DoubleSide }),
      lip: new THREE.MeshStandardMaterial({ color: '#f4f7f2', roughness: 0.6 }),
    },
  };
  const normal = snowNormalTexture().clone();
  normal.repeat.set(0.65, 2);
  m.static.top.normalMap = normal;
  m.static.top.normalScale = new THREE.Vector2(0.24, 0.24);
  m.tex = tex;
  return m;
}

function pathNormals(pts) {
  const n = pts.length;
  const out = [];
  for (let i = 0; i < n; i++) {
    let nx = 0, ny = 0;
    for (const [a, b] of [[i - 1, i], [i, i + 1]]) {
      if (a < 0 || b >= n) continue;
      const dx = pts[b][0] - pts[a][0], dy = pts[b][1] - pts[a][1];
      const l = Math.hypot(dx, dy) || 1;
      nx += -dy / l; ny += dx / l;
    }
    const l = Math.hypot(nx, ny) || 1;
    out.push([nx / l, ny / l]);
  }
  return out;
}

// Extrude a closed 2D profile ([normalOffset, z]) along a polyline in the xy plane
function extrude(pts, nrm, dist, profile, uScale, closed = true) {
  const pos = [], uv = [], idx = [];
  const P = profile.length;
  const edges = closed ? P : P - 1;
  for (let e = 0; e < edges; e++) {
    const p0 = profile[e], p1 = profile[(e + 1) % P];
    const base = pos.length / 3;
    for (let i = 0; i < pts.length; i++) {
      for (const [k, p] of [[0, p0], [1, p1]]) {
        pos.push(pts[i][0] + nrm[i][0] * p[0], pts[i][1] + nrm[i][1] * p[0], p[1]);
        uv.push(dist[i] / uScale, k);
      }
    }
    for (let i = 0; i < pts.length - 1; i++) {
      const a = base + i * 2, b = a + 1, c = a + 2, d = a + 3;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// Riders roll off the start deck at 7–8 m/s, so a line that begins even 15 cm above the
// deck is a lip the whole pack hits head-on. A stroke that starts at the start pin gets a
// short run-in under the deck edge, and its first few metres ease from deck height into
// the drawn slope without ever climbing above the deck. Strokes already eased start
// behind the pin, so running this again leaves them alone.
export const START_EASE = 4; // metres of drawn line blended into the run-in
const START_RUNIN = 2; // metres of line laid back along the deck
export function easeStart(pts, course) {
  if (!course || pts.length < 2) return pts;
  const S = course.start;
  if (Math.hypot(pts[0][0] - S.x, pts[0][1] - S.y) > 1.5) return pts;
  // the line's top surface (points + half thickness) sits flush with the deck
  const top = course.heightAt(S.x - 0.3, 0) - T;
  // height of the drawn line at x, walking its first segments
  const yAt = (x) => {
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
      if (bx >= x && bx > ax) return ay + (by - ay) * Math.max(0, (x - ax) / (bx - ax));
    }
    return null;
  };
  const out = [[S.x - START_RUNIN, top], [S.x, top]];
  for (let d = 0.5; d < START_EASE; d += 0.5) {
    const y = yAt(S.x + d);
    if (y === null) break;
    const k = d / START_EASE, w = k * k * (3 - 2 * k);
    out.push([S.x + d, top + (Math.min(y, top) - top) * w]);
  }
  const i0 = pts.findIndex(([x]) => x >= S.x + START_EASE);
  if (i0 >= 0) out.push(...pts.slice(i0));
  return out.length > 2 ? out : pts;
}

export function simplify(pts, eps) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    let best = -1, bd = eps;
    for (let i = a + 1; i < b; i++) {
      const t = l2 ? Math.max(0, Math.min(1, ((pts[i][0] - ax) * dx + (pts[i][1] - ay) * dy) / l2)) : 0;
      const d = Math.hypot(pts[i][0] - ax - dx * t, pts[i][1] - ay - dy * t);
      if (d > bd) { bd = d; best = i; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// Resample to even spacing + light Chaikin smoothing for silky curves
export function smoothPath(pts) {
  if (pts.length < 3) return pts;
  let p = pts;
  for (let it = 0; it < 2; it++) {
    const q = [p[0]];
    for (let i = 0; i < p.length - 1; i++) {
      const [ax, ay] = p[i], [bx, by] = p[i + 1];
      q.push([ax * 0.75 + bx * 0.25, ay * 0.75 + by * 0.25], [ax * 0.25 + bx * 0.75, ay * 0.25 + by * 0.75]);
    }
    q.push(p[p.length - 1]);
    p = q;
  }
  // even resample at ~0.6 m
  const out = [p[0]];
  let acc = 0;
  for (let i = 1; i < p.length; i++) {
    const d = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    acc += d;
    if (acc >= 0.6 || i === p.length - 1) { out.push(p[i]); acc = 0; }
  }
  return out;
}

const CELL = 4;

// Subtract a swept circular eraser from a polyline, preserving exact cut points.
export function erasePath(pts, from, to, radius) {
  const vx = to[0] - from[0], vy = to[1] - from[1];
  const length = Math.hypot(vx, vy);
  const ux = length ? vx / length : 1, uy = length ? vy / length : 0;
  const fragments = [];
  let current = null, changed = false;
  const add = (p) => {
    if (!current) current = [p];
    else if (Math.hypot(p[0] - current.at(-1)[0], p[1] - current.at(-1)[1]) > 1e-7) current.push(p);
  };
  const finish = () => {
    if (current && current.length > 1) fragments.push(current);
    current = null;
  };
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], dx = b[0] - a[0], dy = b[1] - a[1];
    const intervals = [];
    const circle = (center) => {
      const ox = a[0] - center[0], oy = a[1] - center[1];
      const A = dx * dx + dy * dy, B = 2 * (ox * dx + oy * dy);
      const C = ox * ox + oy * oy - radius * radius;
      if (A < 1e-14) { if (C < 0) intervals.push([0, 1]); return; }
      const disc = B * B - 4 * A * C;
      if (disc <= 0) return;
      const root = Math.sqrt(disc);
      intervals.push([(-B - root) / (2 * A), (-B + root) / (2 * A)]);
    };
    circle(from);
    if (length) {
      circle(to);
      let lo = 0, hi = 1;
      const clip = (value, delta, min, max) => {
        if (Math.abs(delta) < 1e-14) {
          if (value < min || value > max) { lo = 1; hi = 0; }
        } else {
          const t1 = (min - value) / delta, t2 = (max - value) / delta;
          lo = Math.max(lo, Math.min(t1, t2));
          hi = Math.min(hi, Math.max(t1, t2));
        }
      };
      const ox = a[0] - from[0], oy = a[1] - from[1];
      clip(ox * ux + oy * uy, dx * ux + dy * uy, 0, length);
      clip(-ox * uy + oy * ux, -dx * uy + dy * ux, -radius, radius);
      if (hi > lo) intervals.push([lo, hi]);
    }
    const cuts = intervals.map(([lo, hi]) => [Math.max(0, lo), Math.min(1, hi)])
      .filter(([lo, hi]) => hi - lo > 1e-8).sort((a, b) => a[0] - b[0]);
    const point = (t) => [a[0] + dx * t, a[1] + dy * t];
    let cursor = 0;
    for (const [lo, hi] of cuts) {
      if (hi <= cursor) continue;
      changed = true;
      if (lo > cursor + 1e-8) { add(point(cursor)); add(point(lo)); }
      finish();
      cursor = Math.max(cursor, hi);
    }
    if (cursor < 1 - 1e-8) { add(point(cursor)); add(b); }
  }
  finish();
  return changed ? fragments : null;
}

export class LineSystem {
  constructor(scene, course) {
    this.scene = scene;
    this.course = course;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.mats = makeMaterials();
    this.strokes = [];
    this.grid = new Map();
    this.nextId = 1;
    this.preview = null;
  }

  setCourse(course) {
    this.course = course;
    this.clear();
  }

  setTrackTexture(texture) {
    const material = this.mats.static.top;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.trackMap = { value: texture };
      shader.uniforms.trackBounds = { value: new THREE.Vector3(this.course.X0, this.course.X1 - this.course.X0, this.course.W) };
      shader.vertexShader = 'varying vec3 vTrackWorld;\n' + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvTrackWorld=(modelMatrix*vec4(position,1.0)).xyz;');
      shader.fragmentShader = 'uniform sampler2D trackMap;\nuniform vec3 trackBounds;\nvarying vec3 vTrackWorld;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
        vec2 snowUV=vec2((vTrackWorld.x-trackBounds.x)/trackBounds.y,(vTrackWorld.z+trackBounds.z)/(2.0*trackBounds.z));
        diffuseColor.rgb *= texture2D(trackMap,snowUV).rgb;
      `);
    };
    material.needsUpdate = true;
  }

  buildMesh(type, pts) {
    const g = new THREE.Group();
    if (pts.length < 2) return g;
    const nrm = pathNormals(pts);
    const dist = [0];
    for (let i = 1; i < pts.length; i++) dist.push(dist[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const L = LANE_HALF;
    const mats = this.mats[type];
    const topRect = [[T, -L], [T, L], [-T, L], [-T, -L]];
    const ribbon = new THREE.Mesh(extrude(pts, nrm, dist, topRect, 2.2), mats.top);
    ribbon.castShadow = true;
    ribbon.receiveShadow = true;
    g.add(ribbon);
    const lipGeoms = [];
    for (const s of [-1, 1]) {
      const zc = s * (L + 0.12);
      const prof = [];
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        prof.push([Math.cos(a) * (type === 'static' ? 0.32 : 0.16), zc + Math.sin(a) * (type === 'static' ? 0.4 : 0.14)]);
      }
      lipGeoms.push(extrude(pts, nrm, dist, prof, 2.2));
    }
    const lips = new THREE.Mesh(mergeGeometries(lipGeoms), mats.lip);
    lips.castShadow = true;
    g.add(lips);

    if (type === 'static') {
      const bank = new THREE.Mesh(extrude(pts, nrm, dist, [
        [-T, -L], [-0.5, -L - 0.45], [-1.25, -L - 0.1],
        [-1.7, -L + 0.8], [-1.8, L - 0.8], [-1.25, L + 0.1],
        [-0.5, L + 0.45], [-T, L],
      ], 3), mats.lip);
      bank.castShadow = bank.receiveShadow = true;
      g.add(bank);
    }
    return g;
  }

  addStroke(type, rawPts, opts = {}) {
    let pts = rawPts;
    if (!opts.raw) pts = smoothPath(simplify(rawPts, 0.06));
    if (pts.length < 2) return null;
    if (!opts.preserveDirection && pts[pts.length - 1][0] < pts[0][0]) pts = pts.slice().reverse();
    if (type !== 'antigrav') pts = easeStart(pts, this.course);
    const stroke = { id: this.nextId++, type, pts, segs: [] };
    stroke.mesh = this.buildMesh(type, pts);
    this.group.add(stroke.mesh);
    let s0 = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
      const dx = bx - ax, dy = by - ay;
      const len = Math.hypot(dx, dy);
      if (len < 1e-4) continue;
      const seg = { ax, ay, bx, by, tx: dx / len, ty: dy / len, len, s0, type, stroke };
      s0 += len;
      stroke.segs.push(seg);
      const c0 = Math.floor((Math.min(ax, bx) - 1) / CELL), c1 = Math.floor((Math.max(ax, bx) + 1) / CELL);
      for (let c = c0; c <= c1; c++) {
        if (!this.grid.has(c)) this.grid.set(c, []);
        this.grid.get(c).push(seg);
      }
    }
    this.strokes.push(stroke);
    return stroke;
  }

  removeStroke(stroke) {
    const i = this.strokes.indexOf(stroke);
    if (i < 0) return;
    this.strokes.splice(i, 1);
    this.group.remove(stroke.mesh);
    stroke.mesh.traverse((o) => o.geometry && o.geometry.dispose());
    for (const [c, list] of this.grid) {
      const f = list.filter((s) => s.stroke !== stroke);
      if (f.length) this.grid.set(c, f); else this.grid.delete(c);
    }
  }

  clear() {
    for (const s of this.strokes.slice()) this.removeStroke(s);
    this.grid.clear();
  }

  // Iterate segments near x
  near(x, r, fn) {
    const c0 = Math.floor((x - r) / CELL), c1 = Math.floor((x + r) / CELL);
    const seen = new Set();
    for (let c = c0; c <= c1; c++) {
      const list = this.grid.get(c);
      if (!list) continue;
      for (const s of list) {
        if (seen.has(s)) continue;
        seen.add(s);
        fn(s);
      }
    }
  }

  strokeNear(x, y, r) {
    let best = null, bd = r;
    for (const st of this.strokes) {
      for (const s of st.segs) {
        const d = segDist(x, y, s);
        if (d < bd) { bd = d; best = st; }
      }
    }
    return best;
  }

  setPreview(type, pts) {
    if (this.preview) {
      this.group.remove(this.preview);
      this.preview.traverse((o) => o.geometry && o.geometry.dispose());
      this.preview = null;
    }
    if (!type || pts.length < 2) return;
    let p = pts;
    if (p.length > 3) p = smoothPath(simplify(pts, 0.06));
    this.preview = this.buildMesh(type, p);
    this.group.add(this.preview);
  }

  update(t) {
    this.mats.tex.boost.offset.x = -t * 1.6;
    this.mats.tex.antigrav.offset.x = -t * 0.5;
    this.mats.antigrav.lip.emissiveIntensity = 1.3 + 0.5 * Math.sin(t * 4);
  }

  serialize() {
    return this.strokes.map((s) => ({ type: s.type, pts: s.pts.map(([x, y]) => [+x.toFixed(2), +y.toFixed(2)]) }));
  }
  load(data) {
    this.clear();
    for (const s of data || []) if (LINE_TYPES[s.type]) this.addStroke(s.type, s.pts, { raw: true, preserveDirection: true });
  }
}

export function segDist(x, y, s) {
  let t = (x - s.ax) * s.tx + (y - s.ay) * s.ty;
  t = t < 0 ? 0 : t > s.len ? s.len : t;
  const cx = s.ax + s.tx * t, cy = s.ay + s.ty * t;
  return Math.hypot(x - cx, y - cy);
}
