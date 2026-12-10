/**
 * Expedition fog and sites. A sector's terrain is explored, and its site discovered, when a player unit enters it.
 * The first player unit to reach a Cache's centre loots it into the home bank; Survivors join; Ruins hold nothing.
 * (Camps, the Stronghold and the Trader come alive in P3/P4.)
 */
import { SITES, TOWER, TRADE } from '../defs.ts';
import { cellIndex, inMap, sectorCenter, sectorOf, siteAt } from '../map.ts';
import { PLAYER } from '../types.ts';
import { TICK_RATE, type World } from '../world.ts';

/** How close (cells) a unit must get to a Cache's centre to loot it. */
export const LOOT_REACH = 1;

/** The sectors a unit sees: its own and the four next to it. */
const SIGHT = [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]] as const;

export function exploreSystem(w: World): void {
  const m = w.map;
  if (!m) return;
  for (const u of w.units) {
    if (u.team !== PLAYER || u.hp <= 0 || u.crossing) continue;
    const s = sectorOf(u.x);
    if (!inMap(m, s, u.row)) continue;
    // A unit sees its own sector and the four next to it: their terrain is explored and their sites found.
    for (const [ds, dr] of SIGHT) {
      if (!inMap(m, s + ds, u.row + dr)) continue;
      m.explored[cellIndex(m, s + ds, u.row + dr)] = true;
      const seen = siteAt(m, s + ds, u.row + dr)!;
      if (!seen.discovered) {
        seen.discovered = true;
        w.effects.push({ kind: 'discovered', tick: w.tick, sector: s + ds, row: u.row + dr, site: seen.kind });
      }
    }
    const site = siteAt(m, s, u.row)!;
    const near = (reach: number) => Math.abs(u.x - sectorCenter(s)) <= reach;
    const home = w.tower(PLAYER);
    const pay = (gained: { minerals: number; gas: number }) => {
      home.bank.minerals += gained.minerals;
      home.bank.gas += gained.gas;
      home.income.minerals += gained.minerals;
      home.income.gas += gained.gas;
    };
    if (site.kind === 'cache' && !site.claimed && near(LOOT_REACH)) {
      site.claimed = true;
      pay(site.loot);
      w.effects.push({ kind: 'loot', tick: w.tick, x: sectorCenter(s), row: u.row, gained: { ...site.loot } });
    }
    // Survivors join: free units that walk home and garrison it.
    if (site.kind === 'survivors' && !site.claimed && near(LOOT_REACH)) {
      site.claimed = true;
      for (const def of SITES.survivors) {
        const v = w.spawnUnit(def, PLAYER, 0, home, 'home');
        v.x = v.px = sectorCenter(s);
        v.row = u.row;
      }
      w.effects.push({ kind: 'survivors', tick: w.tick, x: sectorCenter(s), row: u.row, count: SITES.survivors.length });
    }
    // Meeting the Trader: a one-time gift, and trading opens (from anywhere, from then on).
    if (site.kind === 'trader' && !site.claimed && w.trade && near(TRADE.reach)) {
      site.claimed = true;
      w.trade.unlocked = true;
      pay(TRADE.gift);
      w.effects.push({ kind: 'traderMet', tick: w.tick, x: sectorCenter(s), row: u.row, gained: { ...TRADE.gift } });
    }
  }
}

/**
 * Which sectors the player can see right now (indexed by cellIndex): any sector holding a player unit or tower,
 * and the four sectors next to those. Hostile units elsewhere are hidden.
 */
export function visibleSectors(w: World): boolean[] {
  const m = w.map;
  if (!m) return [];
  const seen = new Array<boolean>(m.sites.length).fill(false);
  const mark = (x: number, row: number) => {
    const s = sectorOf(x);
    for (const [ds, dr] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]]) if (inMap(m, s + ds, row + dr)) seen[cellIndex(m, s + ds, row + dr)] = true;
  };
  for (const t of w.towers) if (t.team === PLAYER) mark(t.x + TOWER.cols / 2, t.row);
  for (const u of w.units) if (u.team === PLAYER && u.hp > 0) mark(u.x, u.crossing ? u.crossing.to : u.row);
  return seen;
}

/** The Trader's rate drifts: redrawn within ±swing every TRADE.every seconds. */
export function tradeSystem(w: World): void {
  const tr = w.trade;
  if (!tr || w.tick < tr.nextDrift) return;
  tr.rate = 1 - TRADE.swing + w.rng.next() * 2 * TRADE.swing;
  tr.nextDrift = w.tick + TRADE.every * TICK_RATE;
}

/** What selling pays right now: [gas for TRADE.mineralsIn minerals, minerals for TRADE.gasIn gas]. */
export function tradeOffer(rate: number): { gas: number; minerals: number } {
  return { gas: Math.round(TRADE.gasOut * rate), minerals: Math.round(TRADE.mineralsOut * rate) };
}
