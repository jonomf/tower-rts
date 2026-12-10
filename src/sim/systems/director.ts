/**
 * The raid director (Expedition): on a seeded schedule it picks one of the player's towers and a place to come from
 * (a living Camp, or the map edge in line with that tower), warns, then launches a squad that travels there.
 * Squads grow with game time (RAIDS in defs.ts).
 */
import { MAP, RAIDS, TOWER, UNITS, type UnitId } from '../defs.ts';
import { cellKey, mapSpan, sameCell, sectorCenter, sectorOf } from '../map.ts';
import { faceOf } from '../tower.ts';
import type { Cell, Director, Tower } from '../types.ts';
import { TICK_RATE, type World } from '../world.ts';

const between = (w: World, [lo, hi]: [number, number]): number => lo + w.rng.int(hi - lo + 1);

export const cellOfTower = (t: Tower): Cell => ({ s: sectorOf(t.x + TOWER.cols / 2), row: t.row });
export const livingCamps = (w: World): Tower[] => w.towers.filter((t) => t.kind === 'camp');
/** The player's towers that still stand (home first). */
export const playerTowers = (w: World): Tower[] =>
  w.towers.filter((t) => t.team === 0 && (t.kind === 'main' || t.kind === 'outpost') && t.rooms.some((r) => r.def === 'core'));

/**
 * The next raid: a target tower (home twice as likely as an Outpost) and an origin. Origins are every living Camp
 * (weight 2) and the four map edges in line with the target (weight 1); never three raids running from one origin.
 */
function plan(w: World, d: Pick<Director, 'recent'>): { from: Cell; target: number } {
  const towers = playerTowers(w);
  const pool = towers.flatMap((t) => (t.kind === 'main' ? [t, t] : [t]));
  const target = pool[w.rng.int(pool.length)] ?? w.tower(0);
  const tc = cellOfTower(target);
  const m = w.map!;
  let options: { cell: Cell; weight: number }[] = [
    ...livingCamps(w).map((c) => ({ cell: cellOfTower(c), weight: 2 })),
    { cell: { s: -m.radius, row: tc.row }, weight: 1 },
    { cell: { s: m.radius, row: tc.row }, weight: 1 },
    ...(m.depth > 0 ? [{ cell: { s: tc.s, row: -m.depth }, weight: 1 }, { cell: { s: tc.s, row: m.depth }, weight: 1 }] : []),
  ].filter((o) => !sameCell(o.cell, tc));
  if (d.recent.length >= 2 && d.recent[0] === d.recent[1]) {
    const fresh = options.filter((o) => cellKey(o.cell) !== d.recent[0]);
    if (fresh.length) options = fresh;
  }
  let roll = w.rng.next() * options.reduce((a, o) => a + o.weight, 0);
  for (const o of options) if ((roll -= o.weight) < 0) return { from: o.cell, target: target.id };
  return { from: options[options.length - 1].cell, target: target.id };
}

export function phaseAt(seconds: number): (typeof RAIDS.phases)[number] {
  let p = RAIDS.phases[0];
  for (const q of RAIDS.phases) if (seconds >= q.from) p = q;
  return p;
}

export function createDirector(w: World): Director {
  const d: Director = { nextAt: RAIDS.first * TICK_RATE, from: { s: 0, row: 0 }, target: 0, warned: false, recent: [], raids: 0, repelled: 0, live: [], late: 0, campsDown: 0 };
  Object.assign(d, plan(w, d));
  return d;
}

/** What a raid launched at `seconds` is made of. */
function squad(w: World, d: Director, seconds: number): UnitId[] {
  const p = phaseAt(seconds);
  const n = Math.max(1, Math.round(between(w, p.size) * w.options.raidScale)) + p.growth * d.late;
  const units: UnitId[] = [];
  for (let i = 0; i < n; i++) {
    let def: UnitId = 'trooper';
    if (p.mixed) {
      const r = w.rng.next();
      def = r < RAIDS.mix.trooper ? 'trooper' : r < RAIDS.mix.trooper + RAIDS.mix.bruiser ? 'bruiser' : 'flyer';
      if (def === 'flyer' && seconds < RAIDS.flyersFrom) def = 'trooper';
    }
    units.push(def);
  }
  if (p.bruiser > 0 && w.rng.next() < p.bruiser) units.push('bruiser');
  return units;
}

function launch(w: World, d: Director): void {
  // The target may have fallen since the warning: go for whatever still stands.
  const target = playerTowers(w).find((t) => t.id === d.target) ?? w.tower(0);
  const tc = cellOfTower(target);
  const m = w.map!;
  const campAt = (c: Cell) => livingCamps(w).find((x) => sameCell(cellOfTower(x), c));
  // A Camp destroyed since this raid was planned launches nothing: pick again.
  if (!campAt(d.from) && Math.abs(d.from.s) !== m.radius && Math.abs(d.from.row) !== m.depth) d.from = plan(w, d).from;
  const from = d.from;
  const dir = tc.s < from.s ? -1 : 1; // which way the squad first walks
  const camp = campAt(from);
  const span = mapSpan(m);
  // From a Camp: its face on the way out. From the edge of the target's row: the end of the road. Else: a crossroads.
  const base = camp
    ? faceOf(camp, dir > 0 ? 'right' : 'left')
    : from.row === tc.row
      ? dir > 0 ? span.x0 : span.x1
      : sectorCenter(from.s) - dir * MAP.cross;
  const units = squad(w, d, w.seconds);
  const pace = Math.min(...units.map((u) => UNITS[u].speed));
  const id = ++d.raids;
  units.forEach((def, i) => w.spawnRaider(def, base - dir * i * RAIDS.spacing, from.row, tc, id, pace));
  d.live.push(id);
  if (phaseAt(w.seconds).growth > 0) d.late++;
  w.effects.push({ kind: 'raid', tick: w.tick, from, target: target.id, size: units.length });

  // Schedule the next one. Every Camp the player has destroyed slows the raids.
  d.recent = [cellKey(from), ...d.recent].slice(0, 2);
  Object.assign(d, plan(w, d));
  const delay = between(w, phaseAt(w.seconds).interval) + RAIDS.campDelay * 0.5 * d.campsDown;
  d.nextAt = w.tick + delay * TICK_RATE;
  d.warned = false;
}

export function directorSystem(w: World): void {
  const d = w.director;
  if (!d || !w.map || w.winner !== null) return;
  if (!d.warned && w.tick >= d.nextAt - RAIDS.warn * TICK_RATE) {
    d.warned = true;
    w.effects.push({ kind: 'warning', tick: w.tick, from: d.from, target: d.target, seconds: Math.round((d.nextAt - w.tick) / TICK_RATE) });
  }
  if (w.tick >= d.nextAt) launch(w, d);
  // Once a second: a raid with no units left has been repelled.
  if (d.live.length && w.tick % TICK_RATE === 0) {
    const alive = new Set(w.units.map((u) => u.raid));
    const dead = d.live.filter((id) => !alive.has(id));
    if (dead.length) {
      d.live = d.live.filter((id) => alive.has(id));
      d.repelled += dead.length;
      w.effects.push({ kind: 'repelled', tick: w.tick, count: d.repelled });
    }
  }
}
