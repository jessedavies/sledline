// Sharing without a server: a mountain is just a seed, so a link only has to carry the
// seed, the drawn lines and the score to beat. Lines are packed as 10 cm steps between
// points (most fit in one byte), deflated when the browser can, then base64url'd.

const TYPES = ['static', 'boost', 'antigrav', 'bounce'];
const VERSION = 1;
const DEFLATED = 1;

// --- daily mountain ---------------------------------------------------------
const FIRST_DAILY = Date.UTC(2026, 11, 21); // Daily #1

export function dateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function dailySeed(key) {
  let h = 2166136261;
  for (const c of 'sledline-daily-' + key) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return 1 + ((h >>> 0) % 99999);
}
export function dailyNumber(key) {
  const [y, m, d] = key.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - FIRST_DAILY) / 86400000) + 1;
}
// days in a row ending today; a missed day starts again at 1
export function nextStreak(prev, today) {
  if (!prev) return { last: today, count: 1 };
  if (prev.last === today) return prev;
  const gap = dailyNumber(today) - dailyNumber(prev.last);
  return { last: today, count: gap === 1 ? prev.count + 1 : 1 };
}

// --- route packing ------------------------------------------------------------
function writer() {
  const out = [];
  const uint = (n) => { n = Math.max(0, Math.round(n)); while (n > 127) { out.push((n & 127) | 128); n = Math.floor(n / 128); } out.push(n); };
  const int = (n) => uint(n >= 0 ? n * 2 : -n * 2 - 1);
  return { out, uint, int, byte: (b) => out.push(b & 255) };
}
function reader(bytes) {
  let i = 0;
  const uint = () => {
    let n = 0, mul = 1, b;
    do {
      if (i >= bytes.length) throw new Error('short');
      b = bytes[i++];
      n += (b & 127) * mul;
      mul *= 128;
    } while (b & 128);
    return n;
  };
  const int = () => { const u = uint(); return u % 2 ? -(u + 1) / 2 : u / 2; };
  return { uint, int, byte: () => { if (i >= bytes.length) throw new Error('short'); return bytes[i++]; }, done: () => i >= bytes.length };
}

export function packRoute({ seed, score = 0, strokes }) {
  const w = writer();
  w.uint(seed);
  w.uint(Math.max(0, score));
  const kept = strokes.filter((s) => TYPES.includes(s.type) && s.pts.length > 1);
  w.uint(kept.length);
  for (const s of kept) {
    w.byte(TYPES.indexOf(s.type));
    w.uint(s.pts.length);
    let px = 0, py = 0;
    for (const [x, y] of s.pts) {
      const qx = Math.round(x * 10), qy = Math.round(y * 10);
      w.int(qx - px);
      w.int(qy - py);
      px = qx; py = qy;
    }
  }
  return Uint8Array.from(w.out);
}

export function unpackRoute(bytes) {
  const r = reader(bytes);
  const seed = r.uint(), score = r.uint(), n = r.uint();
  if (!seed || n > 500) throw new Error('bad route');
  const strokes = [];
  for (let k = 0; k < n; k++) {
    const type = TYPES[r.byte()];
    const count = r.uint();
    if (!type || count > 20000) throw new Error('bad stroke');
    const pts = [];
    let x = 0, y = 0;
    for (let i = 0; i < count; i++) { x += r.int(); y += r.int(); pts.push([x / 10, y / 10]); }
    strokes.push({ type, pts });
  }
  return { seed, score, strokes };
}

async function pipe(bytes, Stream) {
  const s = new Blob([bytes]).stream().pipeThrough(new Stream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export async function encodeRoute(route) {
  let body = packRoute(route), flags = 0;
  if (typeof CompressionStream === 'function') {
    try {
      const z = await pipe(body, CompressionStream);
      if (z.length < body.length) { body = z; flags |= DEFLATED; }
    } catch { /* send it uncompressed */ }
  }
  return b64url(Uint8Array.from([VERSION, flags, ...body]));
}

export async function decodeRoute(text) {
  const bytes = unb64url(text);
  if (bytes[0] !== VERSION) throw new Error('newer link');
  let body = bytes.subarray(2);
  if (bytes[1] & DEFLATED) {
    if (typeof DecompressionStream !== 'function') throw new Error('browser too old');
    body = await pipe(body, DecompressionStream);
  }
  return unpackRoute(body);
}

// --- share text -------------------------------------------------------------------
// One square per tenth of the field: finished, wiped out, or still out on the hill.
export function fieldBar(finished, crashed, total) {
  const g = Math.round((finished / total) * 10);
  const r = Math.min(10 - g, Math.round((crashed / total) * 10));
  return '🟩'.repeat(g) + '🟥'.repeat(r) + '⬜'.repeat(10 - g - r);
}
const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');

export function dailyText({ number, finished, crashed, total, stars, starTotal, pickPlace, score, streak, url }) {
  const pick = pickPlace ? ` · 🎯 my pick ${ordinal(pickPlace)}` : '';
  return [
    `Sledline Daily #${number}`,
    `🛷 ${finished}/${total} down · ⭐ ${stars}/${starTotal}${pick}`,
    fieldBar(finished, crashed, total),
    `Score ${score.toLocaleString('en')}${streak > 1 ? ` · 🔥 ${streak} days` : ''}`,
    url,
  ].join('\n');
}

export function challengeText({ mountain, score, url }) {
  return `I scored ${score.toLocaleString('en')} on ${mountain} in Sledline. Can you beat my route?\n${url}`;
}
