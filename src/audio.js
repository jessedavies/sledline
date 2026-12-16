// Tiny procedural sound engine (WebAudio, no assets)
export class Audio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.last = {};
  }
  init() {
    if (this.ctx) { if (this.ctx.state !== 'running') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.7;
    const comp = ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(ctx.destination);
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let b = 0;
    for (let i = 0; i < len; i++) { b = 0.97 * b + 0.03 * (Math.random() * 2 - 1); d[i] = b * 6 + (Math.random() * 2 - 1) * 0.15; }
    this.noise = buf;
    // continuous slide + wind beds
    this.slide = this.bed(900, 0.9);
    this.wind = this.bed(400, 0.5);
    this.windHi = this.bed(2600, 2.5);
  }
  bed(freq, q) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise; src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); g.gain.value = 0;
    src.connect(f).connect(g).connect(this.master);
    src.start();
    return { f, g };
  }
  setMuted(m) {
    this.muted = m;
    if (this.master) this.master.gain.setTargetAtTime(m ? 0 : 0.7, this.ctx.currentTime, 0.05);
  }
  ambience(slide, air, speed) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.slide.g.gain.setTargetAtTime(Math.min(0.5, slide * 0.05), t, 0.08);
    this.slide.f.frequency.setTargetAtTime(500 + speed * 40, t, 0.1);
    this.wind.g.gain.setTargetAtTime(0.05 + Math.min(0.25, air * 0.04), t, 0.2);
    this.windHi.g.gain.setTargetAtTime(Math.min(0.12, speed * 0.004), t, 0.2);
  }
  throttle(key, ms) {
    const now = performance.now();
    if (this.last[key] && now - this.last[key] < ms) return false;
    this.last[key] = now;
    return true;
  }
  tone(freq, dur, type = 'sine', vol = 0.2, slide = 0, delay = 0) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq * slide), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t); o.stop(t + dur + 0.05);
  }
  burst(freq, dur, vol = 0.3, q = 1) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const s = ctx.createBufferSource();
    s.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g).connect(this.master);
    s.start(t, Math.random()); s.stop(t + dur + 0.05);
  }
  land(i) { if (this.throttle('land', 60)) { this.burst(300, 0.25, Math.min(0.6, 0.1 + i * 0.03), 0.8); this.tone(90, 0.18, 'sine', Math.min(0.4, i * 0.03), 0.5); } }
  star() { [880, 1175, 1568, 2093].forEach((f, k) => this.tone(f, 0.35, 'triangle', 0.13, 1, k * 0.06)); }
  boost() { if (this.throttle('boost', 250)) this.tone(220, 0.35, 'sawtooth', 0.06, 3); }
  bounce() { if (this.throttle('bounce', 90)) this.tone(180, 0.3, 'sine', 0.25, 2.6); }
  crash() { if (this.throttle('crash', 80)) { this.burst(200, 0.4, 0.5, 0.6); this.tone(330, 0.25, 'square', 0.05, 0.5); } }
  bump() { if (this.throttle('bump', 80)) this.burst(700, 0.08, 0.15, 2); }
  grind() { if (this.throttle('grind', 70)) this.burst(3800, 0.09, 0.06, 6); }
  flip() { [523, 659, 784].forEach((f, k) => this.tone(f, 0.25, 'square', 0.05, 1, k * 0.05)); }
  finish() { if (this.throttle('finish', 120)) { this.tone(1046, 0.6, 'triangle', 0.1); this.tone(1318, 0.6, 'triangle', 0.08, 1, 0.08); } }
  cheer() { this.burst(1200, 1.6, 0.25, 0.5); this.burst(2400, 1.2, 0.12, 0.7); }
  click() { this.tone(1400, 0.05, 'triangle', 0.05); }
  draw() { if (this.throttle('draw', 45)) this.burst(4200, 0.04, 0.03, 3); }
}
