import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import * as THREE from 'three';

export const JACKETS = ['#c8382f', '#2a5fb8', '#e0952e', '#1d8565', '#6c4bc4', '#d6477f', '#e8661a', '#178f9b', '#e8c232', '#2e3a57', '#efefef', '#3b3b40'];
const PANTS = ['#1d2b44', '#2b2b33', '#3d4a6b', '#4a3b5c', '#1f4a44'];
const SKIN = ['#f3c9a8', '#e0a77f', '#c98b62', '#8d5a3b', '#f6d5bd'];
const PANELS = ['#e8ddd0', '#b9c9c6', '#55433b', '#cdd5c4', '#d9c9c7', '#403941', '#e9d5b9', '#d7e0d8', '#3b4651', '#9caca8', '#3e5863', '#b8c5bd'];
const HEADGEAR = ['helmet', 'beanie', 'hair'];
const HAIR = ['#29211e', '#503a2e', '#7b5736', '#bd9861', '#40302b'];
const LENSES = ['#557985', '#766878', '#759394', '#867958', '#506a7b'];
const TUBES = ['#ff4d6d', '#ffb703', '#2ec4b6', '#3a86ff', '#8338ec', '#fb5607'];

const matCache = new Map();
function M(color, extra = {}) {
  const key = color + JSON.stringify(extra);
  if (!matCache.has(key)) matCache.set(key, new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...extra }));
  return matCache.get(key);
}

function capsule(r, len, color) {
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 4, 10), M(color));
  m.castShadow = true;
  return m;
}

function ellipsoid(parent, x, y, z, sx, sy, sz, color, extra = {}) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), M(color, extra));
  mesh.position.set(x, y, z);
  mesh.scale.set(sx, sy, sz);
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

function bone(parent, a, b, radius, color) {
  const from = new THREE.Vector3(...a), to = new THREE.Vector3(...b);
  const axis = to.clone().sub(from);
  const mesh = capsule(radius, Math.max(0.001, axis.length() - radius * 2), color);
  mesh.position.copy(from).add(to).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.normalize());
  parent.add(mesh);
  return mesh;
}

