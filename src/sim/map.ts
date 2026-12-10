/**
 * The Expedition map: a grid of sectors around the home tower (P6 in .plan). Columns run east-west along the world
 * axis exactly as the old strip did; every row is its own east-west road. Units change row at a sector's crossroads.
 * Generation is seeded and separate from the World's RNG, so the same seed always gives the same map.
 */
import { MAP, SITES, type Cost, type SiteKind } from './defs.ts';
import { Rng } from './rng.ts';
import type { Cell, Site, WorldMap } from './types.ts';

/** Sector (column) index of an axis position. Sector s spans [s*S - S/2, s*S + S/2). */
export const sectorOf = (x: number): number => Math.floor((x + MAP.sector / 2) / MAP.sector);
/** Axis x of a sector's centre. */
export const sectorCenter = (s: number): number => s * MAP.sector;
/** Axis span of the whole map (the same for every row). */
export const mapSpan = (m: WorldMap): { x0: number; x1: number } => ({
  x0: -m.radius * MAP.sector - MAP.sector / 2,
  x1: m.radius * MAP.sector + MAP.sector / 2,
});

export const mapCols = (m: WorldMap): number => m.radius * 2 + 1;
export const mapRows = (m: WorldMap): number => m.depth * 2 + 1;
/** Index into `sites` / `explored` / visibility arrays. */
export const cellIndex = (m: WorldMap, s: number, row = 0): number => (row + m.depth) * mapCols(m) + (s + m.radius);
export const inMap = (m: WorldMap, s: number, row = 0): boolean => s >= -m.radius && s <= m.radius && row >= -m.depth && row <= m.depth;
export const siteAt = (m: WorldMap, s: number, row = 0): Site | undefined => (inMap(m, s, row) ? m.sites[cellIndex(m, s, row)] : undefined);
/** Steps between two sectors (east-west plus north-south). */
export const cellDistance = (a: Cell, b: Cell): number => Math.abs(a.s - b.s) + Math.abs(a.row - b.row);
export const sameCell = (a: Cell, b: Cell): boolean => a.s === b.s && a.row === b.row;
export const cellKey = (c: Cell): string => `${c.s},${c.row}`;

/** A short name for a sector relative to home: "home", "2E", "1N", "3W 2S". */
export function cellName(c: Cell): string {
  if (c.s === 0 && c.row === 0) return 'home';
  const ew = c.s ? `${Math.abs(c.s)}${c.s < 0 ? 'W' : 'E'}` : '';
  const ns = c.row ? `${Math.abs(c.row)}${c.row > 0 ? 'N' : 'S'}` : '';
  return [ew, ns].filter(Boolean).join(' ');
}

/** Compass word for where `to` lies, seen from `from`: "north", "south-east", or "" if the same sector. */
export function compass(from: Cell, to: Cell): string {
  const ns = to.row > from.row ? 'north' : to.row < from.row ? 'south' : '';
  const ew = to.s > from.s ? 'east' : to.s < from.s ? 'west' : '';
  return ns && ew ? `${ns}-${ew}` : ns || ew;
}

const randInt = (rng: Rng, lo: number, hi: number): number => lo + rng.int(hi - lo + 1);

export function generateMap(seed: number, radius = MAP.radius, depth = MAP.depth): WorldMap {
  const rng = new Rng((seed ^ 0x5eed1e) >>> 0);
  const m: WorldMap = { radius, depth, sites: [], explored: [] };
  const cells: Cell[] = [];
  for (let row = -depth; row <= depth; row++) for (let s = -radius; s <= radius; s++) cells.push({ s, row });
  const home: Cell = { s: 0, row: 0 };
  const dist = (c: Cell) => cellDistance(c, home);
  const kinds = new Map<string, SiteKind>();
  const table = Object.entries(SITES.weights) as [SiteKind, number][];
  const total = table.reduce((a, [, w]) => a + w, 0);

  // 1. Weighted table for every sector but home.
  for (const c of cells) {
    let roll = rng.next() * total;
    let pick: SiteKind = 'empty';
    for (const [k, w] of table) {
      if ((roll -= w) < 0) {
        pick = k;
        break;
      }
    }
    kinds.set(cellKey(c), dist(c) === 0 ? 'home' : pick);
  }

  // 2. Guaranteed sites, overwriting: one Stronghold and one Trader, each at its distance from home.
  const farthest = Math.max(...cells.map(dist));
  const place = (kind: SiteKind, [lo, hi]: [number, number]) => {
    const hiC = Math.min(hi, farthest), loC = Math.min(lo, hiC);
    const spots = cells.filter((c) => dist(c) >= loC && dist(c) <= hiC && kinds.get(cellKey(c)) !== 'stronghold');
    kinds.set(cellKey(spots[rng.int(spots.length)]), kind);
  };
  place('stronghold', SITES.stronghold);
  place('trader', SITES.trader);

  // 3. Fix-ups: no Camp next to home, a cap on Camps (nearest kept), a Cache close by.
  let camps = 0;
  for (const c of [...cells].sort((a, b) => dist(a) - dist(b) || cellIndex(m, a.s, a.row) - cellIndex(m, b.s, b.row))) {
    if (kinds.get(cellKey(c)) !== 'camp') continue;
    if (dist(c) <= SITES.noCampWithin || ++camps > SITES.maxCamps) kinds.set(cellKey(c), 'empty');
  }
  const near = cells.filter((c) => dist(c) > 0 && dist(c) <= SITES.cacheWithin);
  if (!near.some((c) => kinds.get(cellKey(c)) === 'cache')) {
    const spots = near.filter((c) => ['empty', 'ruin'].includes(kinds.get(cellKey(c))!));
    if (spots.length) kinds.set(cellKey(spots[rng.int(spots.length)]), 'cache');
  }

  // 4. Loot, and the site list (in cellIndex order).
  for (const c of cells) {
    const kind = kinds.get(cellKey(c))!;
    m.sites.push({ sector: c.s, row: c.row, kind, discovered: dist(c) === 0, claimed: false, loot: kind === 'cache' ? cacheLoot(rng, dist(c)) : { minerals: 0, gas: 0 } });
    m.explored.push(dist(c) <= MAP.startExplored);
  }
  return m;
}

function cacheLoot(rng: Rng, distance: number): Cost {
  const L = SITES.cacheLoot;
  const scale = 1 + L.perSector * Math.max(0, distance - 1);
  const minerals = Math.round(randInt(rng, L.min, L.max) * scale);
  const gas = rng.next() < L.gasChance ? Math.round(randInt(rng, L.gasMin, L.gasMax) * scale) : 0;
  return { minerals, gas };
}
