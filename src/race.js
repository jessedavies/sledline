import * as THREE from 'three';
import { careerLine, formHTML, nickname } from './roster.js';
import { gapSeconds, fmtGap } from './broadcast.js';

const NAMES = [
  'Ottilie', 'Bjørn', 'Mika', 'Sven', 'Frida', 'Lars', 'Ingrid', 'Kai', 'Elsa', 'Tove', 'Rune', 'Astrid', 'Nils', 'Greta',
  'Hugo', 'Liv', 'Oskar', 'Saga', 'Leif', 'Maja', 'Emil', 'Wren', 'Juno', 'Felix', 'Pia', 'Otto', 'Noor', 'Theo', 'Ida',
  'Rafa', 'Yuki', 'Kenji', 'Zoe', 'Remy', 'Ines', 'Malo', 'Tess', 'Bodhi', 'Cleo', 'Arlo', 'Nell', 'Iggy', 'Vera', 'Dax',
  'Lumi', 'Pekka', 'Aino', 'Eero', 'Hilde', 'Ulla', 'Gus', 'Moss', 'Fern', 'Rio', 'Sol', 'Bea', 'Jory', 'Nico', 'Paz',
  'Skye', 'Tilly', 'Ozzy', 'Kit', 'Lou', 'Dag', 'Edda', 'Finn', 'Gil', 'Hana', 'Jens', 'Kari', 'Lena', 'Mats', 'Nora',
  'Pim', 'Quin', 'Ruth', 'Sami', 'Tor', 'Ulf', 'Viggo', 'Wilma',
];

const SMALL = matchMedia('(max-width: 700px), (max-height: 500px)');

const fmtTime = (s) => s.toFixed(2) + 's';
const SPARE_TIME = 8; // seconds to choose a backup once your pick is out

