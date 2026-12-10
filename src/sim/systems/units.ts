/**
 * Units: walk along their row of the world (x in cells), stop to fight what they can hit, and chew into hostile
 * tower faces. In the Expedition they also travel between rows at a sector's crossroads (orders: types.ts).
 */
import { LANE, MAP, ROOMS, TOWER, UNITS } from '../defs.ts';
import { sameCell, sectorCenter, sectorOf } from '../map.ts';
import { faceOf, roomAt } from '../tower.ts';
import { hostile, type Cell, type Room, type Side, type Team, type Tower, type Unit } from '../types.ts';
import type { World } from '../world.ts';
import { cellOfTower, playerTowers } from './director.ts';

/**
 * The nearest hostile tower ahead of a unit walking in `dir` from `x`, and the face it would reach.
 * A tower counts as ahead while its near face is at or beyond `x` (minus the unit's reach, so a unit already
 * standing at a face keeps it as its target).
 */
export function towerAhead(w: World, team: Team, x: number, dir: 1 | -1, reach: number, row = 0): { tower: Tower; side: Side; face: number } | undefined {
  let best: { tower: Tower; side: Side; face: number } | undefined;
  for (const t of w.towers) {
    if (!hostile(team, t.team) || t.row !== row || !standing(t)) continue;
    const side: Side = dir > 0 ? 'left' : 'right';
    const face = faceOf(t, side);
    if ((face - x) * dir < -reach) continue;
    if (!best || (face - best.face) * dir < 0) best = { tower: t, side, face };
  }
  return best;
}
/** A tower with at least one room that isn't rubble. */
export const standing = (t: Tower): boolean => t.rooms.some((r) => r.def !== 'rubble' && r.hp > 0);

/** The standing hostile tower in a sector, if any. */
function hostileTowerIn(w: World, team: Team, c: Cell): Tower | undefined {
  return w.towers.find((t) => hostile(team, t.team) && standing(t) && sameCell(cellOfTower(t), c));
}

export function canHit(attacker: Unit, target: Unit): boolean {
  const a = UNITS[attacker.def].attack;
  return UNITS[target.def].air ? a.hitsAir : a.hitsGround;
}

/**
 * The room an attacker standing on `fromSide` hits: the column nearest that face first, then the lowest floor,
 * among the floors it can reach. Rubble is never a target.
 */
export function frontRoom(t: Tower, fromSide: Side, reachesAllFloors: boolean): Room | undefined {
  const floors = reachesAllFloors ? TOWER.floors : LANE.groundReach;
  for (let i = 0; i < TOWER.cols; i++) {
    const c = fromSide === 'left' ? i : TOWER.cols - 1 - i;
    for (let f = 0; f < floors; f++) {
      const r = roomAt(t, c, f);
      if (r && r.def !== 'rubble' && r.hp > 0) return r;
    }
  }
  return undefined;
}

