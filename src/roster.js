// The same riders race every mountain, and they remember how it went. Careers live in
// localStorage keyed by rider number, so renaming a rider keeps their record.

export const ROSTER_SEED = 1; // looks and temperament, fixed across mountains
const FORM = 5; // results kept for the form guide

export function emptyCareer() {
  return { races: 0, wins: 0, podiums: 0, wipeouts: 0, last: [] };
}

// results: [{ i, place }] where place is 1.. for finishers, 0 for a wipeout or DNF
export function recordRace(careers, results) {
  for (const { i, place } of results) {
    const c = (careers[i] ??= emptyCareer());
    c.races++;
    if (place === 1) c.wins++;
    if (place >= 1 && place <= 3) c.podiums++;
    if (!place) c.wipeouts++;
    c.last = [place, ...c.last].slice(0, FORM);
  }
  return careers;
}

// a title earned from the record, or ''
export function nickname(c) {
  if (!c || c.races < 4) return '';
  if (c.wins >= 3 && c.wins / c.races >= 0.2) return 'the Champ';
  if (c.podiums >= 4 && c.podiums / c.races >= 0.4) return 'Podium regular';
  if (c.wipeouts / c.races >= 0.5) return 'Crash magnet';
  if (c.races >= 10 && c.wins === 0 && c.podiums === 0) return 'Still hopeful';
  return '';
}

export function streak(c) {
  let n = 0;
  while (c && c.last[n] === 1) n++;
  return n;
}

export function careerLine(c) {
  if (!c || !c.races) return 'First race';
  const p = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return [p(c.wins, 'win'), c.podiums ? p(c.podiums, 'podium') : '', p(c.races, 'race')].filter(Boolean).join(' · ');
}

// One storyline for the countdown, from the riders in this race. riders: [{ i, name }]
export function headline(riders, careers, pickI) {
  const of = (r) => careers[r.i];
  let best = null;
  for (const r of riders) {
    const s = streak(of(r));
    if (s >= 2 && (!best || s > best.s)) best = { r, s };
  }
  if (best) return `${best.r.name} goes for ${best.s + 1} in a row`;
  const pick = riders.find((r) => r.i === pickI);
  const pc = pick && of(pick);
  if (pc && pc.races >= 8 && pc.wins === 0) return `${pick.name}: no wins in ${pc.races}. Today’s the day?`;
  const champ = riders.find((r) => of(r)?.last[0] === 1);
  if (champ) return `${champ.name} won last time out`;
  const champs = riders.filter((r) => of(r)?.wins).sort((a, b) => of(b).wins - of(a).wins);
  if (champs.length && of(champs[0]).wins >= 2) return `${champs[0].name} leads the roster with ${of(champs[0]).wins} wins`;
  return '';
}

// form guide as HTML: newest first, a gold dot for a win, numbers for places, × for a wipeout
export function formHTML(c) {
  if (!c || !c.last.length) return '';
  return '<span class="form">' + c.last.map((p) =>
    p === 1 ? '<i class="w" title="Won">1</i>' : p ? `<i title="Finished ${p}">${p}</i>` : '<i class="x" title="Wiped out">×</i>').join('') + '</span>';
}

export const cleanName = (s) => String(s || '').replace(/[<>&"]/g, '').trim().slice(0, 14);
