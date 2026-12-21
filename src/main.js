import * as THREE from 'three';
import { generateCourse, TrackPainter, buildCourseScene, LANE_HALF } from './course.js';
import { LineSystem, LINE_TYPES, smoothPath, simplify, erasePath } from './lines.js';
import { Sim } from './physics.js';
import { Race } from './race.js';
import { Particles, Snowfall } from './particles.js';
import { Audio } from './audio.js';
import { makeComposer } from './post.js';
import { mountainName, clamp, lerp } from './rng.js';
import { ROSTER_SEED, recordRace, headline, cleanName } from './roster.js';
import { Director, Ticker, bestMoment, gapSeconds } from './broadcast.js';
import { EventView } from './events.js';
import { dateKey, dailySeed, dailyNumber, nextStreak, encodeRoute, decodeRoute, dailyText, challengeText } from './share.js';

// ---------------------------------------------------------------------------
// Renderer / scene
// ---------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const app = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: params.has('capture') });
// Phones and tablets start a notch down and step further if a race can't hold its frame rate.
const COARSE = matchMedia('(pointer: coarse)').matches;
const QUALITY = [
  { dpr: 1.75, ao: true, shadow: 4096 },
  { dpr: 1.6, ao: false, shadow: 2048 },
  { dpr: 1.25, ao: false, shadow: 2048 },
  { dpr: 1, ao: false, shadow: 1024 },
];
let quality = COARSE ? 1 : 0;
let slowFrames = 0; // seconds spent under ~42fps
let settle = 1.5; // ignore the hitch when a race is being set up
let DPR = Math.min(window.devicePixelRatio || 1, QUALITY[quality].dpr);
renderer.setPixelRatio(DPR);
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = 1.3;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.localClippingEnabled = true;
app.appendChild(renderer.domElement);
const canvas = renderer.domElement;

const scene = new THREE.Scene();
const draftGrid = new THREE.GridHelper(1800, 180, '#b6c4ce', '#b6c4ce');
draftGrid.rotation.x = Math.PI / 2;
draftGrid.position.z = -1;
draftGrid.material.transparent = true;
draftGrid.material.opacity = 0.18;
draftGrid.material.depthWrite = false;
scene.add(draftGrid);
const HORIZON = new THREE.Color('#e4eef6');
scene.fog = new THREE.Fog(HORIZON, 160, 520);
scene.background = HORIZON;

const camera = new THREE.PerspectiveCamera(32, innerWidth / innerHeight, 0.5, 2000);

// sky dome
const sky = new THREE.Mesh(
  new THREE.SphereGeometry(900, 32, 16),
  new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { top: { value: new THREE.Color('#3f86d0') }, mid: { value: new THREE.Color('#96c3ec') }, bot: { value: HORIZON } },
    vertexShader: `varying vec3 vW; void main(){ vW = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);} `,
    fragmentShader: `uniform vec3 top; uniform vec3 mid; uniform vec3 bot; varying vec3 vW;
      void main(){ float h = vW.y; vec3 c = mix(bot, mid, smoothstep(-0.05, 0.25, h)); c = mix(c, top, smoothstep(0.25, 0.8, h));
      gl_FragColor = vec4(c, 1.0);
      }`,
  }),
);
sky.renderOrder = -10;
scene.add(sky);

// low, hard sun from uphill so tree shadows stretch across the slope;
// a weak cool sky fill keeps shadowed snow blue instead of grey
const hemi = new THREE.HemisphereLight('#bcd8f7', '#9aa6b8', 0.9);
scene.add(hemi);
const SUN_DIR = new THREE.Vector3(-0.62, 0.52, 0.48).normalize();
const sun = new THREE.DirectionalLight('#fff3e2', 4.2);
sun.castShadow = true;
sun.shadow.mapSize.setScalar(QUALITY[quality].shadow);
const SH = 70;
Object.assign(sun.shadow.camera, { left: -SH, right: SH, top: SH, bottom: -SH, near: 1, far: 400 });
sun.shadow.bias = -0.0003;
sun.shadow.normalBias = 0.04;
sun.shadow.radius = 4;
scene.add(sun, sun.target);

const clip = new THREE.Plane(new THREE.Vector3(0, 0, -1), 1000);

const post = makeComposer(renderer, scene, camera);
post.ao.enabled = QUALITY[quality].ao;
const fx = new Particles(5000, false);
const glow = new Particles(1500, true);
const snowfall = new Snowfall(1600);
const eventView = new EventView(scene);
scene.add(fx.points, glow.points, snowfall.points);
const audio = new Audio();

// ---------------------------------------------------------------------------
// World
// ---------------------------------------------------------------------------
const lines = new LineSystem(scene, null);
for (const [k, m] of Object.entries(lines.mats)) {
  if (k === 'tex') continue;
  const list = m.isMaterial ? [m] : Object.values(m);
  for (const mm of list) { mm.clippingPlanes = [clip]; mm.clipShadows = true; }
}
const world = { course: null, lines, rails: [] };
const sim = new Sim(scene, world);
const race = new Race({ sim, scene, camera, audio });

let seed = +(params.get('seed') || localStorage.getItem('sledline:seed') || 1 + Math.floor(Math.random() * 99999));
let course, painter, courseScene;
let riderCount = clamp(+(localStorage.getItem('sledline:riders') || 30), 1, 80);
// the same riders race every mountain; their careers and any renames persist
const roster = { names: {}, careers: {} };
try { Object.assign(roster, JSON.parse(localStorage.getItem('sledline:roster') || '{}')); } catch { /* fresh roster */ }
const saveRoster = () => localStorage.setItem('sledline:roster', JSON.stringify(roster));
const capStrips = new THREE.Group();
scene.add(capStrips);
const starGroup = new THREE.Group();
scene.add(starGroup);
let stars = [];

const STAR_GEO = (() => {
  const s = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
    const r = i % 2 ? 0.42 : 1;
    s[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r);
  }
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.28, bevelEnabled: true, bevelThickness: 0.12, bevelSize: 0.1, bevelSegments: 2 });
  g.center();
  g.scale(0.85, 0.85, 0.85);
  return g;
})();
const STAR_MAT = new THREE.MeshStandardMaterial({ color: '#ffc21a', emissive: '#ff9d00', emissiveIntensity: 0.55, metalness: 0.35, roughness: 0.3 });
const HALO_TEX = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,230,140,0.9)');
  gr.addColorStop(0.35, 'rgba(255,200,60,0.35)');
  gr.addColorStop(1, 'rgba(255,200,60,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
})();

function disposeTree(o) {
  o.traverse((m) => {
    if (m.geometry && m.geometry !== STAR_GEO) m.geometry.dispose();
    if (m.material) for (const mm of [].concat(m.material)) { if (mm !== STAR_MAT) mm.dispose(); }
  });
}

function buildStars() {
  starGroup.clear();
  stars = course.stars.map((s, i) => {
    const g = new THREE.Group();
    g.position.set(s.x, s.y, s.z);
    const m = new THREE.Mesh(STAR_GEO, STAR_MAT);
    m.castShadow = true;
    g.add(m);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: HALO_TEX, depthWrite: false, transparent: true, blending: THREE.AdditiveBlending }));
    halo.scale.setScalar(4);
    g.add(halo);
    starGroup.add(g);
    return { ...s, obj: g, mesh: m, halo, taken: false, ph: i * 1.7, pop: 0 };
  });
}

function loadMountain(newSeed) {
  seed = newSeed;
  localStorage.setItem('sledline:seed', String(seed));
  if (courseScene) {
    scene.remove(courseScene.group, courseScene.cap);
    disposeTree(courseScene.group);
    disposeTree(courseScene.cap);
  }
  if (painter) painter.texture.dispose();
  course = generateCourse(seed);
  painter = new TrackPainter(course);
  courseScene = buildCourseScene(course, clip, painter.texture);
  scene.add(courseScene.group, courseScene.cap);
  world.course = course;
  world.rails = course.rails;
  lines.setCourse(course);
  lines.setTrackTexture(painter.texture);
  history.length = 0;
  try { lines.load(JSON.parse(localStorage.getItem('sledline:' + seed) || '[]')); } catch { /* ignore */ }
  try { ghost = JSON.parse(localStorage.getItem('sledline:challenge:' + seed) || 'null'); } catch { ghost = null; }
  rebuildCaps();
  sceneSig = '[]';
  sim.setCount(riderCount, ROSTER_SEED);
  race.assign(roster.names);
  buildStars();
  document.getElementById('mtn-name').textContent = mountainName(seed);
  const daily = isDaily();
  document.getElementById('seed').textContent = daily ? `Daily #${dailyNumber(dateKey())}` : '#' + seed;
  document.getElementById('seed').classList.toggle('daily', !!daily);
  document.getElementById('btn-daily').classList.toggle('on', !!daily);
  frameRoute();
  Object.assign(editCamS, editCam);
  resetRun();
  setMode('edit', true);
  updateHint();
}

// The 3D mountain is re-sculpted around the drawn route when a run starts;
// edit mode keeps the seed's cross-section as the drawing reference.
let sceneSig = '';
function conformScene() {
  const route = lines.strokes.filter((s) => s.type !== 'antigrav').map((s) => ({ type: s.type, pts: s.pts }));
  const sig = JSON.stringify(route);
  if (sig === sceneSig) return;
  sceneSig = sig;
  const c = route.length ? generateCourse(seed, route) : course;
  const built = buildCourseScene(c, clip, painter.texture, { cap: false });
  scene.remove(courseScene.group);
  disposeTree(courseScene.group);
  Object.assign(courseScene, { group: built.group, terrain: built.terrain, crowd: built.crowd, flags: built.flags });
  scene.add(built.group);
  world.course = c;
  world.rails = c.rails;
}