function roundedBox(parent, pos, size, radius, color, extra = {}) {
  const mesh = new THREE.Mesh(new RoundedBoxGeometry(...size, 1, radius), M(color, extra));
  mesh.position.set(...pos);
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

function jacketMesh(color, panel, style) {
  const rings = [
    [0.09, 0.155, 0.193], [0.12, 0.178, 0.212], [0.18, 0.19, 0.224],
    [0.215, 0.192, 0.226], [0.22, 0.192, 0.226, 0.79], [0.225, 0.193, 0.226],
    [0.25, 0.195, 0.228], [0.32, 0.193, 0.232],
    [0.35, 0.191, 0.234], [0.355, 0.191, 0.234, 0.79], [0.36, 0.19, 0.234],
    [0.39, 0.188, 0.236], [0.46, 0.182, 0.24],
    [0.485, 0.179, 0.239], [0.49, 0.178, 0.239, 0.79], [0.495, 0.177, 0.239],
    [0.53, 0.172, 0.237], [0.59, 0.15, 0.214],
    [0.64, 0.124, 0.16], [0.66, 0.105, 0.125],
  ];
  const n = 28, pos = [], colors = [], indices = [];
  const base = new THREE.Color(color), contrast = new THREE.Color(panel);
  for (let j = 0; j < rings.length; j++) {
    const [y, rx, rz, seam] = rings[j];
    for (let i = 0; i <= n; i++) {
      const a = i / n * Math.PI * 2;
      const wrinkle = 1 + 0.014 * Math.sin(a * 5 + j * 1.6);
      pos.push(Math.cos(a) * rx * wrinkle, y, Math.sin(a) * rz * wrinkle);
      const shade = (style === 'quilted' ? seam : undefined) ?? (y <= 0.12 ? 0.76 : y >= 0.59 ? 0.87 : 1);
      const fabric = (style === 'yoke' && y >= 0.39) || (style === 'band' && y >= 0.32 && y <= 0.46) ? contrast : base;
      colors.push(fabric.r * shade, fabric.g * shade, fabric.b * shade);
      if (j && i) {
        const k = j * (n + 1) + i;
        indices.push(k - n - 2, k - 1, k - n - 1, k - n - 1, k - 1, k);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, M('#ffffff', { vertexColors: true }));
  mesh.castShadow = true;
  return mesh;
}

// Seated person, origin at hips, facing +x
export function buildPerson(rand) {
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const jacket = pick(JACKETS);
  const accent = pick(JACKETS);
  const pants = pick(PANTS);
  const skin = pick(SKIN);
  const jacketIndex = JACKETS.indexOf(jacket);
  const accentIndex = JACKETS.indexOf(accent);
  const pantsIndex = PANTS.indexOf(pants);
  const panel = PANELS[jacketIndex];
  const style = ['quilted', 'yoke', 'band'][pantsIndex % 3];
  const headgear = HEADGEAR[accentIndex % HEADGEAR.length];
  const hair = HAIR[SKIN.indexOf(skin)];
  const lens = LENSES[pantsIndex];
  const p = new THREE.Group();

  const torso = new THREE.Group();
  torso.add(jacketMesh(jacket, panel, style));
  ellipsoid(torso, -0.07, 0.63, 0, 0.115, 0.14, 0.172, style === 'yoke' ? panel : jacket);
  bone(torso, [0.181, 0.15, 0], [0.162, 0.58, 0], 0.007, '#323c42');
  roundedBox(torso, [0.182, 0.49, 0], [0.014, 0.035, 0.012], 0.004, '#c2c8c7');
  for (const s of [-1, 1]) {
    bone(torso, [0.171, 0.22, s * 0.085], [0.146, 0.29, s * 0.17], 0.006, '#414a4b');
    roundedBox(torso, [0.12, 0.46, s * 0.185], [0.085, 0.065, 0.012], 0.006, '#c9cfcb');
  }
  ellipsoid(torso, -0.012, 0.675, 0, 0.13, 0.095, 0.158, style === 'yoke' ? panel : jacket);
  ellipsoid(torso, 0.015, 0.805, 0, 0.115, 0.143, 0.122, skin);
  ellipsoid(torso, 0.128, 0.795, 0, 0.018, 0.025, 0.022, skin);
  const capColor = headgear === 'hair' ? hair : headgear === 'beanie' ? panel : accent;
  const cap = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10, 0, Math.PI * 2, 0, Math.PI * (headgear === 'hair' ? 0.48 : 0.59)), M(capColor));
  cap.position.set(-0.006, headgear === 'beanie' ? 0.885 : 0.86, 0);
  cap.scale.set(0.142, headgear === 'beanie' ? 0.155 : 0.15, 0.14);
  torso.add(cap);
  if (headgear === 'beanie') {
    const brim = new THREE.Mesh(new THREE.TorusGeometry(1, 0.08, 6, 20), M(capColor));
    brim.rotation.x = Math.PI / 2;
    brim.position.set(-0.006, 0.87, 0);
    brim.scale.set(0.137, 0.137, 0.12);
    torso.add(brim);
  }
  for (const s of [-1, 1]) {
    ellipsoid(torso, -0.015, 0.81, s * 0.117, 0.025, 0.038, 0.012, skin);
    if (headgear === 'helmet') {
      ellipsoid(torso, -0.035, 0.805, s * 0.127, 0.054, 0.065, 0.016, '#28343a');
      bone(torso, [-0.048, 0.992, s * 0.045], [0.025, 0.998, s * 0.045], 0.006, '#394449');
    } else if (headgear === 'hair') {
      ellipsoid(torso, -0.07, 0.82, s * 0.11, 0.055, 0.075, 0.028, hair);
    }
    bone(torso, [-0.12, 0.855, s * 0.07], [0.095, 0.855, s * 0.105], 0.012, '#303c43');
  }
  roundedBox(torso, [0.115, 0.855, 0], [0.055, 0.105, 0.25], 0.035, '#202d33');
  roundedBox(torso, [0.146, 0.858, 0], [0.022, 0.075, 0.218], 0.025, lens, { metalness: 0.55, roughness: 0.23 });
  ellipsoid(torso, 0.159, 0.873, -0.04, 0.003, 0.006, 0.035, '#d6e5e5');
  const neck = new THREE.Mesh(new THREE.TorusGeometry(0.112, 0.035, 6, 14), M('#323c42'));
  neck.rotation.x = Math.PI / 2;
  neck.position.y = 0.705;
  torso.add(neck);
  const scarf = new THREE.Group();
  scarf.position.set(-0.12, 0.685, 0.06);
  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.018, 0.045), M('#424d50'));
  tail.position.set(-0.045, -0.015, 0);
  tail.rotation.z = 0.25;
  tail.castShadow = true;
  scarf.add(tail);
  torso.add(scarf);
  torso.rotation.z = -0.08;
  p.add(torso);

  const arms = [];
  for (const s of [-1, 1]) {
    const sh = new THREE.Group();
    sh.position.set(0.015, 0.56, s * 0.225);
    bone(sh, [0, -0.02, 0], [0, -0.27, 0], 0.087, style === 'yoke' ? panel : jacket);
    ellipsoid(sh, 0, -0.27, 0, 0.088, 0.075, 0.081, jacket);
    bone(sh, [0, -0.27, 0], [0.1, -0.46, 0], 0.072, jacket);
    bone(sh, [0.082, -0.43, 0], [0.107, -0.48, 0], 0.073, '#424b4d');
    roundedBox(sh, [0.125, -0.515, 0], [0.12, 0.115, 0.12], 0.035, '#263238');
    ellipsoid(sh, 0.17, -0.49, -s * 0.05, 0.035, 0.045, 0.025, '#263238');
    roundedBox(sh, [0.002, -0.15, s * 0.083], [0.06, 0.065, 0.01], 0.004, '#d5d9d4');
    bone(sh, [-0.018, -0.15, s * 0.09], [0, -0.132, s * 0.09], 0.004, '#45565c');
    bone(sh, [0, -0.132, s * 0.09], [0.018, -0.15, s * 0.09], 0.004, '#45565c');
    bone(sh, [-0.025, -0.205, s * 0.087], [0.03, -0.205, s * 0.087], 0.004, '#566165');
    sh.rotation.z = 1.25; // reaching forward
    sh.rotation.x = s * -0.15;
    torso.add(sh);
    arms.push(sh);
  }
  const legs = [];
  for (const s of [-1, 1]) {
    const hip = new THREE.Group();
    hip.position.set(0, 0.07, s * 0.13);
    bone(hip, [0.02, 0, 0], [0.31, 0.04, 0], 0.107, pants);
    ellipsoid(hip, 0.31, 0.04, 0, 0.11, 0.103, 0.098, pants);
    bone(hip, [0.32, 0.02, 0], [0.5, -0.16, 0], 0.082, pants);
    ellipsoid(hip, 0.31, 0.11, 0, 0.093, 0.035, 0.083, '#46515b');
    bone(hip, [0.41, -0.05, s * 0.075], [0.47, -0.11, s * 0.075], 0.005, '#798184');
    roundedBox(hip, [0.53, -0.14, 0], [0.16, 0.23, 0.17], 0.045, '#303d42');
    roundedBox(hip, [0.61, -0.215, 0], [0.29, 0.13, 0.18], 0.04, '#36444a');
    roundedBox(hip, [0.61, -0.278, 0], [0.3, 0.028, 0.185], 0.01, '#1d292e');
    for (const x of [0.56, 0.61, 0.66]) bone(hip, [x, -0.145, -0.062], [x, -0.145, 0.062], 0.006, '#a0aaa8');
    hip.rotation.z = 0.06;
    p.add(hip);
    legs.push(hip);
  }
  bakeInto(torso, torso.children.filter((m) => m.isMesh && m.material.metalness < 0.5));
  for (const sh of arms) bakeInto(sh, sh.children.slice());
  for (const hip of legs) bakeInto(hip, hip.children.slice());
  p.userData = { torso, arms, legs, scarf, jacket, headgear, style, skin, stature: 0.94 + rand() * 0.12, phase: rand() * Math.PI * 2 };
  return p;
}