export function unitSystem(w: World, dt: number): void {
  // Everyone decides from the same snapshot (start-of-tick positions), and unit damage lands after
  // all have acted, so neither side gets the first shot from update order.
  for (const u of w.units) u.px = u.x;
  const hits: [Unit, number][] = [];
  for (const u of w.units) {
    if (u.hp <= 0) continue;
    const d = UNITS[u.def];
    u.cooldown = Math.max(0, u.cooldown - dt);

    // 0. Between rows: out of the fight until it arrives.
    if (u.crossing) {
      u.target = null;
      u.crossing.left -= dt;
      if (u.crossing.left <= 0) {
        u.row = u.crossing.to;
        u.crossing = null;
      }
      continue;
    }
    const reach = d.attack.range + LANE.contact;

    // 1. Nearest enemy unit in range that we can hit.
    let best: Unit | undefined;
    let bestDist = Infinity;
    for (const v of w.units) {
      if (!hostile(u.team, v.team) || v.hp <= 0 || v.row !== u.row || v.crossing || !canHit(u, v)) continue;
      const dist = Math.abs(v.px - u.px);
      if (dist <= reach && dist < bestDist) {
        best = v;
        bestDist = dist;
      }
    }
    if (best) {
      u.target = { kind: 'unit', id: best.id };
      if (u.cooldown <= 0) {
        hits.push([best, d.attack.damage]);
        u.cooldown = d.attack.cooldown;
        w.effects.push({ kind: 'shot', tick: w.tick, row: u.row, team: u.team, fx: u.x, falt: u.alt, tx: best.x, talt: best.alt, room: null });
      }
      continue;
    }

    // 2. Where is it going? Garrison: its home tower's sector. Goto: its destination. March: straight on.
    const speed = Math.min(d.speed, u.pace ?? Infinity);
    const here: Cell = { s: sectorOf(u.px), row: u.row };
    const home = u.order === 'garrison' ? w.towerById(u.home) : undefined;
    let dest: Cell | null = home ? cellOfTower(home) : u.order === 'goto' ? u.dest : null;
    if (dest && sameCell(here, dest)) {
      // Arrived. Garrison defends the tower; goto attacks a hostile tower here, else holds the sector.
      if (home) {
        defend(w, u, home.x + TOWER.cols / 2, dt);
        continue;
      }
      const foe = hostileTowerIn(w, u.team, here);
      if (!foe) {
        // Raiders whose target is gone move on to the nearest tower the player still has.
        const next = u.raid !== null ? playerTowers(w).map(cellOfTower).sort((a, b) => dist2(a, here) - dist2(b, here))[0] : undefined;
        if (next && !sameCell(next, here)) u.dest = next;
        else defend(w, u, sectorCenter(here.s), dt);
        continue;
      }
      u.dir = foe.x + TOWER.cols / 2 > u.px ? 1 : -1;
      dest = null;
    }
    // Travelling: along this row to the destination column's near crossroads, then north or south from there.
    let goal: number | null = null;
    if (dest) {
      const c = sectorCenter(dest.s);
      goal = c + (u.px < c ? -MAP.cross : MAP.cross);
      if (dest.row !== u.row && Math.abs(goal - u.px) < 1e-6) {
        u.target = null;
        u.crossing = { to: u.row + Math.sign(dest.row - u.row), left: MAP.sector / speed };
        continue;
      }
      if (dest.row === u.row) goal = c;
      u.dir = goal > u.px ? 1 : -1;
    }

    // 3. At a hostile tower's face: hit the room nearest that face.
    const dir = u.dir;
    const ahead = towerAhead(w, u.team, u.px, dir, reach, u.row);
    if (ahead && Math.abs(ahead.face - u.px) <= reach && d.attack.hitsGround) {
      const room = frontRoom(ahead.tower, ahead.side, d.air || !!d.attack.siege);
      if (room) {
        u.target = { kind: 'room', tower: ahead.tower.id, id: room.id };
        if (u.cooldown <= 0) {
          u.cooldown = d.attack.cooldown;
          w.effects.push({
            kind: 'shot',
            tick: w.tick,
            row: u.row,
            team: u.team,
            fx: u.x,
            falt: u.alt,
            tx: ahead.face,
            talt: room.floor + 0.5,
            room: { x: ahead.tower.x, side: ahead.side, col: room.col, floor: room.floor, w: room.w },
          });
          w.damageRoom(ahead.tower, room, d.attack.damage * (d.attack.vsRooms ?? 1));
        }
        continue;
      }
    }

    // 4. Walk on. Never past the face of the hostile tower ahead, the travel goal, or the centre of the last sector.
    u.target = null;
    u.x += dir * speed * dt;
    if (ahead) {
      const stop = ahead.face - dir * d.attack.range;
      if ((u.x - stop) * dir > 0) u.x = stop;
    }
    if (goal !== null && (u.x - goal) * dir > 0) u.x = goal;
    if (w.map) {
      const edge = sectorCenter(dir * w.map.radius);
      if ((u.x - edge) * dir > 0 && goal === null) u.x = edge;
    }
  }

  for (const [target, damage] of hits) target.hp -= damage;
  healSystem(w, dt);
  // Remove the dead.
  for (const u of w.units) if (u.hp <= 0) w.effects.push({ kind: 'died', tick: w.tick, x: u.x, row: u.crossing ? u.crossing.to : u.row, alt: u.alt, team: u.team });
  w.units = w.units.filter((u) => u.hp > 0);
}

/** Infirmaries: each built one restores `heals` hp/s to every garrisoned unit of its tower standing at the tower. */
function healSystem(w: World, dt: number): void {
  for (const t of w.towers) {
    let rate = 0;
    for (const r of t.rooms) if (r.built) rate += ROOMS[r.def].heals ?? 0;
    if (rate <= 0) continue;
    for (const u of w.units) {
      if (u.home !== t.id || u.order !== 'garrison' || u.hp <= 0 || u.row !== t.row || u.crossing || u.x < t.x - 1 || u.x > t.x + TOWER.cols + 1) continue;
      u.hp = Math.min(UNITS[u.def].hp, u.hp + rate * dt);
    }
  }
}

const dist2 = (a: Cell, b: Cell): number => Math.abs(a.s - b.s) + Math.abs(a.row - b.row);

/** Hold a spot: walk toward the nearest threat in this sector until it is in range (step 1 then fights it), else back to `centre`. */
function defend(w: World, u: Unit, centre: number, dt: number): void {
  const d = UNITS[u.def];
  u.target = null;
  let threat: Unit | undefined;
  for (const v of w.units) {
    if (!hostile(u.team, v.team) || v.hp <= 0 || v.row !== u.row || v.crossing || !canHit(u, v) || Math.abs(v.px - centre) > MAP.sector / 2) continue;
    if (!threat || Math.abs(v.px - u.px) < Math.abs(threat.px - u.px)) threat = v;
  }
  const goal = threat ? threat.px - Math.sign(threat.px - u.px) * d.attack.range : centre;
  const delta = goal - u.x;
  if (Math.abs(delta) > 1e-9) {
    u.dir = delta > 0 ? 1 : -1;
    u.x += u.dir * Math.min(Math.abs(delta), d.speed * dt);
  }
}
