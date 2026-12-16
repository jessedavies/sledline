export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x, y, s) {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);

export function makeNoise(seed) {
  const s = seed | 0;
  function n2(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = fade(xf), v = fade(yf);
    const a = hash2(xi, yi, s), b = hash2(xi + 1, yi, s);
    const c = hash2(xi, yi + 1, s), d = hash2(xi + 1, yi + 1, s);
    return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
  }
  function n1(x) {
    return n2(x, 17.31);
  }
  function fbm(x, y, oct = 4) {
    let f = 1, a = 1, sum = 0, norm = 0;
    for (let i = 0; i < oct; i++) {
      sum += a * n2(x * f + i * 31.7, y * f - i * 11.3);
      norm += a;
      f *= 2.03;
      a *= 0.5;
    }
    return sum / norm;
  }
  return { n1, n2, fbm };
}

export const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;

const A = ['Frost', 'Powder', 'Pine', 'Ice', 'Snow', 'Cocoa', 'Mitten', 'Yeti', 'Glacier', 'Blizzard', 'Toboggan', 'Marshmallow', 'Sleigh', 'Avalanche', 'Comet'];
const B = ['beard', 'peak', 'horn', 'top', 'ridge', 'crest', 'fall', 'drift', 'bottom', 'run', 'spire', 'hollow'];
export function mountainName(seed) {
  const r = mulberry32(seed * 7 + 3);
  return 'Mt. ' + A[Math.floor(r() * A.length)] + B[Math.floor(r() * B.length)];
}