export class Race {
  constructor({ sim, scene, camera, audio }) {
    this.sim = sim;
    this.camera = camera;
    this.audio = audio;
    this.pick = +(localStorage.getItem('sledline:pick') ?? -1);
    this.order = [];
    this.countdown = 0;
    this.active = false;
    this.boardTimer = 0;
    this.banner = 0;
    this.rows = new Map();

    this.board = document.getElementById('board');
    this.list = document.getElementById('board-list');
    this.sub = document.getElementById('board-sub');
    this.cd = document.getElementById('countdown');
    this.bannerEl = document.getElementById('banner');
    this.tagPick = document.getElementById('tag-pick');
    this.tagLead = document.getElementById('tag-lead');
    this.cardEl = document.getElementById('board-card');
    this.careers = null;
    this.backup = null;
    this.spare = null;
    this.spareT = 0;

    // gold marker above your pick
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: '#c9ac73', metalness: 0.35, roughness: 0.45 });
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.38, 0.75, 4), mat);
    cone.rotation.x = Math.PI;
    g.add(cone);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.07, 6, 24), mat);
    ring.position.y = 0.55;
    ring.rotation.x = Math.PI / 2;
    g.add(ring);
    g.visible = false;
    scene.add(g);
    this.marker = g;
  }

  // the same riders on every mountain; renames come from the roster
  assign(names = {}) {
    const n = this.sim.riders.length;
    this.sim.riders.forEach((r, i) => {
      r.name = names[i] || NAMES[i % NAMES.length];
      r.bib = i + 1;
    });
    if (this.pick >= n) this.pick = -1;
    for (const el of this.rows.values()) el.remove();
    this.rows.clear();
  }

  get pickRider() { return this.sim.riders[this.pick] || null; }
  // who you're cheering for right now: your pick, or your backup once they're out
  get backed() { return this.backup || this.pickRider; }

  // Second chance: once your pick is out, you have a few seconds to back one of the
  // riders who were behind them when they went down, for half the bonus.
  get spareOpen() {
    const pr = this.pickRider;
    return this.active && this.countdown <= 0 && !this.backup && !!pr && !pr.finished && this.spareT > 0;
  }
  canBack(r) {
    return this.spareOpen && this.spare.has(r) && r.state === 'riding' && !r.finished;
  }
  pickOut(r) {
    if (r !== this.pickRider || this.spare) return;
    this.spare = new Set(this.sim.riders.filter((o) => o !== r && o.state === 'riding' && !o.finished && o.sled.p.x < r.sled.p.x));
    this.spareT = SPARE_TIME;
    this.boardTimer = 0;
  }
  back(r) {
    if (!this.canBack(r)) return false;
    this.backup = r;
    this.audio.tone(784, 0.12, 'triangle', 0.08);
    this.audio.tone(1046, 0.16, 'triangle', 0.07, 1, 0.07);
    this.boardTimer = 0;
    return true;
  }

  setPick(i) {
    if (i === this.pick || !this.sim.riders[i]) return;
    this.pick = i;
    localStorage.setItem('sledline:pick', String(i));
    this.audio.tone(988, 0.12, 'triangle', 0.08);
    this.audio.tone(1318, 0.18, 'triangle', 0.07, 1, 0.07);
    this.boardTimer = 0;
  }

  start() {
    this.order = [];
    this.backup = null;
    this.spare = null;
    this.spareT = 0;
    this.active = true;
    this.countdown = 3.4;
    this.lastBeep = 4;
    this.banner = 0;
    this.bannerEl.classList.add('hidden');
    for (const r of this.sim.riders) r.finishTime = 0;
    if (this.pick < 0) this.setPick(Math.floor(Math.random() * this.sim.riders.length));
    this.board.classList.remove('hidden');
    this.boardTimer = 0;
  }

  stop() {
    this.active = false;
    this.backup = null;
    this.order = [];
    this.countdown = 0;
    this.board.classList.add('hidden');
    this.cd.classList.add('hidden');
    this.bannerEl.classList.add('hidden');
    this.tagPick.style.display = this.tagLead.style.display = 'none';
    this.marker.visible = false;
  }

  get canPick() { return this.active && this.countdown > 0; }

  // nearest rider to a screen point (only during the countdown, so you can't back the leader mid-race)
  pickAt(cx, cy) {
    if (!this.canPick) return false;
    const v = new THREE.Vector3();
    let best = -1, bd = 60 * 60;
    this.sim.riders.forEach((r, i) => {
      v.copy(r.sled.p).project(this.camera);
      const x = (v.x * 0.5 + 0.5) * innerWidth, y = (-v.y * 0.5 + 0.5) * innerHeight;
      const d = (x - cx) ** 2 + (y - cy) ** 2;
      if (d < bd) { bd = d; best = i; }
    });
    if (best >= 0) { this.setPick(best); return true; }
    return false;
  }

  onFinish(r, time) {
    r.finishTime = time;
    this.order.push(r);
    return this.order.length;
  }

  placeOf(r) { return this.ranking().indexOf(r) + 1; }

  ranking() {
    const fin = this.order;
    const rest = this.sim.riders.filter((r) => !r.finished);
    const alive = (r) => r.state === 'riding' || r.state === 'ready';
    rest.sort((a, b) => (alive(b) - alive(a)) || b.sled.p.x - a.sled.p.x);
    return fin.concat(rest);
  }

  status(r, finishX) {
    if (r.finished) return fmtTime(r.finishTime);
    if (r.state === 'crashed') return 'WIPEOUT';
    if (r.state === 'lost') return 'LOST';
    return Math.max(0, Math.round(finishX - r.sled.p.x)) + ' m';
  }

  row(r) {
    let el = this.rows.get(r);
    if (!el) {
      el = document.createElement('button');
      el.type = 'button';
      el.className = 'brow';
      el.innerHTML = '<span class="pos"></span><i></i><span class="nm"></span><span class="st"></span>';
      el.querySelector('i').style.background = r.color;
      el.onclick = () => { if (this.canPick) this.setPick(r.i); else if (this.back(r)) this.onBack?.(r); };
      this.list.appendChild(el);
      this.rows.set(r, el);
    }
    return el;
  }

  updateBoard(finishX) {
    const rank = this.ranking();
    const pr = this.backed;
    const spare = this.spareOpen;
    const touch = document.body.classList.contains('touch');
    const TOP = SMALL.matches ? 3 : 7;
    // finger-sized rows while you can still pick, tighter once they're off
    const pitch = touch && this.canPick ? 42 : 28;
    this.list.style.setProperty('--row', pitch - 2 + 'px');
    const shown = rank.slice(0, TOP);
    const pIdx = pr ? rank.indexOf(pr) : -1;
    if (pr && pIdx >= TOP) shown.push(pr);
    const live = new Set(shown);
    for (const [r, el] of this.rows) if (!live.has(r)) el.classList.add('gone');
    shown.forEach((r, slot) => {
      const el = this.row(r);
      el.classList.remove('gone');
      const place = rank.indexOf(r) + 1;
      el.style.transform = `translateY(${slot * pitch + (slot >= TOP ? 8 : 0)}px)`;
      el.querySelector('.pos').textContent = place;
      el.querySelector('.nm').textContent = r.name;
      el.querySelector('.st').textContent = this.status(r, finishX);
      el.classList.toggle('mine', r === pr);
      const can = this.canPick || (spare && this.canBack(r));
      el.classList.toggle('selectable', can);
      el.disabled = !can;
      el.setAttribute('aria-pressed', String(r === pr));
      el.setAttribute('aria-label', `Back ${r.name}, rider ${r.bib}`);
      el.classList.toggle('done', r.finished);
      el.classList.toggle('out', r.state === 'crashed' || r.state === 'lost');
      el.dataset.medal = r.finished && place <= 3 ? place : '';
    });
    this.list.style.height = shown.length * pitch + (shown.length > TOP ? 8 : 0) + 'px';
    this.sub.textContent = this.canPick
      ? touch ? 'Tap a rider to back them' : 'Choose your rider'
      : spare ? `${this.pickRider.name} is out · back a rider behind · ${Math.ceil(this.spareT)}s`
      : pr ? `${this.backup ? 'Backup' : 'Your pick'}: ${pr.name} · ${pIdx + 1}${ordinal(pIdx + 1)}${this.gapText(rank, pr, pIdx)}` : '';
    // while choosing, the pick's record helps you decide
    const card = this.canPick && this.pickRider && this.careers ? this.pickRider : null;
    const key = card ? card.i + ':' + card.name : '';
    if (key !== this.cardKey) {
      this.cardKey = key;
      const c = card && this.careers[card.i];
      const nick = nickname(c);
      this.cardEl.innerHTML = card ? `<b>${card.name}${nick ? ` <em>${nick}</em>` : ''}</b><span>${careerLine(c)}</span>${formHTML(c)}` : '';
      this.cardEl.classList.toggle('hidden', !card);
    }
    this.leader = rank[0];
  }

  // how close the race is around your rider: "0.4s behind, closing!" or "leads by 0.6s"
  gapText(rank, r, i) {
    const live = (o) => o && o.state === 'riding' && !o.finished;
    if (!live(r) || this.countdown > -1) { this.gapTo = null; return ''; }
    if (i === 0) {
      this.gapTo = null;
      const g = live(rank[1]) ? gapSeconds(rank[1], r) : Infinity;
      return g < 0.15 ? ' · neck and neck' : g < Infinity ? ` · leads by ${fmtGap(g)}` : '';
    }
    const ahead = rank[i - 1];
    if (!live(ahead)) { this.gapTo = null; return ''; }
    const g = gapSeconds(r, ahead);
    if (this.gapTo !== ahead) { this.gapTo = ahead; this.gapAvg = g; }
    const closing = g > 0.05 && g < this.gapAvg - 0.06;
    this.gapAvg += (g - this.gapAvg) * 0.25; // about a second of memory at 5 updates a second
    return g < 0.15 ? ' · neck and neck' : ` · ${fmtGap(g)} back${closing ? ', closing!' : ''}`;
  }

  showBanner(r) {
    const pr = this.backed;
    const mine = r === pr;
    this.bannerEl.innerHTML = `<small>First across the line</small><b><i style="background:${r.color}"></i>${r.name}</b><span>${mine ? 'Your rider · +1,000' : `Rider ${r.bib} · ${fmtTime(r.finishTime)}`}</span>`;
    this.bannerEl.classList.toggle('mine', mine);
    this.bannerEl.classList.remove('hidden');
    void this.bannerEl.offsetWidth;
    this.bannerEl.classList.add('in');
    this.banner = 3.2;
  }

  // the runner-up crossed a hair behind: the banner says by how much
  photoFinish(w, second, gap) {
    this.bannerEl.querySelector('small').textContent = 'Photo finish';
    this.bannerEl.querySelector('span').textContent = `by ${gap.toFixed(2)}s over ${second.name}`;
    this.banner = Math.max(this.banner, 3);
  }

  // returns false while the countdown should hold the simulation
  update(rdt, t, finishX) {
    if (!this.active) return true;
    if (this.countdown > 0) {
      this.countdown -= rdt;
      const n = Math.ceil(this.countdown - 0.4);
      if (n !== this.lastBeep) {
        this.lastBeep = n;
        if (n > 0) { this.cd.textContent = n; this.audio.tone(523, 0.16, 'triangle', 0.1); }
        else { this.cd.textContent = 'Go'; this.audio.tone(1046, 0.45, 'triangle', 0.12); this.audio.tone(784, 0.45, 'square', 0.04); }
        this.cd.classList.remove('hidden', 'tick');
        void this.cd.offsetWidth;
        this.cd.classList.add('tick');
      }
    } else if (!this.cd.classList.contains('hidden') && this.countdown < -0.6) {
      this.cd.classList.add('hidden');
    }
    if (this.countdown <= 0) this.countdown -= rdt;

    if (this.spareT > 0) { this.spareT -= rdt; if (this.spareT <= 0) this.boardTimer = 0; }
    if (this.banner > 0) {
      this.banner -= rdt;
      if (this.banner <= 0) this.bannerEl.classList.add('hidden');
    }

    this.boardTimer -= rdt;
    if (this.boardTimer <= 0) { this.boardTimer = 0.2; this.updateBoard(finishX); }

    const pr = this.backed;
    if (pr && pr.state !== 'lost') {
      const p = pr.state === 'crashed' ? pr.person.p : pr.sled.p;
      this.marker.visible = true;
      this.marker.position.set(p.x, p.y + 2.6 + Math.sin(t * 4) * 0.18, p.z);
      this.marker.rotation.y = t * 2.2;
      this.tag(this.tagPick, p, pr.name, 3.6);
    } else { this.marker.visible = false; this.tagPick.style.display = 'none'; }
    const ld = this.leader;
    if (ld && ld !== pr && ld.state !== 'ready' && ld.state !== 'lost') this.tag(this.tagLead, ld.state === 'crashed' ? ld.person.p : ld.sled.p, `${ld.name} · first`, 2.4);
    else this.tagLead.style.display = 'none';
    return this.countdown <= 0;
  }

  tag(el, p, text, lift) {
    const v = new THREE.Vector3(p.x, p.y + lift, p.z).project(this.camera);
    if (v.z > 1) { el.style.display = 'none'; return; }
    el.style.display = '';
    if (el.textContent !== text) el.textContent = text;
    el.style.transform = `translate(-50%,-100%) translate(${(v.x * 0.5 + 0.5) * innerWidth}px,${(-v.y * 0.5 + 0.5) * innerHeight}px)`;
  }

  podiumHTML() {
    const rank = this.ranking();
    const pr = this.pickRider;
    let h = this.order.slice(0, 3).map((r, k) =>
      `<div class="pod${r === pr ? ' mine' : ''}"><span>${k + 1}</span><i style="background:${r.color}"></i><b>${r.name}</b><em>${fmtTime(r.finishTime)}</em></div>`).join('');
    if (!this.order.length) h = '<div class="pod none">Nobody reached the finish</div>';
    if (pr) {
      const pl = rank.indexOf(pr) + 1;
      const txt = pr.finished ? `finished ${pl}${ordinal(pl)}` : pr.state === 'crashed' ? 'wiped out' : 'did not finish';
      const bu = this.backup;
      const result = (r) => { const pl = rank.indexOf(r) + 1; return r.finished ? `finished ${pl}${ordinal(pl)}` : r.state === 'crashed' ? 'wiped out' : 'did not finish'; };
      const b = this.bonus();
      h += `<div class="pick-line">Your pick <button type="button" class="rename" data-i="${pr.i}" title="Rename ${pr.name}"><b>${pr.name}</b><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" /></svg></button> ${txt}`
        + (bu ? ` · backup <b>${bu.name}</b> ${result(bu)}` : '') + (b ? ` — +${b.toLocaleString('en')}${b === 1000 ? '!' : ''}` : '') + '</div>';
    }
    return h;
  }

  bonus() {
    const pr = this.backed;
    if (!pr) return 0;
    const k = this.order.indexOf(pr);
    const full = k === 0 ? 1000 : k > 0 && k < 3 ? 400 : 0;
    return this.backup ? full / 2 : full;
  }
}

function ordinal(n) {
  const s = n % 100;
  if (s >= 11 && s <= 13) return 'th';
  return ['th', 'st', 'nd', 'rd'][n % 10] || 'th';
}