function buildToboggan() {
  const g = new THREE.Group();
  const wood = M('#b38b58');
  const wood2 = M('#987447');
  for (let i = 0; i < 5; i++) {
    const slat = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.045, 0.104), i % 2 ? wood : wood2);
    slat.position.set(-0.05, 0.12, -0.224 + i * 0.112);
    slat.castShadow = true;
    slat.receiveShadow = true;
    g.add(slat);
  }
  // curled nose
  const R = 0.26;
  for (let k = 0; k < 14; k++) {
    const a = (k / 14) * Math.PI * 0.9;
    const seg = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.045, 0.56), k % 2 ? wood : wood2);
    seg.position.set(0.72 + Math.sin(a) * R, 0.12 + R - Math.cos(a) * R, 0);
    seg.rotation.z = a;
    seg.castShadow = true;
    g.add(seg);
  }
  for (const x of [-0.54, 0.25]) {
    const brace = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.06, 0.65), wood2);
    brace.position.set(x, 0.08, 0);
    g.add(brace);
    for (const z of [-0.2, 0.2]) ellipsoid(g, x, 0.145, z, 0.018, 0.008, 0.018, '#696b66');
  }
  for (const s of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.06, 0.05), M('#5a3a24'));
    rail.position.set(-0.05, 0.14, s * 0.3);
    rail.castShadow = true;
    g.add(rail);
    const runner = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.04, 0.05), M('#d7dee6', { metalness: 0.8, roughness: 0.3 }));
    runner.position.set(-0.02, 0.03, s * 0.24);
    g.add(runner);
  }
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.8, 0.34, -0.24), new THREE.Vector3(0.5, 0.49, -0.17),
    new THREE.Vector3(0.4, 0.5, 0), new THREE.Vector3(0.5, 0.49, 0.17), new THREE.Vector3(0.8, 0.34, 0.24),
  ]);
  const rope = new THREE.Mesh(new THREE.TubeGeometry(curve, 18, 0.014, 5, false), M('#d7ccaf'));
  g.add(rope);
  return g;
}