// ---------------------------------------------------------------------------
// Edit-mode cross-section caps for strokes (crisp Line-Rider-style lines)
// ---------------------------------------------------------------------------
const capMats = {};
for (const [k, t] of Object.entries(LINE_TYPES)) {
  capMats[k] = new THREE.MeshBasicMaterial({ color: t.color, toneMapped: false });
}
const capEdge = new THREE.MeshBasicMaterial({ color: '#1d2b44', toneMapped: false });
// a friend's route from a challenge link: a soft band under your own lines, edit view only
const ghostMat = new THREE.MeshBasicMaterial({ color: '#ff3d7f', transparent: true, opacity: 0.8, depthWrite: false, toneMapped: false, fog: false });
let ghost = null; // { strokes, score } for this mountain
function strip(pts, w, z) {
  const pos = [], idx = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    let nx = -(b[1] - a[1]), ny = b[0] - a[0];
    const l = Math.hypot(nx, ny) || 1;
    nx /= l; ny /= l;
    pos.push(pts[i][0] + nx * w, pts[i][1] + ny * w, z, pts[i][0] - nx * w, pts[i][1] - ny * w, z);
    if (i) { const o = (i - 1) * 2; idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}
let capScale = 1; // lines never get thinner than ~3px, however far out you zoom
function capFor(type, pts) {
  const g = new THREE.Group();
  if (pts.length < 2) return g;
  const outer = new THREE.Mesh(strip(pts, 0.19 * capScale, 0.05), capEdge);
  const inner = new THREE.Mesh(strip(pts, 0.12 * capScale, 0.07), capMats[type]);
  for (const d of [pts[0], pts[pts.length - 1]]) {
    const dot = new THREE.Mesh(new THREE.CircleGeometry(0.3 * capScale, 16), capEdge);
    dot.position.set(d[0], d[1], 0.06);
    const dot2 = new THREE.Mesh(new THREE.CircleGeometry(0.18 * capScale, 16), capMats[type]);
    dot2.position.set(d[0], d[1], 0.08);
    g.add(dot, dot2);
  }
  g.add(outer, inner);
  // layered by draw order: zoomed out, the depth buffer can't separate outline from colour
  for (const m of g.children) m.renderOrder = m.material === capEdge ? 5 : 6;
  return g;
}
function dashes(pts, on, off) {
  const out = [];
  let cur = [pts[0]], left = on, drawing = true;
  for (let i = 1; i < pts.length; i++) {
    let [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    let seg = Math.hypot(bx - ax, by - ay);
    while (seg > left) {
      const t = left / seg;
      ax += (bx - ax) * t; ay += (by - ay) * t;
      seg -= left;
      if (drawing) { cur.push([ax, ay]); out.push(cur); } else cur = [[ax, ay]];
      drawing = !drawing;
      left = drawing ? on : off;
    }
    left -= seg;
    if (drawing) cur.push([bx, by]);
  }
  if (drawing && cur.length > 1) out.push(cur);
  return out;
}
function rebuildCaps() {
  capStrips.children.forEach(disposeTree);
  capStrips.clear();
  for (const s of lines.strokes) capStrips.add(capFor(s.type, s.pts));
  // dashed, so it never reads as a line riders can use
  for (const s of ghost?.strokes || []) {
    for (const dash of dashes(s.pts, 2.2 * capScale, 1.4 * capScale)) {
      const m = new THREE.Mesh(strip(dash, 0.3 * capScale, 0.02), ghostMat);
      m.renderOrder = 4;
      capStrips.add(m);
    }
  }
}
function updateCapScale() {
  const want = Math.max(1, (metresPerPixel(editCamS.dist) * (touchMode ? 2.6 : 1.7)) / 0.19);
  if (Math.abs(want / capScale - 1) < 0.12) return;
  capScale = want;
  rebuildCaps();
  previewDirty = true;
}
let previewCap = null;
function setPreviewCap(type, pts) {
  if (previewCap) { scene.remove(previewCap); disposeTree(previewCap); previewCap = null; }
  if (!type || pts.length < 2) return;
  previewCap = capFor(type, pts.length > 3 ? smoothPath(simplify(pts, 0.06)) : pts);
  scene.add(previewCap);
}

function save() {
  localStorage.setItem('sledline:' + seed, JSON.stringify(lines.serialize()));
}

// ---------------------------------------------------------------------------
// Modes & cameras
// ---------------------------------------------------------------------------
let mode = 'edit';
let reveal = 0; // 0 = cut-away cross-section, 1 = full 3D diorama
const editCam = { cx: 20, cy: 0, dist: 78 };
const editCamS = { ...editCam };
const camModes = ['Cinematic', 'Chase', 'Side', 'Overview', 'Director'];
const DIRECTOR = 4;
const director = new Director();
const ticker = new Ticker(document.getElementById('ticker'));
let camMode = 0;
let playZoom = 1;
const orbit = { yaw: 0, pitch: 0, x: 0, y: 0 };
const camPos = new THREE.Vector3();
const camLook = new THREE.Vector3();
const focus = new THREE.Vector3();
let slowmo = false;
let acc = 0;

function setMode(m, instant) {
  if (replay) { replay = null; document.body.classList.remove('replaying'); }
  if (m === 'play' && !lines.strokes.length) {
    toast('Draw from the blue start point first. There is no preset route.');
    return;
  }
  mode = m;
  const playing = m === 'play';
  document.body.classList.toggle('playing', playing);
  slowFrames = 0;
  settle = 1.5;
  document.getElementById('toolbar').classList.toggle('playing', playing);
  document.getElementById('playbar').classList.toggle('hidden', !playing);
  const btn = document.getElementById('btn-play');
  btn.classList.toggle('stop', playing);
  document.getElementById('play-label').textContent = playing ? 'Stop' : 'Ride';
  document.getElementById('hint').style.opacity = playing ? 0 : 1;
  hideResults();
  acc = 0;
  if (instant) reveal = playing ? 1 : 0;
  if (playing) {
    conformScene();
    resetRun();
    sim.reset();
    Object.assign(orbit, { yaw: 0, pitch: 0, x: 0, y: 0 });
    run.active = true;
    race.careers = roster.careers;
    race.start();
    const story = headline(sim.riders, roster.careers, race.pick);
    if (story) toast(story, null, null, 3400);
    focus.set(0, course.heightAt(0, 0), 0);
    if (instant) { computePlayCam(1, true); }
  } else {
    run.active = false;
    race.stop();
    sim.reset();
    resetRun();
  }
}

function togglePlay() {
  audio.init();
  audio.click();
  setMode(mode === 'play' && !run.resultsShown ? 'edit' : 'play');
}

// Who the race camera watches: the leading rider still upright and racing, unless you've
// chosen someone (arrow keys, or tap a rider). Crash or finish and it goes back to the leader.
let watched = null;
let autoLead = null;
const racing = (r) => r.state === 'riding' && !r.finished;
function focusRider() {
  if (watched && !racing(watched)) watched = null;
  if (watched) return watched;
  let best = null;
  for (const r of sim.riders) if (racing(r) && (!best || r.sled.p.x > best.sled.p.x)) best = r;
  // a rival has to get clearly ahead before the camera cuts to them
  if (best && autoLead && autoLead !== best && racing(autoLead) && best.sled.p.x < autoLead.sled.p.x + 1.5) best = autoLead;
  return (autoLead = best);
}
function watch(r) {
  watched = r;
  audio.click();
  if (r) toast(`Watching ${r.name}`);
  else toast(touchMode ? 'Back to the leader' : 'Back to the leader · ← → to switch riders');
}
// step to the rider ahead (+1) or behind (-1) the one on camera
function cycleWatch(dir) {
  const field = sim.riders.filter(racing).sort((a, b) => b.sled.p.x - a.sled.p.x);
  if (!field.length) return;
  const i = field.indexOf(focusRider());
  const next = field[clamp(i < 0 ? 0 : i - dir, 0, field.length - 1)];
  if (next !== focusRider()) watch(next);
}
// a tap on a rider mid-race watches them; a tap on the one you're watching lets go
function watchAt(cx, cy) {
  const v = new THREE.Vector3();
  let best = null, bd = 56 * 56;
  for (const r of sim.riders) {
    if (!racing(r)) continue;
    v.copy(r.sled.p).project(camera);
    const d = ((v.x * 0.5 + 0.5) * innerWidth - cx) ** 2 + ((-v.y * 0.5 + 0.5) * innerHeight - cy) ** 2;
    if (d < bd) { bd = d; best = r; }
  }
  if (best && race.back(best)) { onBack(best); return; }
  if (best) watch(best === watched ? null : best);
}
// your pick is out: offer one backup from the riders still behind them
function pickOut(r) {
  if (r !== race.pickRider || race.backup) return;
  race.pickOut(r);
  if (!sim.riders.some((o) => race.canBack(o))) return;
  toast(touchMode
    ? `${r.name} is out. Tap a rider who was behind them to back them for half points.`
    : `${r.name} is out. Click a rider who was behind them, or B for the one on camera, to back them for half points.`, null, null, 4500);
}
function onBack(r) {
  watched = r;
  buzz(12);
  toast(`Backing ${r.name} for half points`);
}
race.onBack = onBack;

let avFrame = 0; // 0..1, how far the camera has pulled back for an avalanche
function leaders() {
  if (replay && !replay.ff) {
    const f = replay.m.focus?.(), rr = replay.m.rider;
    if (f) return f;
    if (rr) return (rr.state === 'crashed' ? rr.person.p : rr.sled.p).clone();
  }
  const win = race.order[0];
  if (run.pulse > 0 && win) return win.sled.p.clone();
  if (camMode === DIRECTOR && !watched && director.target()) return director.target().clone();
  const f = focusRider();
  // an avalanche on the way: for a few seconds the chase is the story, so frame the
  // snow front and the riders running from it
  const av = sim.events.avalanche;
  if (f && av && !watched && av.age < 10) {
    avFrame = Math.min(1, avFrame + 0.02);
  } else avFrame = Math.max(0, avFrame - 0.02);
  if (f && avFrame > 0 && av) return f.sled.p.clone().lerp(new THREE.Vector3(av.x + 14, av.y - 2, 0), 0.9 * avFrame);
  if (f) return f.sled.p.clone();
  const act = sim.riders.filter((r) => r.state === 'riding' || (r.state === 'crashed' && !r.done));
  const pool = act.length ? act : sim.riders.filter((r) => r.state !== 'lost');
  if (!pool.length) return null;
  pool.sort((a, b) => b.sled.p.x - a.sled.p.x);
  const top = pool.slice(0, Math.max(1, Math.ceil(pool.length * 0.5)));
  const c = new THREE.Vector3();
  let w = 0;
  top.forEach((r, i) => {
    const wt = 1 / (1 + i * 0.6);
    c.addScaledVector(r.state === 'crashed' ? r.person.p : r.sled.p, wt);
    w += wt;
  });
  return c.divideScalar(w);
}

const _tmpV = new THREE.Vector3();
function computePlayCam(dt, snap) {
  const L = leaders();
  if (L) {
    // stay above the terrain in crevasses so the camera doesn't dive into the ice
    L.y = Math.max(L.y, world.course.envAt(L.x) - 30);
    const k = snap ? 1 : 1 - Math.exp(-dt * 2.4);
    focus.lerp(L, k);
  }
  let pos, look;
  let z = playZoom * (1 + 0.15 * avFrame);
  // the director picks its own framing for each shot
  const fm = replay ? replay.m.frame : camMode === DIRECTOR ? (director.shot?.frame ?? 0) : camMode;
  if (fm === 0) {
    // upright screens swing round behind the pack, so the run fills the tall frame
    const up = clamp((1.15 - camera.aspect) / 0.6, 0, 1);
    if (innerHeight < 500) z *= 0.68; // a phone on its side is tiny, so get closer
    pos = _tmpV.set(focus.x - lerp(32, 66, up) * z, focus.y + lerp(56, 50, up) * z, focus.z * 0.25 + lerp(64, 30, up) * z);
    look = new THREE.Vector3(focus.x + lerp(8, 13, up), focus.y - lerp(2, 5, up), focus.z * 0.25);
  } else if (fm === 1) {
    pos = _tmpV.set(focus.x - 17 * z, focus.y + 8.5 * z, focus.z * 0.7);
    look = new THREE.Vector3(focus.x + 10, focus.y - 1.5, focus.z * 0.8);
  } else if (fm === 2) {
    pos = _tmpV.set(focus.x + 2, focus.y + 5 * z, 46 * z * clamp(1.1 / camera.aspect, 1, 2.2));
    look = new THREE.Vector3(focus.x + 4, focus.y, 0);
  } else {
    const cx = lerp(focus.x, course.L * 0.5, 0.75);
    const cy = world.course.envAt(cx) - 8;
    const d = (course.X1 - course.X0) * 0.5 / (Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect) * 1.02 * z;
    pos = _tmpV.set(cx - d * 0.12, cy + d * 0.62, d * 0.78);
    look = new THREE.Vector3(cx, cy, 0);
  }
  const offset = pos.clone().sub(look);
  const sph = new THREE.Spherical().setFromVector3(offset);
  sph.theta += orbit.yaw;
  sph.phi = clamp(sph.phi + orbit.pitch, 0.15, Math.PI * 0.47);
  offset.setFromSpherical(sph);
  look.x += orbit.x;
  look.y += orbit.y;
  pos.copy(look).add(offset);
  const k2 = snap ? 1 : 1 - Math.exp(-dt * 3);
  camPos.lerp(pos, k2);
  camLook.lerp(look, k2);
  if (snap) { camPos.copy(pos); camLook.copy(look); }
}

function editCamPose(out, look, c = editCamS) {
  out.set(c.cx, c.cy, c.dist);
  look.set(c.cx, c.cy, 0);
}

function updateCamera(dt) {
  // ease the edit cam
  const ke = 1 - Math.exp(-dt * 14);
  editCamS.cx = lerp(editCamS.cx, editCam.cx, ke);
  editCamS.cy = lerp(editCamS.cy, editCam.cy, ke);
  editCamS.dist = lerp(editCamS.dist, editCam.dist, ke);
  // reveal animation between cross-section and diorama
  const target = mode === 'play' ? 1 : 0;
  reveal += (target - reveal) * (1 - Math.exp(-dt * 3.2));
  if (Math.abs(target - reveal) < 0.002) reveal = target;
  if (mode === 'play') computePlayCam(dt, false);
  const ep = new THREE.Vector3(), el = new THREE.Vector3();
  editCamPose(ep, el);
  const s = reveal * reveal * (3 - 2 * reveal);
  camera.position.lerpVectors(ep, camPos, s);
  const look = new THREE.Vector3().lerpVectors(el, camLook, s);
  camera.lookAt(look);
  // clipping sweep: the slab "grows" towards the camera
  clip.constant = reveal >= 0.999 ? 1000 : 0.02 + Math.pow(reveal, 2.2) * 60;
  if (courseScene) {
    courseScene.cap.visible = reveal < 0.02;
    courseScene.group.visible = reveal > 0.02;
  }
  lines.group.visible = reveal > 0.02;
  draftGrid.visible = reveal < 0.02;
  starGroup.visible = reveal > 0.02;
  scene.background = reveal < 0.02 ? new THREE.Color('#e3ebef') : HORIZON;
  sky.visible = reveal > 0.02;
  capStrips.visible = reveal < 0.5;
  for (const m of [capEdge, ghostMat, ...Object.values(capMats)]) m.depthTest = reveal > 0.02;
  // shadow camera follows the action
  const sc = mode === 'play' ? focus : look;
  sun.target.position.copy(sc);
  sun.position.copy(sc).addScaledVector(SUN_DIR, 160);
  // texel snapping to avoid shimmering
  const texel = (2 * SH) / sun.shadow.mapSize.x;
  sun.position.x = Math.round(sun.position.x / texel) * texel;
  sun.target.position.x = sun.position.x - SUN_DIR.x * 160;
  sky.position.copy(camera.position);
  // fog scales with framing distance so the diorama always reads crisply
  const fd = camera.position.distanceTo(look);
  scene.fog.near = Math.max(120, fd * 1.25);
  scene.fog.far = Math.max(480, fd * 3.2);
}

// ---------------------------------------------------------------------------
// Run state, scoring, HUD
// ---------------------------------------------------------------------------
const run = { active: false, stars: 0, finished: 0, crashes: 0, flips: 0, air: 0, airSum: 0, top: 0, resultsShown: false, endTimer: 0, time: 0, pulse: 0 };
function resetRun() {
  watched = autoLead = null;
  moments.length = 0;
  pile.length = 0;
  director.reset();
  ticker.clear();
  Object.assign(comm, { clock: 0, lead: null, places: [], photoCue: false, snowmanHits: 0, snowmanM: null, avStart: 0 });
  eventView.hide();
  Object.assign(run, { stars: 0, finished: 0, crashes: 0, flips: 0, air: 0, airSum: 0, top: 0, resultsShown: false, endTimer: 0, time: 0, pulse: 0 });
  resetStars();
  fx.clear(); glow.clear();
  if (painter) painter.clear();
  for (const p of popups) p.el.remove();
  popups.length = 0;
}
function resetStars() {
  for (const s of stars) { s.taken = false; s.obj.visible = true; s.obj.scale.setScalar(1); s.pop = 0; }
}
function score() {
  return run.stars * 500 + run.finished * 300 + run.flips * 250 + Math.round(run.airSum * 60) - run.crashes * 40 + race.bonus();
}
const $ = (id) => document.getElementById(id);
let lastHud = '';
function updateHud() {
  const n = sim.riders.length;
  const hud = `${run.stars}|${run.finished}|${Math.floor(run.time * 10)}|${score()}`;
  if (hud === lastHud) return;
  const prev = lastHud.split('|');
  lastHud = hud;
  const set = (id, v, bump) => {
    const el = $(id);
    if (el.textContent !== v) {
      el.textContent = v;
      if (bump) { el.parentElement.classList.remove('bump'); void el.offsetWidth; el.parentElement.classList.add('bump'); }
    }
  };
  set('st-stars', `${run.stars}/${stars.length}`, prev[0] !== String(run.stars));
  set('st-fin', `${run.finished}/${n}`, prev[1] !== String(run.finished));
  set('st-time', run.time.toFixed(1));
  set('st-score', String(Math.max(0, score())));
}

function showResults() {
  run.resultsShown = true;
  const n = sim.riders.length;
  const sc = Math.max(0, score());
  const key = 'sledline:best:' + seed;
  const best = +(localStorage.getItem(key) || 0);
  $('res-best').textContent = sc > best && sc > 0 ? 'Personal best' : best ? `Best ${best}` : '';
  if (sc > best) localStorage.setItem(key, String(sc));
  const ratio = run.finished / n;
  recordRace(roster.careers, sim.riders.map((r) => ({ i: r.i, place: race.order.indexOf(r) + 1 })));
  saveRoster();
  $('res-podium').innerHTML = race.podiumHTML();
  const top = bestMoment(moments);
  $('res-replay').hidden = !top;
  if (top) $('res-replay-label').textContent = 'Replay ' + top.label;
  const w = race.order[0];
  $('res-title').textContent = w ? `${w.name} takes first.` : ratio > 0 ? 'The descent.' : 'A work in progress.';
  $('res-fin').textContent = `${run.finished}/${n}`;
  $('res-stars').textContent = `${run.stars}/${stars.length}`;
  $('res-air').textContent = run.air.toFixed(1) + 's';
  $('res-flips').textContent = run.flips;
  $('res-speed').textContent = Math.round(run.top * 3.6) + ' km/h';
  $('res-crash').textContent = run.crashes;
  $('res-score').textContent = sc;
  let streak = 0;
  if (isDaily()) {
    let prev = null;
    try { prev = JSON.parse(localStorage.getItem('sledline:streak') || 'null'); } catch { /* ignore */ }
    const st = nextStreak(prev, dateKey());
    localStorage.setItem('sledline:streak', JSON.stringify(st));
    streak = st.count;
  }
  run.share = { score: sc, streak };
  $('res-vs').textContent = ghost
    ? sc > ghost.score ? `You beat their ${ghost.score.toLocaleString('en')} by ${(sc - ghost.score).toLocaleString('en')}!` : `Score to beat: ${ghost.score.toLocaleString('en')}`
    : isDaily() ? `Daily #${dailyNumber(dateKey())}${streak > 1 ? ` · ${streak}-day streak` : ''}` : '';
  $('res-vs').classList.toggle('won', !!ghost && sc > ghost.score);
  $('results').classList.remove('hidden');
  $('results').scrollTop = 0;
  document.body.classList.add('results');
}
function hideResults() { $('results').classList.add('hidden'); document.body.classList.remove('results'); }

// ---------------------------------------------------------------------------
// Popups (DOM text attached to world points)
// ---------------------------------------------------------------------------
const popups = [];
const popLayer = $('popups');
function popup(text, pos, color = '#1d2b44', big = false) {
  if (popups.length > 14) { popups[0].el.remove(); popups.shift(); }
  const el = document.createElement('div');
  el.className = 'pop' + (big ? ' big' : '');
  el.textContent = text;
  el.style.setProperty('--c', color);
  popLayer.appendChild(el);
  popups.push({ el, p: pos.clone().add(new THREE.Vector3(0, 2.2, 0)), t: 0, life: big ? 1.6 : 1.15, dx: (Math.random() - 0.5) * 30 });
}
function updatePopups(dt) {
  const v = new THREE.Vector3();
  for (let i = popups.length - 1; i >= 0; i--) {
    const p = popups[i];
    p.t += dt;
    if (p.t > p.life) { p.el.remove(); popups.splice(i, 1); continue; }
    v.copy(p.p).project(camera);
    const x = (v.x * 0.5 + 0.5) * innerWidth + p.dx * p.t;
    const y = (-v.y * 0.5 + 0.5) * innerHeight - p.t * 50;
    const k = p.t / p.life;
    const sc = k < 0.15 ? 0.4 + (k / 0.15) * 0.8 : 1.2 - Math.min(0.2, (k - 0.15) * 0.8);
    p.el.style.opacity = k > 0.7 ? (1 - k) / 0.3 : 1;
    p.el.style.transform = `translate(-50%,-50%) translate(${x}px,${y}px) scale(${sc}) rotate(${Math.sin(p.t * 9) * 3}deg)`;
    p.el.style.display = v.z > 1 ? 'none' : '';
  }
}

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------
const C = (h) => new THREE.Color(h);
const SNOWC = [C('#ffffff'), C('#eaf3fb'), C('#d6e6f5')];
const SPARK = [C('#ffcf4a'), C('#ff8a1f'), C('#fff2b0')];
const AG = [C('#b48cff'), C('#7ff3ff')];
const BOUNCEC = [C('#3ff09a'), C('#c9ffe2')];
const CONF = ['#e2463b', '#2f6fd6', '#ffd23f', '#1f9d74', '#f45d9a', '#8b5cf6', '#ff7a1a'].map(C);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const rnd = (a, b) => a + Math.random() * (b - a);

function snowBurst(p, n, power = 4, size = 0.5) {
  for (let i = 0; i < n; i++) {
    fx.spawn(p.x + rnd(-0.4, 0.4), p.y + rnd(0, 0.3), p.z + rnd(-0.4, 0.4), rnd(-1, 1) * power, rnd(0.5, 1.4) * power, rnd(-1, 1) * power, rnd(0.5, 1.1), size * rnd(0.6, 1.4), pick(SNOWC), 2.2, 5);
  }
}
function confetti(x, y, z, n = 60) {
  for (let i = 0; i < n; i++) {
    fx.spawn(x + rnd(-4, 4), y + rnd(4, 7), z + rnd(-6, 6), rnd(-4, 4), rnd(3, 9), rnd(-4, 4), rnd(1.6, 2.8), rnd(0.18, 0.3), pick(CONF), 1.4, 4);
  }
}

const CRASH_WORDS = ['Wipeout', 'Tumbled', 'Lost balance'];
sim.on((type, r, a) => {
  if (!run.active || replay?.ff) return;
  if (type === 'event') { raceEvent(a); return; }
  const p = r.state === 'crashed' ? r.person.p : r.sled.p;
  director.note(type, r, a, run.time);
  if (!replay) noteMoment(type, r, a);
  switch (type) {
    case 'go':
      if (r.i === 0) { audio.tone(392, 0.12, 'triangle', 0.08); audio.tone(784, 0.3, 'triangle', 0.08, 1, 0.1); }
      snowBurst(r.sled.p, 6, 2, 0.35);
      break;
    case 'crash':
      run.crashes++;
      audio.crash();
      snowBurst(p, 26, 4.5, 0.6);
      popup(r.hitBy || pick(CRASH_WORDS), p, '#e2463b');
      r.hitBy = null;
      if (r === race.backed) buzz(60);
      if (!replay) pickOut(r);
      break;
    case 'buried':
      r.hitBy = 'Buried!';
      break;
    case 'snowman':
      r.hitBy = 'Snowmanned!';
      if (audio.throttle('snowman', 300)) audio.land(9);
      break;
    case 'snowball':
      popup('Snowball!', p, '#2f6fd6');
      audio.bump();
      if (r === race.backed) buzz(15);
      break;
    case 'fall':
      popup('Off course', p, '#2f6fd6');
      if (!replay) pickOut(r);
      break;
    case 'chute':
      if (audio.throttle('chute', 90)) { audio.burst(500, 0.22, 0.22, 0.7); audio.tone(260, 0.3, 'triangle', 0.05, 1.6); }
      if (r === race.backed || r === race.leader) popup('Parachute!', p, '#1d8565');
      if (r === race.backed) buzz(20);
      break;
    case 'finish':
      run.finished++;
      audio.finish();
      courseScene.crowd.cheer = 1;
      if (audio.throttle('cheer', 1500)) audio.cheer();
      confetti(course.finishX + 4, p.y, p.z, 40);
      {
        const place = race.onFinish(r, run.time);
        if (place === 2 && run.time - race.order[0].finishTime < 0.15) {
          race.photoFinish(race.order[0], r, run.time - race.order[0].finishTime);
          ticker.say(`Photo finish! ${race.order[0].name} by ${(run.time - race.order[0].finishTime).toFixed(2)}s`, 4);
        }
        if (place === 1) {
          race.showBanner(r);
          run.pulse = 1.6;
          buzz(r === race.pickRider ? [30, 40, 30, 40, 60] : 25);
          confetti(course.finishX + 4, p.y, p.z, 90);
          if (r === race.pickRider) { audio.star(); }
        } else if (place <= 3 || r === race.pickRider) popup(`${r.name} · ${place === 2 ? '2nd' : place === 3 ? '3rd' : '#' + place}`, p, '#506a79');
      }
      break;
    case 'flip':
      run.flips += a;
      audio.flip();
      popup(a > 1 ? `${a} flips` : 'Flip', p, '#8b5cf6', a > 1);
      break;
    case 'bigair':
      run.air = Math.max(run.air, a);
      if (a >= 2.2) ticker.say(`${r.name} flies for ${a.toFixed(1)}s!`, 1.5);
      if (r === race.pickRider || r === race.leader) popup(`${a.toFixed(1)}s airborne`, p, '#506a79');
      break;
    case 'land':
      if (r.air > 0.4) run.airSum += r.air;
      if (a > 3.5) { audio.land(a); snowBurst(r.sled.p, Math.min(30, Math.floor(a * 1.4)), Math.min(6, a * 0.35), 0.55); }
      break;
    case 'thud':
      if (audio.throttle('thud', 120)) audio.land(a.impact * 0.6);
      snowBurst(a.p, 5, 2, 0.4);
      break;
    case 'bump':
      audio.bump();
      break;
  }
});

// ---------------------------------------------------------------------------
// Broadcast: commentary, the race's best moment, and its replay
// ---------------------------------------------------------------------------
const moments = []; // { t0, t1, score, label, rider }
const pile = []; // recent wipeouts, for pile-ups
const comm = { clock: 0, lead: null, places: [], photoCue: false };
const ord = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
// frame: how to shoot it (0 wide, 1 chase), as in computePlayCam. The side camera can end
// up inside the valley walls, so replays never use it. focus: where to look, if not a rider.
function moment(t0, t1, score, label, rider, frame = 0, focus = null) {
  const m = { t0: Math.max(0.3, t0), t1, score: score + (rider === race.backed ? 0.8 : 0), label, rider, frame, focus };
  moments.push(m);
  return m;
}
function noteMoment(type, r, a) {
  const t = run.time;
  if (type === 'bigair' && a >= 1.2) moment(t - a - 0.8, t + 1.2, 1 + a, `${r.name}’s ${a.toFixed(1)}s in the air`, r);
  else if (type === 'snowman') {
    const hits = (comm.snowmanHits = (comm.snowmanHits || 0) + 1);
    if (comm.snowmanM) Object.assign(comm.snowmanM, { t1: t + 1.5, score: 2.5 + hits * 0.4, label: hits > 1 ? `the evil snowman’s ${hits} victims` : 'the evil snowman' });
    else comm.snowmanM = moment(t - 2, t + 1.5, 2.5, 'the evil snowman', r, 0, () => { const S = sim.events.snowman; return S && new THREE.Vector3(S.x - 4, S.y, S.z); });
  }
  else if (type === 'flip') moment(t - 2, t + 1.2, 1.4 + a, `${r.name}’s ${a > 1 ? a + ' flips' : 'flip'}`, r);
  else if (type === 'crash' && !r.finished) { // bumps in the finish pen aren't a story
    while (pile.length && t - pile[0].t > 1.5) pile.shift();
    pile.push({ t, r });
    if (pile.length >= 3) {
      if (pile.length === 3) ticker.say('Pile-up!', 2.2);
      const first = pile[0];
      if (pile.m && pile.m.first === first) Object.assign(pile.m, { t1: t + 1.5, score: 2 + pile.length * 0.5, label: `the ${pile.length}-rider pile-up` });
      else { pile.m = moment(first.t - 1.5, t + 1.5, 2 + pile.length * 0.5, `the ${pile.length}-rider pile-up`, first.r, 0); pile.m.first = first; }
    }
  } else if (type === 'finish') {
    const place = race.order.length + 1; // onFinish hasn't run yet
    if (place === 1) comm.win = moment(t - 3, t + 1, 1.2, `${r.name}’s win`, r);
    else if (place === 2 && comm.win && t - race.order[0].finishTime < 0.15) Object.assign(comm.win, { t1: t + 1, score: 6, label: 'the photo finish' });
  }
}
// every half second: lead changes, your rider climbing, a close finish coming
function commentate(dt) {
  ticker.update(dt);
  comm.clock -= dt;
  if (comm.clock > 0 || !run.active || replay) return;
  comm.clock = 0.5;
  if (race.countdown > -2.5) return;
  const rank = race.ranking();
  const live = rank.filter(racing);
  if (!race.order.length && live[0]) {
    const lead = live[0];
    if (comm.lead && lead !== comm.lead) ticker.say(lead === race.backed ? `Your rider ${lead.name} takes the lead!` : `${lead.name} takes the lead!`, lead === race.backed ? 2.5 : 2);
    comm.lead = lead;
    // a close finish coming: slow everything down for the line
    const second = live[1];
    if (!comm.photoCue && second && course.finishX - lead.sled.p.x < 14 && gapSeconds(second, lead) < 0.3) {
      comm.photoCue = true;
      run.pulse = Math.max(run.pulse, 1.4);
      ticker.say('Photo finish coming…', 3);
    }
  }
  const b = race.backed;
  if (b && racing(b)) {
    const i = rank.indexOf(b);
    comm.places.push(i);
    if (comm.places.length > 4) comm.places.shift();
    if (comm.places[0] - i >= 3) { ticker.say(`${b.name} up to ${ord(i + 1)}!`, 2.4); comm.places = [i]; }
  } else comm.places = [];
}

// random events: call them, rumble, and keep the good ones for the replay
const EVENT_LINES = {
  avalanche: 'AVALANCHE! It’s coming down behind the pack',
  snowman: 'An evil snowman is on the line!',
  storm: 'Snowstorm rolling in',
};
function raceEvent({ kind, phase, count }) {
  if (phase === 'start') {
    ticker.say(EVENT_LINES[kind], 3.5, 3.4);
    buzz([20, 30, 20]);
    if (kind === 'avalanche') { audio.burst(120, 1.8, 0.35, 0.5); audio.burst(70, 2.6, 0.3, 0.4); comm.avStart = run.time; }
    else if (kind === 'storm') audio.burst(900, 2.5, 0.12, 0.3);
    else audio.tone(196, 0.5, 'sawtooth', 0.05, 0.5);
    return;
  }
  if (kind === 'avalanche' && count) {
    ticker.say(count === 1 ? 'The avalanche buried 1 rider' : `The avalanche buried ${count} riders`, 2.2);
    if (!replay) moment(comm.avStart + 1, Math.min(run.time - 2, comm.avStart + 9), 3 + count * 0.4, count > 1 ? `the avalanche (${count} buried)` : 'the avalanche', null, 0,
      () => { const A = sim.events.avalanche; return A && new THREE.Vector3(A.x + 6, A.y, 0); });
  } else if (kind === 'snowman' && count) ticker.say(`The snowman flattened ${count === 1 ? '1 rider' : count + ' riders'} and melted away`, 1.8);
  else if (kind === 'storm') ticker.say('The storm passes', 1);
}

let replay = null; // { m, saved, t, ff, ending }
function startReplay() {
  const m = bestMoment(moments);
  if (!m || replay) return;
  audio.click();
  replay = {
    m, t: 0, ff: true,
    saved: {
      run: { ...run }, order: race.order.slice(), times: sim.riders.map((r) => r.finishTime),
      stars: stars.map((s) => s.taken), backup: race.backup, spare: race.spare, spareT: race.spareT, watched,
    },
  };
  hideResults();
  document.body.classList.add('replaying');
  $('replay-label').textContent = 'Replay · ' + m.label;
  race.order = [];
  for (const r of sim.riders) r.finishTime = 0;
  sim.reset(sim.raceSeed);
  run.time = 0;
  resetStars();
  fx.clear(); glow.clear();
  for (const p of popups) p.el.remove();
  popups.length = 0;
  run.pulse = 0;
  run.resultsShown = true;
  watched = null;
  acc = 0;
}
// after the moment, run the race on to where it ended, quietly, so the results still match
function skipReplay() { if (replay && !replay.ending) { replay.ending = true; replay.ff = true; ticker.clear(); } }
function stepReplay(rdt) {
  const R = replay;
  if (R.ff) {
    const until = R.ending ? R.saved.run.time : R.m.t0;
    for (let n = 0; n < 240 && R.t < until - 1e-9; n++) { sim.step(STEP); R.t += STEP; run.time = R.t; }
    if (R.t < until - 1e-9) return;
    if (R.ending) return endReplay();
    R.ff = false;
    computePlayCam(1, true);
    return;
  }
  acc += rdt * 0.4;
  for (let n = 0; acc >= STEP && n < 6; n++) { sim.step(STEP); acc -= STEP; R.t += STEP; run.time = R.t; }
  if (R.t >= R.m.t1) skipReplay();
}
function endReplay() {
  const S = replay.saved;
  Object.assign(run, S.run);
  race.order = S.order;
  sim.riders.forEach((r, i) => (r.finishTime = S.times[i]));
  stars.forEach((s, i) => { s.taken = S.stars[i]; s.pop = s.taken ? 1 : 0; s.obj.visible = !s.taken; s.obj.scale.setScalar(1); });
  Object.assign(race, { backup: S.backup, spare: S.spare, spareT: S.spareT });
  watched = S.watched;
  replay = null;
  document.body.classList.remove('replaying');
  race.bannerEl.classList.add('hidden');
  $('results').classList.remove('hidden');
  document.body.classList.add('results');
}

function riderFx(dt) {
  let slide = 0, air = 0, speed = 0;
  for (const r of sim.riders) {
    if (r.state === 'ready' || r.state === 'lost') continue;
    const b = r.sled;
    const sp = b.v.length();
    speed = Math.max(speed, sp);
    if (r.state === 'riding') run.top = Math.max(run.top, sp);
    if (!b.ground) { if (r.state === 'riding') air++; }
    else {
      if (b.kind === 'terrain') {
        slide += Math.min(1, sp / 12);
        painter.paint(b.p.x, b.p.z, r.model.kind === 'tube' ? 1.3 : 0.9, Math.min(1, 0.3 + sp / 15));
        const chance = sp * dt * 3.2;
        if (Math.random() < chance) {
          const side = Math.random() < 0.5 ? -1 : 1;
          fx.spawn(b.p.x - b.v.x * 0.05, b.p.y - b.r * 0.6, b.p.z + side * 0.4, -b.v.x * 0.15 + rnd(-1, 1), rnd(1, 2.5) + sp * 0.08, side * rnd(0.5, 2) + b.v.z * 0.2, rnd(0.4, 0.8), rnd(0.25, 0.5), pick(SNOWC), 2.5, 6);
        }
      } else if (b.kind === 'line') {
        slide += Math.min(1, sp / 16) * 0.6;
        if (b.lineType === 'static') {
          for (const z of [-0.24, 0.24]) painter.paint(b.p.x, b.p.z + z, 0.09, Math.min(1, sp / 12));
          if (Math.random() < Math.min(0.65, sp * dt * 1.4)) {
            fx.spawn(b.p.x - 0.55, b.p.y - b.r + 0.06, b.p.z + rnd(-0.3, 0.3), -b.v.x * 0.1, rnd(0.1, 0.7), rnd(-0.5, 0.5), rnd(0.2, 0.45), rnd(0.06, 0.15), pick(SNOWC), 3, 3);
          }
        }
        if (b.lineType === 'boost' && Math.random() < 0.8) {
          glow.spawn(b.p.x - b.v.x * 0.04, b.p.y - b.r * 0.5, b.p.z + rnd(-0.4, 0.4), -b.v.x * 0.25 + rnd(-1, 1), rnd(0, 2), rnd(-1, 1), rnd(0.25, 0.5), rnd(0.2, 0.4), pick(SPARK), 3, 2);
          if (b.events.boost > 0) audio.boost();
        }
        if (b.lineType === 'antigrav' && Math.random() < 0.45) {
          glow.spawn(b.p.x, b.p.y - b.r * 0.6, b.p.z + rnd(-0.6, 0.6), rnd(-1, 1), rnd(-1, 1), rnd(-1, 1), rnd(0.5, 0.9), rnd(0.25, 0.45), pick(AG), 1.5, 0);
        }
      } else if (b.kind === 'rail') {
        if (Math.random() < 0.9) glow.spawn(b.p.x, b.p.y - b.r, b.p.z, -b.v.x * 0.2 + rnd(-2, 2), rnd(1, 3.5), rnd(-2, 2), rnd(0.2, 0.45), rnd(0.12, 0.22), pick(SPARK), 1, 9);
        audio.grind();
      }
    }
    if (b.events.bounce > 0) {
      audio.bounce();
      for (let i = 0; i < 18; i++) {
        const a = (i / 18) * Math.PI * 2;
        glow.spawn(b.p.x, b.p.y - b.r, b.p.z, Math.cos(a) * 5, 0.5, Math.sin(a) * 5, 0.45, 0.35, pick(BOUNCEC), 4, 0);
      }
      b.events.bounce = 0;
    }
    b.events.boost = Math.max(0, b.events.boost - dt);
  }
  audio.ambience(slide, air, speed);
}

function updateStars(t, dt) {
  for (const s of stars) {
    if (s.taken) {
      if (s.pop < 1) {
        s.pop = Math.min(1, s.pop + dt * 3);
        s.obj.scale.setScalar(1 + s.pop * 0.8);
        s.obj.position.y += dt * 6;
        s.mesh.rotation.y += dt * 25;
        s.halo.material.opacity = 1 - s.pop;
        if (s.pop >= 1) s.obj.visible = false;
      }
      continue;
    }
    s.obj.position.y = s.y + Math.sin(t * 2 + s.ph) * 0.25;
    s.mesh.rotation.y = t * 2.2 + s.ph;
    s.halo.material.opacity = 0.75 + Math.sin(t * 5 + s.ph) * 0.2;
    if (!run.active) continue;
    for (const r of sim.riders) {
      if (r.state !== 'riding' && r.state !== 'crashed') continue;
      const p = r.state === 'riding' ? r.sled.p : r.person.p;
      if (p.distanceToSquared(s.obj.position) < 2.4 * 2.4) {
        s.taken = true;
        s.pop = 0;
        run.stars++;
        audio.star();
        popup('+★', s.obj.position, '#ff9d00');
        for (let i = 0; i < 40; i++) glow.spawn(s.obj.position.x, s.obj.position.y, s.obj.position.z, rnd(-6, 6), rnd(-4, 8), rnd(-6, 6), rnd(0.5, 1), rnd(0.2, 0.45), pick(SPARK), 2.5, 4);
        break;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Input: drawing, erasing, navigation
// ---------------------------------------------------------------------------
const TOOLS = [...Object.keys(LINE_TYPES), 'eraser'];
let tool = 'static';
const history = [];
const toolsEl = $('tools');
for (const k of TOOLS) {
  const t = LINE_TYPES[k];
  const b = document.createElement('button');
  b.className = 'tool';
  b.dataset.tool = k;
  b.title = t ? t.hint : 'Erase lines';
  b.innerHTML = t
    ? `<span class="sw" style="background:${{ static: '#859cab', boost: '#c08b52', antigrav: '#8b7aad', bounce: '#669885' }[k]}"></span>${t.label}`
    : '<svg viewBox="0 0 24 24"><path d="m14 4 6 6-10 10H6l-4-4ZM8 10l6 6M10 20h11" /></svg>Eraser';
  b.setAttribute('aria-pressed', 'false');
  b.onclick = () => setTool(k);
  toolsEl.appendChild(b);
}
function setTool(k) {
  tool = k;
  for (const b of toolsEl.children) {
    const active = b.dataset.tool === k;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  }
  $('eraser-cursor').style.display = k === 'eraser' && mode === 'edit' && !touchMode ? 'block' : 'none';
  canvas.style.cursor = k === 'eraser' ? 'none' : 'crosshair';
  updateHint();
  audio.click();
}
function updateHint() {
  if (!course) return;
  const t = LINE_TYPES[tool];
  const n = lines.strokes.length;
  const connected = lines.strokes.some((s) => s.pts.some(([x, y]) => Math.hypot(x - course.start.x, y - course.start.y) < 1.2));
  $('hint').innerHTML = n === 0
    ? touchMode
      ? '<b>Draw from the blue point.</b> Hold near the edge to keep going.'
      : '<b>Start at the blue point.</b> Only your lines carry the riders.'
    : tool === 'eraser' ? 'Drag across a line to erase a section.'
      : !connected ? '<b>Connect your route to the blue start point.</b> Endpoints snap together.'
        : `<b>${t.label}</b> · ${t.hint}${touchMode ? '' : ' <span class="dim">· F to fit route</span>'}`;
}

function updateRoutePins() {
  camera.updateMatrixWorld();
  for (const [id, p] of [['start-pin', course.start], ['finish-pin', course.finish]]) {
    const el = $(id);
    const v = new THREE.Vector3(p.x, p.y, 0.1).project(camera);
    const visible = mode === 'edit' && v.z < 1 && Math.abs(v.x) < 0.96 && Math.abs(v.y) < 0.96;
    el.style.display = visible ? '' : 'none';
    el.style.transform = `translate(-50%,-50%) translate(${(v.x * 0.5 + 0.5) * innerWidth}px,${(-v.y * 0.5 + 0.5) * innerHeight}px)`;
  }
}

function frameRoute() {
  if (!lines.strokes.length) {
    frameStart();
    return;
  }
  let x0 = course.start.x, x1 = x0, y0 = course.start.y, y1 = y0;
  for (const s of lines.strokes) for (const [x, y] of s.pts) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  // fit inside the space the header and toolbar leave free, not the whole screen
  const top = touchMode ? 92 : 0;
  const bottom = touchMode ? innerHeight - $('toolbar').offsetTop + 8 : 0;
  const free = Math.max(0.3, (innerHeight - top - bottom) / innerHeight);
  editCam.dist = clamp(Math.max(Math.max(x1 - x0 + 18, (x1 - x0) / clamp(1 - 76 / innerWidth, 0.5, 1)) / (2 * tan * (innerWidth / innerHeight)), (y1 - y0 + 28) / (2 * tan * free)), 30, 1800);
  editCam.cx = (x0 + x1) / 2;
  editCam.cy = (y0 + y1) / 2 + ((top - bottom) / 2) * metresPerPixel(editCam.dist);
}

function frameStart() {
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const aspect = innerWidth / innerHeight;
  // narrow screens pull back until there's a useful stretch of mountain to draw across
  editCam.dist = Math.max(78, (innerWidth < 700 ? 46 : 60) / (2 * tan * aspect));
  editCam.cx = course.start.x + Math.min(aspect < 1 ? 14 : 10, editCam.dist * tan * aspect * 0.5);
  editCam.cy = course.start.y - editCam.dist * 0.064;
}

const ray = new THREE.Raycaster();
const ZPLANE = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
function screenToWorld(cx, cy) {
  const ndc = new THREE.Vector2((cx / innerWidth) * 2 - 1, -(cy / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const p = new THREE.Vector3();
  return ray.ray.intersectPlane(ZPLANE, p) ? p : null;
}
// screen->world using the *target* edit camera (stable while the camera eases)
const auxCam = camera.clone();
function screenToWorldTarget(cx, cy) {
  const p = new THREE.Vector3(), l = new THREE.Vector3();
  editCamPose(p, l, editCam);
  auxCam.position.copy(p);
  auxCam.aspect = camera.aspect;
  auxCam.updateProjectionMatrix();
  auxCam.lookAt(l);
  auxCam.updateMatrixWorld();
  const ndc = new THREE.Vector2((cx / innerWidth) * 2 - 1, -(cy / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, auxCam);
  const out = new THREE.Vector3();
  return ray.ray.intersectPlane(ZPLANE, out) ? out : null;
}

const metresPerPixel = (dist) => (2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / innerHeight;

// Touch or mouse: follows whatever was used last, so an iPad with a trackpad gets both
let touchMode = COARSE;
document.body.classList.toggle('touch', touchMode);
function setTouchMode(on) {
  if (on === touchMode) return;
  touchMode = on;
  document.body.classList.toggle('touch', on);
  $('eraser-cursor').style.display = !on && tool === 'eraser' && mode === 'edit' ? 'block' : 'none';
  updateHint();
}
const snapPx = () => (touchMode ? 28 : 14);
const erasePx = () => (touchMode ? 22 : 13);
let penSeen = false; // once a stylus is used, it draws and fingers pan
function buzz(p) { if (touchMode && !audio.muted) navigator.vibrate?.(p); }

let drawing = null;
let panning = null;
let erasing = null;
let spaceDown = false;
let previewDirty = false;

function snapStart(p) {
  let best = null, bd = snapPx() * metresPerPixel(editCamS.dist);
  for (const pin of [course.start, course.finish]) {
    const d = Math.hypot(pin.x - p.x, pin.y - p.y);
    if (d < bd) { bd = d; best = [pin.x, pin.y]; }
  }
  for (const s of lines.strokes) {
    for (const e of [s.pts[0], s.pts[s.pts.length - 1]]) {
      const d = Math.hypot(e[0] - p.x, e[1] - p.y);
      if (d < bd) { bd = d; best = e; }
    }
  }
  return best ? [best[0], best[1]] : [p.x, p.y];
}

function routeSnapshot() {
  return lines.strokes.map((s) => ({ type: s.type, pts: s.pts.map((p) => p.slice()) }));
}

function eraseAt(p, radius) {
  const end = [p.x, p.y];
  const changes = lines.strokes.map((stroke) => ({
    stroke, fragments: erasePath(stroke.pts, erasing.previous, end, radius),
  }));
  erasing.previous = end;
  if (!changes.some((change) => change.fragments !== null)) return;
  if (!erasing.changed) {
    history.push(routeSnapshot());
    erasing.changed = true;
  }
  const ordered = [];
  for (const { stroke, fragments } of changes) {
    if (fragments === null) { ordered.push(stroke); continue; }
    lines.removeStroke(stroke);
    for (const pts of fragments) {
      const fragment = lines.addStroke(stroke.type, pts, { raw: true, preserveDirection: true });
      if (fragment) ordered.push(fragment);
    }
  }
  lines.strokes = ordered;
  rebuildCaps();
  save();
  audio.burst(900, 0.12, 0.12, 1);
  updateHint();
}

canvas.addEventListener('contextmenu', (e) => e.preventDefault());
const touches = new Map();
let pinch = null;

canvas.addEventListener('pointerdown', (e) => {
  if (!$('help').classList.contains('hidden') || !$('results').classList.contains('hidden')) return;
  audio.init();
  setTouchMode(e.pointerType !== 'mouse');
  if (e.pointerType === 'pen') penSeen = true;
  if (e.pointerType === 'touch') {
    if (drawing?.pen || erasing?.pen) return; // palm resting while the stylus works
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 2) startPinch();
    if (touches.size > 1) return;
  }
  canvas.setPointerCapture(e.pointerId);
  if (mode === 'play' && e.button === 0 && race.pickAt(e.clientX, e.clientY)) { buzz(12); return; }
  if (e.button === 1 || e.button === 2 || spaceDown || mode === 'play' || (penSeen && e.pointerType === 'touch')) {
    panning = { id: e.pointerId, x: e.clientX, y: e.clientY, cx: editCam.cx, cy: editCam.cy, ox: orbit.x, oy: orbit.y, yaw: orbit.yaw, pitch: orbit.pitch, pan: spaceDown, t0: e.timeStamp };
    canvas.style.cursor = 'grabbing';
    return;
  }
  if (e.button !== 0) return;
  const p = screenToWorld(e.clientX, e.clientY);
  if (!p) return;
  const pen = e.pointerType === 'pen';
  if (tool === 'eraser') {
    erasing = { id: e.pointerId, pen, t0: e.timeStamp, x0: e.clientX, y0: e.clientY, moved: false, previous: [p.x, p.y], changed: false };
    moveEraserCursor(e);
    if (touchMode) $('eraser-cursor').style.display = 'block';
    eraseAt(p, erasePx() * metresPerPixel(editCamS.dist));
    return;
  }
  const first = snapStart(p);
  if (first[0] !== p.x || first[1] !== p.y) buzz(8);
  drawing = {
    id: e.pointerId, pen, type: tool, pts: [first], t0: e.timeStamp,
    x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, // finger now / at the start
    hx: e.clientX, hy: e.clientY, held: 0, // where it last rested, and for how long
    shift: e.shiftKey, straight: false, scrolled: false, armed: {},
  };
  document.body.classList.add('drawing');
});

function moveEraserCursor(e) {
  const ec = $('eraser-cursor');
  ec.style.left = e.clientX + 'px';
  ec.style.top = e.clientY + 'px';
}

canvas.addEventListener('pointermove', (e) => {
  if (touches.has(e.pointerId)) {
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch) { movePinch(); return; }
  }
  if (panning) {
    if (e.pointerId !== panning.id) return;
    if (mode === 'edit') {
      const k = metresPerPixel(editCam.dist);
      editCam.cx = panning.cx - (e.clientX - panning.x) * k;
      editCam.cy = panning.cy + (e.clientY - panning.y) * k;
    } else if (panning.pan) {
      orbit.x = panning.ox - (e.clientX - panning.x) * playZoom * 0.065;
      orbit.y = panning.oy + (e.clientY - panning.y) * playZoom * 0.065;
    } else {
      orbit.yaw = panning.yaw - (e.clientX - panning.x) * 0.006;
      orbit.pitch = panning.pitch - (e.clientY - panning.y) * 0.004;
    }
    return;
  }
  if (erasing) {
    if (e.pointerId !== erasing.id) return;
    moveEraserCursor(e);
    if (Math.hypot(e.clientX - erasing.x0, e.clientY - erasing.y0) > 24) erasing.moved = true;
    const p = screenToWorld(e.clientX, e.clientY);
    if (p) eraseAt(p, erasePx() * metresPerPixel(editCamS.dist));
    return;
  }
  if (e.pointerType === 'mouse') moveEraserCursor(e);
  if (!drawing || e.pointerId !== drawing.id) return;
  drawing.x = e.clientX;
  drawing.y = e.clientY;
  drawing.shift = e.shiftKey;
  extendStroke();
});

// add the finger's current world position to the stroke
function extendStroke() {
  const p = screenToWorld(drawing.x, drawing.y);
  if (!p) return;
  const pts = drawing.pts;
  if (drawing.shift || drawing.straight) {
    pts.length = 1;
    pts.push([p.x, p.y]);
  } else {
    const last = pts[pts.length - 1];
    if (Math.hypot(p.x - last[0], p.y - last[1]) <= 0.3) return;
    pts.push([p.x, p.y]);
    audio.draw();
  }
  previewDirty = true;
}

// Runs every frame while drawing. Near an edge the mountain scrolls under a still
// finger, faster the closer you get, so one stroke can run from start to finish.
function updateDrawing(dt) {
  const d = drawing;
  const W = innerWidth, H = innerHeight;
  const zone = touchMode
    ? { x: clamp(W * 0.22, 60, 130), t: clamp(H * 0.14, 52, 120), b: clamp(H * 0.17, 60, 170) }
    : { x: 70, t: 110, b: 130 };
  // an edge only pulls once you've left it or pushed towards it, so a stroke can start there
  const pull = (key, depth, towards) => {
    if (depth <= 0 || towards > 22) d.armed[key] = true;
    return d.armed[key] ? clamp(depth, 0, 1) ** 1.4 : 0;
  };
  const right = pull('r', (d.x - (W - zone.x)) / zone.x, d.x - d.x0);
  const left = pull('l', (zone.x - d.x) / zone.x, d.x0 - d.x);
  const up = pull('u', (zone.t - d.y) / zone.t, d.y0 - d.y);
  const down = pull('d', (d.y - (H - zone.b)) / zone.b, d.y - d.y0);
  const k = metresPerPixel(editCam.dist);
  const p = screenToWorld(d.x, d.y);
  if (!p) return;
  let vx = (right - left) * Math.min(44, W * k * 0.85);
  let vy = (up - down) * Math.min(34, H * k * 0.6);
  const togo = course.finish.x - p.x;
  if (vx > 0) {
    // past the arch there's nothing left to draw
    if (togo < 0) vx *= clamp(1 + togo / 8, 0, 1);
    // drift downhill with the mountain so holding still follows its slope,
    // and bend towards the finish over the last stretch
    const slope = togo > 0 && togo < 70
      ? clamp((course.finish.y - p.y) / Math.max(togo, 2), -1.2, 0.5)
      : (course.baseAt(p.x + 12) - course.baseAt(p.x - 12)) / 24;
    vy += slope * vx;
  }
  if (vx || vy) {
    editCam.cx = clamp(editCam.cx + vx * dt, course.X0, course.X1);
    editCam.cy += vy * dt;
    d.scrolled = true;
    extendStroke();
    const label = togo > 1 ? `<b>${Math.round(togo)} m</b> to the finish` : '<b>At the finish</b>';
    if (d.label !== label) $('hint').innerHTML = d.label = label;
    if (touchMode && d.pts.length > 8 && Math.hypot(togo, course.finish.y - p.y) < snapPx() * k) {
      endPointer();
      buzz([15, 40, 30]);
      audio.star();
      toast('Connected to the finish. Ready to ride.');
    }
    return;
  }
  // rest at the end of a nearly straight stroke to make it ruler-straight (touch has no Shift)
  if (!touchMode || d.straight || d.scrolled) return;
  if (Math.hypot(d.x - d.hx, d.y - d.hy) > 5) { d.hx = d.x; d.hy = d.y; d.held = 0; return; }
  d.held += dt;
  if (d.held < 0.45 || Math.hypot(d.x - d.x0, d.y - d.y0) < 50) return;
  d.held = 0;
  const [ax, ay] = d.pts[0];
  const len = Math.hypot(p.x - ax, p.y - ay);
  const bow = Math.max(...d.pts.map(([x, y]) => Math.abs((x - ax) * (p.y - ay) - (y - ay) * (p.x - ax)) / len));
  if (bow > len * 0.1) return;
  d.straight = true;
  buzz(12);
  audio.click();
  extendStroke();
}

function endPointer() {
  panning = null;
  if (erasing && touchMode) $('eraser-cursor').style.display = 'none';
  document.body.classList.remove('drawing');
  canvas.style.cursor = spaceDown ? 'grab' : mode === 'play' ? 'grab' : tool === 'eraser' ? 'none' : 'crosshair';
  erasing = null;
  if (!drawing) return;
  const d = drawing;
  drawing = null;
  if (d.pts.length > 1) {
    const last = d.pts[d.pts.length - 1];
    d.pts[d.pts.length - 1] = snapStart({ x: last[0], y: last[1] });
  }
  lines.setPreview(null, []);
  setPreviewCap(null, []);
  let len = 0;
  for (let i = 1; i < d.pts.length; i++) len += Math.hypot(d.pts[i][0] - d.pts[i - 1][0], d.pts[i][1] - d.pts[i - 1][1]);
  if (len < 0.8) { updateHint(); return; }
  const pts = d.pts.length === 2 ? resampleStraight(d.pts) : d.pts;
  const before = routeSnapshot();
  const st = lines.addStroke(d.type, pts, { raw: d.pts.length === 2 });
  if (!st) { updateHint(); return; }
  history.push(before);
  rebuildCaps();
  save();
  audio.tone(660, 0.08, 'triangle', 0.06);
  updateHint();
}
function resampleStraight([a, b]) {
  const n = Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.6));
  const out = [];
  for (let i = 0; i <= n; i++) out.push([lerp(a[0], b[0], i / n), lerp(a[1], b[1], i / n)]);
  return out;
}
function releasePointer(e) {
  // a quick tap (not an orbit drag) during a race picks who to watch
  if (panning && panning.id === e.pointerId && mode === 'play' && !panning.pan && touches.size < 2
    && Math.hypot(e.clientX - panning.x, e.clientY - panning.y) < 8 && e.timeStamp - panning.t0 < 350) watchAt(e.clientX, e.clientY);
  touches.delete(e.pointerId);
  if (touches.size < 2) pinch = null;
  const active = drawing || erasing || panning;
  if (active && active.id !== e.pointerId) return; // some other finger lifted
  endPointer();
}
canvas.addEventListener('pointerup', releasePointer);
canvas.addEventListener('pointercancel', releasePointer);
// iOS only lets sound start from a completed tap, and suspends it in the background
addEventListener('pointerup', () => { if (audio.ctx) audio.init(); });
// stop Safari zooming the page itself when a pinch lands on the controls
addEventListener('gesturestart', (e) => e.preventDefault());

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const zoomGesture = e.ctrlKey || e.metaKey || (e.deltaMode === 1) || (Math.abs(e.deltaY) >= 50 && e.deltaX === 0 && Number.isInteger(e.deltaY) && !e.shiftKey);
  if (mode === 'play') {
    if (zoomGesture || Math.abs(e.deltaY) > Math.abs(e.deltaX)) playZoom = clamp(playZoom * Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), 0.35, 2.6);
    return;
  }
  if (zoomGesture) {
    const before = screenToWorldTarget(e.clientX, e.clientY);
    editCam.dist = clamp(editCam.dist * Math.exp(e.deltaY * (e.ctrlKey ? 0.012 : 0.0018)), 14, 1800);
    const after = screenToWorldTarget(e.clientX, e.clientY);
    if (before && after) { editCam.cx += before.x - after.x; editCam.cy += before.y - after.y; }
  } else {
    const k = editCam.dist * 0.0016;
    const dx = e.shiftKey ? e.deltaY : e.deltaX;
    const dy = e.shiftKey ? 0 : e.deltaY;
    editCam.cx += dx * k;
    editCam.cy -= dy * k;
  }
  editCam.cx = clamp(editCam.cx, course.X0, course.X1);
}, { passive: false });

// Two fingers: pan and zoom together. The spot between your fingers stays between them.
function pinchState() {
  const [a, b] = [...touches.values()];
  return { d: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
function startPinch() {
  // A second finger straight away means "pinch", so drop the accidental mark.
  // Later on it's a stray touch, so keep what's been drawn.
  const early = (g) => performance.now() - g.t0 < 250;
  if (drawing && (early(drawing) || Math.hypot(drawing.x - drawing.x0, drawing.y - drawing.y0) < 30)) {
    drawing = null;
    setPreviewCap(null, []);
    lines.setPreview(null, []);
    updateHint();
  }
  if (erasing?.changed && (early(erasing) || !erasing.moved)) undo();
  endPointer();
  const s = pinchState();
  const k = metresPerPixel(editCam.dist);
  pinch = {
    ...s, dist: editCam.dist, zoom: playZoom, ox: orbit.x, oy: orbit.y,
    wx: editCam.cx + (s.x - innerWidth / 2) * k, wy: editCam.cy - (s.y - innerHeight / 2) * k,
  };
}
function movePinch() {
  const s = pinchState();
  if (mode === 'play') {
    playZoom = clamp(pinch.zoom * (pinch.d / s.d), 0.35, 2.6);
    orbit.x = pinch.ox - (s.x - pinch.x) * playZoom * 0.09;
    orbit.y = pinch.oy + (s.y - pinch.y) * playZoom * 0.09;
    return;
  }
  editCam.dist = clamp(pinch.dist * (pinch.d / s.d), 14, 1800);
  const k = metresPerPixel(editCam.dist);
  editCam.cx = clamp(pinch.wx - (s.x - innerWidth / 2) * k, course.X0, course.X1);
  editCam.cy = pinch.wy + (s.y - innerHeight / 2) * k;
}

function undo() {
  const h = history.pop();
  if (!h) return;
  lines.load(h);
  rebuildCaps();
  save();
  audio.click();
  updateHint();
}

function toast(msg, action, run, ms) {
  const t = $('toast');
  t.textContent = msg;
  if (action) {
    const b = document.createElement('button');
    b.textContent = action;
    b.onclick = () => { t.classList.remove('show'); run(); };
    t.appendChild(b);
  }
  t.classList.toggle('actionable', !!action);
  t.classList.add('show');
  clearTimeout(toast.h);
  toast.h = setTimeout(() => t.classList.remove('show'), ms || (action ? 6000 : 1900));
}

addEventListener('keydown', (e) => {
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || e.target.isContentEditable) return;
  const k = e.key.toLowerCase();
  if ((e.metaKey || e.ctrlKey) && k === 'z') { e.preventDefault(); if (mode === 'edit') undo(); return; }
  if (e.metaKey || e.ctrlKey) return;
  if (k === ' ') {
    e.preventDefault();
    spaceDown = true;
    canvas.style.cursor = panning ? 'grabbing' : 'grab';
    return;
  }
  if (replay && (k === 'enter' || k === 'escape' || k === ' ')) { e.preventDefault(); skipReplay(); return; }
  if (k === 'enter' && !e.repeat && $('help').classList.contains('hidden')) {
    e.preventDefault(); togglePlay(); return;
  }
  if (k === 'escape') { if (!$('help').classList.contains('hidden')) closeHelp(); else if (mode === 'play') togglePlay(); return; }
  if (k === 'c' && mode === 'play') { cycleCam(); return; }
  if (k === 'b' && mode === 'play') { const f = focusRider(); if (f && race.back(f)) onBack(f); return; }
  if (k === 't') { toggleSlow(); return; }
  if (k === 'm') { toggleMute(); return; }
  if (k === 'n') { newMountain(); return; }
  if (k === 'd') { goDaily(); return; }
  if (k === '?' || k === 'h') { toggleHelp(); return; }
  if (k === 'r' && mode === 'play') { setMode('play'); return; }
  if (mode === 'play' && run.active && !race.canPick && ['arrowleft', 'arrowright', 'arrowup'].includes(k)) {
    e.preventDefault();
    if (k === 'arrowup') { if (watched) watch(null); } else cycleWatch(k === 'arrowright' ? 1 : -1);
    return;
  }
  if (mode !== 'edit') return;
  if (k === 'f') { frameRoute(); return; }
  const i = ['1', '2', '3', '4', '5'].indexOf(k);
  if (i >= 0) setTool(TOOLS[i]);
  if (k === 'e') setTool('eraser');
  if (k === 'p') toggleChutes();
  if (k === 'v') toggleEvents();
  if (k === '=' || k === '+') editCam.dist = clamp(editCam.dist / 1.25, 14, 320);
  if (k === '-' || k === '_') editCam.dist = clamp(editCam.dist * 1.25, 14, 1800);
  if (k === 'arrowright') editCam.cx += editCam.dist * 0.15;
  if (k === 'arrowleft') editCam.cx -= editCam.dist * 0.15;
  if (k === 'arrowup') editCam.cy += editCam.dist * 0.1;
  if (k === 'arrowdown') editCam.cy -= editCam.dist * 0.1;
  if (k === 'home') frameStart();
});
addEventListener('keyup', (e) => {
  if (e.code !== 'Space') return;
  e.preventDefault();
  spaceDown = false;
  canvas.style.cursor = panning ? 'grabbing' : mode === 'play' ? 'grab' : tool === 'eraser' ? 'none' : 'crosshair';
});
addEventListener('blur', () => { spaceDown = false; endPointer(); touches.clear(); pinch = null; });

function cycleCam() {
  camMode = (camMode + 1) % camModes.length;
  playZoom = 1;
  Object.assign(orbit, { yaw: 0, pitch: 0, x: 0, y: 0 });
  $('cam-label').textContent = camModes[camMode];
  audio.click();
}
function toggleSlow() {
  slowmo = !slowmo;
  $('btn-slow').classList.toggle('on', slowmo);
  $('btn-slow').setAttribute('aria-pressed', String(slowmo));
  audio.click();
}
// Soft landings: riders who drop a long way open a parachute instead of wiping out
function setChutes(on) {
  sim.parachutes = on;
  $('btn-chute').classList.toggle('on', on);
  $('btn-chute').setAttribute('aria-pressed', String(on));
  localStorage.setItem('sledline:parachutes', on ? '1' : '');
}
function toggleChutes() {
  setChutes(!sim.parachutes);
  audio.click();
  toast(sim.parachutes ? 'Soft landings on. Riders open a parachute on long falls.' : 'Soft landings off.');
}
// Random events: off by default so test rides stay predictable while you build
function setEvents(on) {
  sim.events.enabled = on;
  $('btn-events').classList.toggle('on', on);
  $('btn-events').setAttribute('aria-pressed', String(on));
  localStorage.setItem('sledline:events', on ? '1' : '');
}
function toggleEvents() {
  setEvents(!sim.events.enabled);
  audio.click();
  toast(sim.events.enabled ? 'Random events on. Watch out for avalanches, an evil snowman and snowstorms.' : 'Random events off.');
}
function toggleMute() {
  audio.init();
  audio.setMuted(!audio.muted);
  $('btn-sound').classList.toggle('muted', audio.muted);
  $('btn-sound').setAttribute('aria-label', audio.muted ? 'Unmute sound' : 'Mute sound');
  localStorage.setItem('sledline:muted', audio.muted ? '1' : '');
}
// ---------------------------------------------------------------------------
// Daily mountain and sharing
// ---------------------------------------------------------------------------
const isDaily = () => seed === dailySeed(dateKey());
const baseUrl = () => location.origin + location.pathname;
function goDaily() {
  audio.init();
  if (isDaily()) { toast(`This is today's mountain, Daily #${dailyNumber(dateKey())}.`); return; }
  const previous = lines.strokes.length ? seed : 0;
  loadMountain(dailySeed(dateKey()));
  const msg = `Daily #${dailyNumber(dateKey())}: ${mountainName(seed)}. Same mountain for everyone today.`;
  if (previous) toast(msg, 'Go back', () => loadMountain(previous));
  else toast(msg);
}
async function shareResult() {
  audio.click();
  const n = sim.riders.length;
  let text;
  if (isDaily()) {
    const key = dateKey();
    const pick = race.pickRider;
    text = dailyText({
      number: dailyNumber(key), finished: run.finished, crashed: run.crashes, total: n,
      stars: run.stars, starTotal: stars.length, pickPlace: pick && pick.finished ? race.order.indexOf(pick) + 1 : 0,
      score: run.share.score, streak: run.share.streak, url: `${baseUrl()}#d=${key}`,
    });
  } else {
    const code = await encodeRoute({ seed, score: run.share.score, strokes: lines.serialize() });
    text = challengeText({ mountain: mountainName(seed), score: run.share.score, url: `${baseUrl()}#r=${code}` });
  }
  try {
    if (navigator.share && touchMode) { await navigator.share({ text }); return; }
    await navigator.clipboard.writeText(text);
    toast(isDaily() ? 'Result copied. Paste it in a chat.' : 'Challenge link copied. Send it to a friend.');
  } catch (err) {
    if (err?.name !== 'AbortError') toast('Could not share from this browser.');
  }
}
// #d=2026-12-21 opens that day's mountain; #r=… opens someone's route to beat
async function openLink() {
  const h = location.hash.slice(1);
  const [k, v] = [h.slice(0, 2), h.slice(2)];
  if (k !== 'd=' && k !== 'r=') return;
  window.history.replaceState(null, '', location.pathname + location.search);
  if (k === 'd=') {
    if (!/^\d{4}-\d\d-\d\d$/.test(v)) return;
    loadMountain(dailySeed(v));
    toast(v === dateKey() ? `Daily #${dailyNumber(v)}: ${mountainName(seed)}` : `Daily #${dailyNumber(v)} from ${v}: ${mountainName(seed)}`);
    return;
  }
  let route;
  try { route = await decodeRoute(v); } catch (err) {
    toast(err.message === 'browser too old' ? 'This browser can’t open route links. Try updating it.' : 'That route link looks broken.');
    return;
  }
  loadMountain(route.seed);
  const mine = routeSnapshot();
  ghost = { score: route.score, strokes: route.strokes };
  localStorage.setItem('sledline:challenge:' + seed, JSON.stringify(ghost));
  lines.load(route.strokes);
  if (mine.length) history.push(mine);
  rebuildCaps();
  save();
  frameRoute();
  updateHint();
  const msg = `Their route on ${mountainName(seed)}. Score to beat: ${route.score.toLocaleString('en')}. Ride it, then try to do better.`;
  if (mine.length) toast(msg, 'Use my route', undo);
  else toast(msg);
}
addEventListener('hashchange', openLink);

function newMountain() {
  audio.init();
  const previous = lines.strokes.length ? seed : 0;
  loadMountain(1 + Math.floor(Math.random() * 99999));
  const welcome = `Welcome to ${mountainName(seed)}!`;
  if (previous) toast(welcome, 'Go back', () => loadMountain(previous)); // easy to hit by mistake, and your route is on the old one
  else toast(welcome);
}
function toggleHelp() { $('help').classList.toggle('hidden'); }
function closeHelp() { $('help').classList.add('hidden'); localStorage.setItem('sledline:seenHelp', '1'); audio.init(); }

$('btn-play').onclick = togglePlay;
$('btn-undo').onclick = undo;
$('btn-clear').onclick = () => {
  if (!lines.strokes.length) return;
  history.push(routeSnapshot());
  lines.clear();
  rebuildCaps();
  save();
  toast('Route cleared.', 'Undo', undo);
  updateHint();
};
$('btn-fit').onclick = frameRoute;
$('btn-new').onclick = newMountain;
$('btn-daily').onclick = goDaily;
$('res-share').onclick = shareResult;
$('res-replay').onclick = startReplay;
$('replay-skip').onclick = skipReplay;
// rename your pick from the results card; the record stays with the rider
$('res-podium').addEventListener('click', (e) => {
  const btn = e.target.closest('.rename');
  if (!btn) return;
  const r = sim.riders[+btn.dataset.i];
  const input = document.createElement('input');
  input.className = 'rename-input';
  input.value = r.name;
  input.maxLength = 14;
  input.setAttribute('aria-label', `New name for ${r.name}`);
  btn.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const commit = (keep) => {
    if (done) return;
    done = true;
    const name = cleanName(input.value);
    if (keep && name && name !== r.name) {
      roster.names[r.i] = name;
      saveRoster();
      race.assign(roster.names);
      toast(`Rider ${r.i + 1} is now ${name}`);
    }
    $('res-podium').innerHTML = race.podiumHTML();
  };
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') commit(true); if (ev.key === 'Escape') { ev.stopPropagation(); commit(false); } });
  input.addEventListener('blur', () => commit(true));
});
$('btn-cam').onclick = cycleCam;
$('btn-slow').onclick = toggleSlow;
$('btn-chute').onclick = toggleChutes;
$('btn-events').onclick = toggleEvents;
setChutes(!!localStorage.getItem('sledline:parachutes'));
setEvents(!!localStorage.getItem('sledline:events'));
$('btn-sound').onclick = toggleMute;
$('btn-help').onclick = toggleHelp;
$('help-close').onclick = closeHelp;
$('res-again').onclick = () => { audio.init(); setMode('play'); };
$('res-edit').onclick = () => setMode('edit');
const setRiders = (n) => {
  riderCount = clamp(n, 1, 80);
  $('r-count').textContent = riderCount;
  localStorage.setItem('sledline:riders', String(riderCount));
  sim.setCount(riderCount, ROSTER_SEED);
  race.assign(roster.names);
  audio.click();
};
$('r-minus').onclick = () => setRiders(riderCount - (riderCount > 10 ? 5 : 1));
$('r-plus').onclick = () => setRiders(riderCount + (riderCount >= 10 ? 5 : 1));
$('r-count').textContent = riderCount;
if (localStorage.getItem('sledline:muted')) {
  audio.muted = true;
  $('btn-sound').classList.add('muted');
  $('btn-sound').setAttribute('aria-label', 'Unmute sound');
}

// ---------------------------------------------------------------------------
// Resize & loop
// ---------------------------------------------------------------------------
let portrait = innerWidth < innerHeight;
function resize() {
  const w = innerWidth, h = innerHeight;
  if (course && portrait !== w < h) {
    portrait = w < h;
    endPointer();
    frameRoute();
  }
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  post.setSize(w, h, DPR);
  const px = (h * DPR * 0.5) / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  fx.material.uniforms.uScale.value = px;
  glow.material.uniforms.uScale.value = px;
  snowfall.material.uniforms.uScale.value = px * 0.006;
}
addEventListener('resize', resize);

loadMountain(params.has('daily') ? dailySeed(dateKey()) : seed);
openLink();
setTool('static');
resize();
if (!localStorage.getItem('sledline:seenHelp') && !params.has('capture')) $('help').classList.remove('hidden');

const clock = new THREE.Clock();
let t = 0;
let frame = 0;
const STEP = 1 / 60;

function setQuality(q) {
  quality = q;
  DPR = Math.min(window.devicePixelRatio || 1, QUALITY[q].dpr);
  renderer.setPixelRatio(DPR);
  post.ao.enabled = QUALITY[q].ao;
  if (sun.shadow.mapSize.x !== QUALITY[q].shadow) {
    sun.shadow.mapSize.setScalar(QUALITY[q].shadow);
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
  }
  resize();
}
function watchFrameRate(dt) {
  if (!COARSE || mode !== 'play' || dt > 0.25 || quality >= QUALITY.length - 1) return;
  if (settle > 0) { settle -= dt; return; }
  slowFrames = clamp(slowFrames + (dt > 0.024 ? dt : -dt), 0, 5);
  if (slowFrames > 1) { slowFrames = 0; settle = 0.5; setQuality(quality + 1); }
}

function tick() {
  const raw = clock.getDelta();
  watchFrameRate(raw);
  const rdt = Math.min(raw, 0.1);
  t += rdt;
  frame++;
  if (drawing) updateDrawing(rdt);
  if (mode === 'edit') updateCapScale();
  if (previewDirty && drawing) {
    previewDirty = false;
    if (lines.group.visible) lines.setPreview(drawing.type, drawing.pts);
    setPreviewCap(drawing.type, drawing.pts);
  }
  if (mode === 'play') {
    const go = race.update(rdt, t, course.finishX);
    if (run.pulse > 0) run.pulse -= rdt;
    const ts = replay ? 0.4 : run.pulse > 0 ? 0.22 : slowmo ? 0.3 : 1;
    if (replay) stepReplay(rdt);
    else {
      if (go && !run.resultsShown) acc += rdt * ts;
      let n = 0;
      while (acc >= STEP && n < 6) {
        sim.step(STEP);
        acc -= STEP;
        n++;
        run.time += STEP;
      }
    }
    if (camMode === DIRECTOR && !replay) director.update(rdt, run.time, () => race.ranking(), race.backed);
    commentate(rdt);
    riderFx(rdt * ts);
    if (frame % 3 === 0) painter.texture.needsUpdate = true;
    if (!run.resultsShown) {
      if (sim.allDone || run.time > 95) {
        run.endTimer += rdt;
        if (run.endTimer > 1.2) showResults();
      }
    }
  } else {
    audio.ambience(0, 0, 0);
  }
  for (const r of sim.riders) r.syncModel(t, rdt);
  fx.update(rdt * (slowmo && mode === 'play' ? 0.3 : 1));
  glow.update(rdt * (slowmo && mode === 'play' ? 0.3 : 1));
  updateStars(t, rdt);
  lines.update(t);
  courseScene.crowd.update(t, rdt);
  const pen = courseScene.flags.userData.pennants;
  if (pen) pen.material.emissiveIntensity = 0;
  updateCamera(rdt);
  updateRoutePins();
  const storm = mode === 'play' ? sim.events.stormLevel : 0;
  snowfall.update(rdt, t, mode === 'play' ? focus : camLook, storm);
  if (storm > 0) { scene.fog.near *= 1 - storm * 0.85; scene.fog.far *= 1 - storm * 0.72; }
  if (mode === 'play' && !replay?.ff) eventView.update(sim.events, t, rdt, (x, y, z, n) => snowBurst({ x, y, z }, n, 3, 0.7));
  else if (mode !== 'play') eventView.hide();
  updatePopups(rdt);
  updateHud();
  post.composer.render(rdt);
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// test hooks
window.__sledline = { sim, race, focusRider, get watched() { return watched; }, lines, camera, get course() { return course; }, get world() { return world; }, setMode, loadMountain, rebuildCaps, save, run, get camMode() { return camMode; }, set camMode(v) { camMode = v; }, editCam, get playZoom() { return playZoom; }, set playZoom(v) { playZoom = v; }, get quality() { return quality; }, setQuality, post, renderer, sun, painter: () => painter };
