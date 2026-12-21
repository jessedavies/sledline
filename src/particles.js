import * as THREE from 'three';

const VERT = /* glsl */ `
attribute float size;
attribute float alpha;
attribute vec3 tint;
varying float vAlpha;
varying vec3 vTint;
uniform float uScale;
void main() {
  vAlpha = alpha;
  vTint = tint;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = size * uScale / max(0.1, -mv.z);
  gl_Position = projectionMatrix * mv;
}`;
const FRAG = /* glsl */ `
varying float vAlpha;
varying vec3 vTint;
uniform float uSoft;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c) * 2.0;
  float a = smoothstep(1.0, uSoft, d) * vAlpha;
  if (a < 0.01) discard;
  gl_FragColor = vec4(vTint, a);
}`;

export class Particles {
  constructor(max, additive) {
    this.max = max;
    this.n = 0;
    this.p = new Float32Array(max * 3);
    this.v = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.size0 = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.grav = new Float32Array(max);
    const g = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.BufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage);
    this.aAlpha = new THREE.BufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage);
    this.aTint = new THREE.BufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.aPos);
    g.setAttribute('size', this.aSize);
    g.setAttribute('alpha', this.aAlpha);
    g.setAttribute('tint', this.aTint);
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { uScale: { value: 400 }, uSoft: { value: additive ? 0.0 : 0.35 } },
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(g, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }

  spawn(x, y, z, vx, vy, vz, life, size, color, drag = 1.5, grav = 6) {
    let i = this.n;
    if (i >= this.max) {
      i = Math.floor(Math.random() * this.max);
    } else this.n++;
    this.p[i * 3] = x; this.p[i * 3 + 1] = y; this.p[i * 3 + 2] = z;
    this.v[i * 3] = vx; this.v[i * 3 + 1] = vy; this.v[i * 3 + 2] = vz;
    this.life[i] = this.maxLife[i] = life;
    this.size0[i] = size;
    this.drag[i] = drag;
    this.grav[i] = grav;
    this.aTint.setXYZ(i, color.r, color.g, color.b);
  }

  update(dt) {
    let i = 0;
    while (i < this.n) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        const j = --this.n;
        if (i !== j) {
          for (let k = 0; k < 3; k++) {
            this.p[i * 3 + k] = this.p[j * 3 + k];
            this.v[i * 3 + k] = this.v[j * 3 + k];
          }
          this.life[i] = this.life[j];
          this.maxLife[i] = this.maxLife[j];
          this.size0[i] = this.size0[j];
          this.drag[i] = this.drag[j];
          this.grav[i] = this.grav[j];
          this.aTint.setXYZ(i, this.aTint.getX(j), this.aTint.getY(j), this.aTint.getZ(j));
        }
        continue;
      }
      const f = Math.exp(-this.drag[i] * dt);
      this.v[i * 3] *= f; this.v[i * 3 + 1] = this.v[i * 3 + 1] * f - this.grav[i] * dt; this.v[i * 3 + 2] *= f;
      this.p[i * 3] += this.v[i * 3] * dt;
      this.p[i * 3 + 1] += this.v[i * 3 + 1] * dt;
      this.p[i * 3 + 2] += this.v[i * 3 + 2] * dt;
      const t = this.life[i] / this.maxLife[i];
      this.aPos.setXYZ(i, this.p[i * 3], this.p[i * 3 + 1], this.p[i * 3 + 2]);
      this.aSize.setX(i, this.size0[i] * (1.6 - 0.6 * t));
      this.aAlpha.setX(i, Math.min(1, t * 2.2) * 0.9);
      i++;
    }
    this.points.geometry.setDrawRange(0, this.n);
    this.aPos.needsUpdate = this.aSize.needsUpdate = this.aAlpha.needsUpdate = this.aTint.needsUpdate = true;
  }

  clear() {
    this.n = 0;
    this.points.geometry.setDrawRange(0, 0);
  }
}

// Gentle ambient snowfall that follows the camera
export class Snowfall {
  constructor(count = 1800) {
    this.count = count;
    const pos = new Float32Array(count * 3);
    this.seed = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 120;
      pos[i * 3 + 1] = Math.random() * 60;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 120;
      this.seed[i] = Math.random();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const sizes = new Float32Array(count).map(() => 6 + Math.random() * 10);
    g.setAttribute('size', new THREE.BufferAttribute(sizes, 1));
    g.setAttribute('alpha', new THREE.BufferAttribute(new Float32Array(count).fill(0.85), 1));
    g.setAttribute('tint', new THREE.BufferAttribute(new Float32Array(count * 3).fill(1), 3));
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG,
      uniforms: { uScale: { value: 400 }, uSoft: { value: 0.2 } },
      transparent: true, depthWrite: false,
    });
    this.points = new THREE.Points(g, this.material);
    this.points.frustumCulled = false;
  }
  // storm: 0..1, heavier and sideways in a snowstorm
  update(dt, t, center, storm = 0) {
    const p = this.points.geometry.attributes.position;
    const fall = 1 + storm * 3, wind = storm * 16;
    for (let i = 0; i < this.count; i++) {
      let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const s = this.seed[i];
      y -= (1.2 + s * 1.4) * fall * dt;
      x += (Math.sin(t * 0.7 + s * 40) * 0.6 + 0.8 - wind) * dt;
      z += Math.cos(t * 0.5 + s * 30) * 0.5 * dt;
      // wrap around the camera target
      const dx = x - center.x, dz = z - center.z, dy = y - center.y;
      if (dx > 60) x -= 120; else if (dx < -60) x += 120;
      if (dz > 60) z -= 120; else if (dz < -60) z += 120;
      if (dy < -20) y += 60; else if (dy > 40) y -= 60;
      p.setXYZ(i, x, y, z);
    }
    p.needsUpdate = true;
  }
}