const BAKED = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });
const _inv = new THREE.Matrix4();
const _m = new THREE.Matrix4();
// collapse static meshes under `parent` into one vertex-coloured mesh (one draw call)
function bakeInto(parent, meshes) {
  let root = parent;
  while (root.parent) root = root.parent;
  root.updateMatrixWorld(true);
  _inv.copy(parent.matrixWorld).invert();
  const geos = meshes.map((m) => {
    const geo = m.geometry.clone().applyMatrix4(_m.multiplyMatrices(_inv, m.matrixWorld));
    if (!geo.index) geo.setIndex(Array.from({ length: geo.attributes.position.count }, (_, i) => i));
    const c = m.material.color;
    const n = geo.attributes.position.count;
    const original = geo.getAttribute('color');
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      col[i * 3] = c.r * (original ? original.getX(i) : 1);
      col[i * 3 + 1] = c.g * (original ? original.getY(i) : 1);
      col[i * 3 + 2] = c.b * (original ? original.getZ(i) : 1);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    for (const k of Object.keys(geo.attributes)) if (!['position', 'normal', 'color'].includes(k)) geo.deleteAttribute(k);
    m.geometry.dispose();
    m.parent.remove(m);
    return geo;
  });
  const mesh = new THREE.Mesh(mergeGeometries(geos), BAKED);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}
function bake(g) {
  const meshes = [];
  g.traverse((m) => m.isMesh && meshes.push(m));
  bakeInto(g, meshes);
  return g;
}

function buildTube(color) {
  const g = new THREE.Group();
  const t = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.22, 12, 24), M(color, { roughness: 0.35 }));
  t.rotation.x = Math.PI / 2;
  t.position.y = 0.22;
  t.castShadow = true;
  g.add(t);
  const hole = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.06, 20), M('#2b2b33'));
  hole.position.y = 0.1;
  g.add(hole);
  return g;
}

