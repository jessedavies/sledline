// Presentation that chases the interesting part of a race: an auto-director camera, a
// one-line commentary ticker, the gap to the rider ahead, and the race's best moment for
// the replay. Closeness is what people enjoy watching, so everything here looks for it.

const racing = (r) => r.state === 'riding' && !r.finished;
const pos = (r) => (r.state === 'crashed' ? r.person.p : r.sled.p);

// --- gap readout -----------------------------------------------------------------
// seconds between a rider and the one ahead, from distance and the chaser's speed
export function gapSeconds(chaser, ahead) {
  const dx = Math.max(0, ahead.sled.p.x - chaser.sled.p.x);
  return dx / Math.max(3, chaser.sled.v.x);
}
export const fmtGap = (s) => (s < 10 ? s.toFixed(1) : Math.round(s)) + 's';

// --- best moment, for the replay ------------------------------------------------------
// moments: [{ t0, t1, score, label, rider }]; ties go to the later one (the ending)
export function bestMoment(moments) {
  let best = null;
  for (const m of moments) if (!best || m.score >= best.score) best = m;
  return best;
}

// --- auto-director ----------------------------------------------------------------
// Every half second it scores what's worth watching and cuts when something clearly
// better turns up, holding each shot for a couple of seconds.
export const FRAME = { wide: 0, chase: 1, side: 2 };
export class Director {
  constructor() { this.reset(); }
  reset() { this.shot = null; this.hold = 0; this.clock = 0; this.recent = []; this.place = new Map(); }

  // something happened that might be worth cutting to
  note(type, r, a, t) {
    this.recent.push({ type, r, a, t });
    if (this.recent.length > 40) this.recent.shift();
  }

  update(dt, t, rankFn, backed) {
    this.hold -= dt;
    this.clock -= dt;
    if (this.shot && this.clock > 0) return this.shot;
    this.clock = 0.5;
    const rank = rankFn();
    const live = rank.filter(racing);
    const cands = [];
    const lead = live[0];
    if (lead) {
      const second = live[1];
      const close = second && lead.sled.p.x - second.sled.p.x < 2.5;
      cands.push({ rider: lead, frame: close ? FRAME.chase : FRAME.wide, score: close ? 2.2 : 1, why: close ? 'battle' : 'lead' });
    }
    if (backed && racing(backed)) {
      const i = rank.indexOf(backed), was = this.place.get(backed) ?? i;
      cands.push({ rider: backed, frame: FRAME.chase, score: i < was ? 2.6 : 1.3, why: 'pick' });
    }
    this.place = new Map(rank.map((r, i) => [r, i]));
    // a long jump in progress
    // (wide, not side: the side camera can end up inside the valley walls)
    for (const r of live) if (!r.sled.ground && r.air > 0.9) cands.push({ rider: r, frame: FRAME.wide, score: 2 + r.air, why: 'air' });
    // a pile-up: two or more wipeouts in the last second and a half
    const crashes = this.recent.filter((e) => e.type === 'crash' && !e.r.finished && t - e.t < 1.5);
    if (crashes.length >= 2) cands.push({ rider: crashes[crashes.length - 1].r, frame: FRAME.wide, score: 2 + crashes.length * 0.6, why: 'pileup' });
    let best = null;
    for (const c of cands) if (!best || c.score > best.score) best = c;
    if (!best) return this.shot;
    const cur = this.shot;
    const stale = !cur || (cur.why !== 'pileup' && !racing(cur.rider)) || this.hold <= 0;
    if (stale || best.score > cur.score + 0.6) {
      if (!cur || best.rider !== cur.rider || best.frame !== cur.frame) this.hold = 2.5;
      this.shot = best;
    } else if (cur.rider === best.rider) cur.score = best.score;
    return this.shot;
  }

  // where the camera should look
  target() { return this.shot ? pos(this.shot.rider) : null; }
}

// --- commentary ticker -------------------------------------------------------------
// One line at a time. A new line replaces the current one only if it matters more or
// the current one has had its moment.
export class Ticker {
  constructor(el) { this.el = el; this.until = 0; this.prio = 0; this.now = 0; }
  say(text, prio = 1, hold = 2.6) {
    if (this.now < this.until && prio < this.prio) return false;
    if (this.now < this.until - hold + 1.2 && prio <= this.prio) return false;
    this.prio = prio;
    this.until = this.now + hold;
    if (this.el) {
      this.el.textContent = text;
      this.el.classList.remove('in');
      void this.el.offsetWidth;
      this.el.classList.add('in', 'show');
    }
    return true;
  }
  update(dt) {
    this.now += dt;
    if (this.el && this.now >= this.until) this.el.classList.remove('show');
  }
  clear() { this.until = 0; this.prio = 0; this.el?.classList.remove('show'); }
}