// Parachute canopy: striped dome in the rider's jacket colour, lines down to the seat.
// Built the first time a rider needs one.
export function buildCanopy(color) {
  const g = new THREE.Group();
  const R = 1.7, segs = 12;
  const dome = new THREE.SphereGeometry(R, segs, 5, 0, Math.PI * 2, 0, Math.PI * 0.4).toNonIndexed();
  dome.scale(1, 0.6, 1);
  const pos = dome.getAttribute('position');
  const cols = new Float32Array(pos.count * 3);
  const a = new THREE.Color(color), w = new THREE.Color('#f4f1ea'), c = new THREE.Color();
  for (let i = 0; i < pos.count; i += 3) {
    // colour each triangle by which panel its centre sits in
    const x = pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2), z = pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2);
    const panel = Math.floor(((Math.atan2(z, x) + Math.PI) / (Math.PI * 2)) * segs) % 2;
    c.copy(panel ? w : a);
    for (let j = 0; j < 3; j++) c.toArray(cols, (i + j) * 3);
  }
  dome.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  dome.computeVertexNormals();
  const canopy = new THREE.Mesh(dome, CANOPY);
  canopy.castShadow = true;
  canopy.position.y = 2.1;
  g.add(canopy);
  // lines from the rim to just above the rider's shoulders
  const rimY = 2.1 + Math.cos(Math.PI * 0.4) * R * 0.6, rimR = Math.sin(Math.PI * 0.4) * R;
  const pts = [];
  for (let k = 0; k < 6; k++) {
    const t = (k / 6) * Math.PI * 2 + Math.PI / segs;
    pts.push(Math.cos(t) * rimR, rimY, Math.sin(t) * rimR, 0, 0.9, 0);
  }
  const lines = new THREE.BufferGeometry();
  lines.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  g.add(new THREE.LineSegments(lines, CORDS));
  g.position.set(-0.25, 0.2, 0);
  return g;
}
// Hang glider: a delta wing over the rider, nose forward, with a control bar to hold.
export function buildGlider(color) {
  const g = new THREE.Group();
  const nose = [1.5, 2.55, 0], tail = [-0.9, 2.75, 0], L = [-1.0, 2.25, -2.5], R = [-1.0, 2.25, 2.5];
  const tri = (a, b, c) => [...a, ...b, ...c];
  const wing = new THREE.BufferGeometry();
  wing.setAttribute('position', new THREE.Float32BufferAttribute([...tri(nose, L, tail), ...tri(nose, tail, R)], 3));
  const a = new THREE.Color(color), w = new THREE.Color('#f4f1ea'), cols = [];
  // jacket colour fading to pale at the trailing edge
  for (const p of [nose, L, tail, nose, tail, R]) (p === tail ? w : a).toArray(cols, cols.length);
  wing.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  wing.computeVertexNormals();
  const mesh = new THREE.Mesh(wing, CANOPY);
  mesh.castShadow = true;
  g.add(mesh);
  // keel and cross tube, then the A-frame control bar down in front of the rider
  const bar = [0.35, 1.15];
  const pts = [
    ...nose, ...tail, ...L, ...R,
    0.1, 2.6, 0, bar[0], bar[1], -0.55, 0.1, 2.6, 0, bar[0], bar[1], 0.55,
    bar[0], bar[1], -0.55, bar[0], bar[1], 0.55,
    0.1, 2.6, 0, 0, 0.9, 0,
  ];
  const tubes = new THREE.BufferGeometry();
  tubes.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  g.add(new THREE.LineSegments(tubes, CORDS));
  g.position.set(-0.25, 0, 0);
  return g;
}
const CANOPY = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide, flatShading: true });
const CORDS = new THREE.LineBasicMaterial({ color: '#4d5a63', transparent: true, opacity: 0.7 });

export function buildRiderModel(rand) {
  const kind = rand() < 0.3 ? 'tube' : 'sled';
  const root = new THREE.Group();
  const sled = bake(kind === 'tube' ? buildTube(TUBES[Math.floor(rand() * TUBES.length)]) : buildToboggan());
  root.add(sled);
  const person = buildPerson(rand);
  if (kind === 'tube') person.position.set(-0.05, 0.2, 0);
  else person.position.set(-0.25, 0.14, 0);
  person.scale.setScalar(1.04 * person.userData.stature);
  root.add(person);
  root.scale.setScalar(1.08);
  return { root, sled, person, kind, seat: person.position.clone() };
}
