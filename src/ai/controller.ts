/**
 * Runs an AiScript for one team. It lives outside the World and only acts through world.issue(),
 * so its commands land in the command log and a match replays without any AI attached.
 */
import { ROOMS, TOWER, type RoomId } from '../sim/defs.ts';
import { Rng } from '../sim/rng.ts';
import { buildCost, canAfford, placementError, roomAt } from '../sim/tower.ts';
import type { Team, Tower } from '../sim/types.ts';
import type { World } from '../sim/world.ts';
import type { AiLevel, AiScript, ArmyOrder, BuildAction, Cond, Where } from './types.ts';
import { sectorOf, siteAt } from '../sim/map.ts';

/** Ticks between decisions (0.5 s). */
const THINK = 10;
/** Chance to dither on a decision; gives matches variety and breaks mirror symmetry. */
const HESITATE = 0.25;
/** Ticks between taps on its producers, by level (relaxed never taps). */
const TAP_EVERY: Record<AiLevel, number> = { relaxed: 0, steady: 1800, sharp: 60 };

type Cell = { col: number; floor: number };

export function pickCell(t: Tower, def: RoomId, where: Where): Cell | null {
  const valid: Cell[] = [];
  for (let floor = 0; floor < TOWER.floors; floor++)
    for (let col = 0; col < TOWER.cols; col++) if (!placementError(t, def, col, floor)) valid.push({ col, floor });
  if (!valid.length) return null;
  // Columns counted from the tower's back (0 = the column farthest from its front face).
  const depth = (c: Cell) => (t.front === 'left' ? TOWER.cols - 1 - c.col : c.col);
  const by = (f: (c: Cell) => number) => valid.reduce((a, b) => (f(b) < f(a) ? b : a));
  switch (where) {
    case 'front':
      return by((c) => -depth(c) * 100 + c.floor);
    case 'up':
      return by((c) => -c.floor * 100 + depth(c));
    case 'merge': {
      const near = valid.filter((c) => [c.col - 1, c.col + 1].some((n) => roomAt(t, n, c.floor)?.def === def));
      if (near.length) return near.reduce((a, b) => (b.floor * 100 + depth(b) < a.floor * 100 + depth(a) ? b : a));
      return by((c) => c.floor * 100 + depth(c));
    }
    case 'back':
      return by((c) => c.floor * 100 + depth(c));
    case 'core':
      return by((c) => c.floor * 100 + Math.abs(c.col + 0.5 - (t.coreCol + 1)));
    case 'left':
      return by((c) => c.floor * 100 + c.col);
    case 'right':
      return by((c) => c.floor * 100 - c.col);
  }
}

export type AiSnapshot = {
  team: Team;
  script: string;
  level: AiLevel;
  rng: number;
  step: number;
  saving: boolean;
  trainUntil: number;
  built: [string, BuildAction][];
};

export class AiController {
  readonly team: Team;
  readonly script: AiScript;
  readonly level: AiLevel;
  private readonly rng: Rng;
  private step = 0;
  private saving = false;
  /** Tick at which the current `{ train: seconds }` step ends (-1 = not started). */
  private trainUntil = -1;
  /** What this AI built where ("col,floor"), for unit picks and rebuilding. */
  private readonly built = new Map<string, BuildAction>();

  constructor(team: Team, script: AiScript, level: AiLevel, seed: number) {
    this.team = team;
    this.script = script;
    this.level = level;
    this.rng = new Rng(seed * 7919 + team + 1);
  }

  /** The controller's own state, for save games (the script itself is stored by id). */
  snapshot(): AiSnapshot {
    return {
      team: this.team,
      script: this.script.id,
      level: this.level,
      rng: this.rng.state,
      step: this.step,
      saving: this.saving,
      trainUntil: this.trainUntil,
      built: [...this.built],
    };
  }

  static fromSnapshot(s: AiSnapshot, scripts: Record<string, AiScript>): AiController {
    const script = scripts[s.script];
    if (!script) throw new Error(`unknown AI script ${s.script}`);
    const ai = new AiController(s.team, script, s.level, 0);
    ai.rng.state = s.rng;
    ai.step = s.step;
    ai.saving = s.saving;
    ai.trainUntil = s.trainUntil;
    for (const [k, v] of s.built) ai.built.set(k, v);
    return ai;
  }

  /** Call once before every world.step(). */
  update(w: World): void {
    if (w.winner !== null || w.tick % THINK !== 0) return;
    const t = w.tower(this.team);
    const tapEvery = TAP_EVERY[this.level];
    if (tapEvery > 0 && w.tick > 0 && w.tick % tapEvery === 0) {
      for (const r of [...t.rooms]) if (r.buffer >= 1) w.issue({ type: 'collect', team: this.team, col: r.col, floor: r.floor });
    }
    this.rally(w, t);
    if (this.rng.next() >= HESITATE) this.decide(w, t);
    this.reconcileTrainers(w, t);
  }

  private decide(w: World, t: Tower): void {
    this.saving = false;
    // 1. The build order. Stop training to save for the next step.
    while (this.step < this.script.order.length) {
      const a = this.script.order[this.step];
      if ('order' in a) {
        this.order(w, a.order);
        this.step++;
        continue;
      }
      if ('until' in a) {
        const site = w.map && siteAt(w.map, sectorOf(t.x + TOWER.cols / 2), t.row);
        if (site && !site.discovered) return;
        this.step++;
        continue;
      }
      if (!('build' in a)) {
        if (this.trainUntil < 0) this.trainUntil = w.tick + a.train * 20;
        if (w.tick < this.trainUntil) return;
        this.trainUntil = -1;
        this.step++;
        continue;
      }
      const cell = pickCell(t, a.build, a.at);
      if (!cell) {
        this.step++;
        continue;
      }
      if (canAfford(t.bank, buildCost(t, a.build, cell.col, cell.floor))) {
        this.build(w, a, cell);
        this.step++;
      } else this.saving = this.script.saves !== false;
      return;
    }
    // 2. Rebuild what was destroyed.
    if (this.script.rebuild) {
      for (const [key, a] of this.built) {
        const [col, floor] = key.split(',').map(Number);
        if (roomAt(t, col, floor)?.def !== 'rubble') continue;
        if (!canAfford(t.bank, buildCost(t, a.build, col, floor))) continue;
        this.build(w, a, { col, floor });
        return;
      }
    }
    // 3. Standing rules.
    for (const rule of this.script.rules) {
      if (!this.holds(w, t, rule.when)) continue;
      if ('order' in rule) {
        this.order(w, rule.order);
        return;
      }
      const cell = pickCell(t, rule.do.build, rule.do.at);
      if (!cell || !canAfford(t.bank, buildCost(t, rule.do.build, cell.col, cell.floor))) continue;
      this.build(w, rule.do, cell);
      return;
    }
  }

  private holds(w: World, t: Tower, c: Cond): boolean {
    if ('supplyCapped' in c)
      return w.supplyUsed(this.team) + 2 > w.supplyCap(t) && !t.rooms.some((r) => r.def === 'quarters' && !r.built);
    if ('garrisonOver' in c) return w.units.filter((u) => u.team === this.team && u.order === 'garrison').length > c.garrisonOver;
    return t.bank.minerals > c.bankOver;
  }

  private order(w: World, o: ArmyOrder): void {
    if (o === 'recall') {
      w.issue({ type: 'recall', team: this.team });
      return;
    }
    if (o === 'assault' && w.map) {
      const goal = this.objective(w);
      if (goal) w.issue({ type: 'sendTo', team: this.team, s: goal.s, row: goal.row });
      return;
    }
    w.issue({ type: 'sendGarrison', team: this.team, dir: o === 'sendLeft' ? -1 : 1 });
  }

  /**
   * Where an Expedition bot wants its army: the Stronghold once found, else the nearest sector it hasn't explored
   * (ties: lowest index, so it is deterministic).
   */
  private objective(w: World): { s: number; row: number } | null {
    const m = w.map;
    if (!m) return null;
    const found = m.sites.find((s) => s.kind === 'stronghold' && s.discovered);
    if (found) return { s: found.sector, row: found.row };
    let best: { s: number; row: number } | null = null;
    let bestD = Infinity;
    m.sites.forEach((site, i) => {
      const d = Math.abs(site.sector) + Math.abs(site.row);
      if (!m.explored[i] && d < bestD) {
        best = { s: site.sector, row: site.row };
        bestD = d;
      }
    });
    return best;
  }

  /**
   * Keep the tower's rally point on the objective, so rooms on Deploy: Rally feed the exploration, and move units
   * already out on to it when it changes. Decided from the world alone (no controller state), so saves stay exact.
   */
  private rally(w: World, t: Tower): void {
    if (this.team !== 0 || !w.map) return;
    const goal = this.objective(w);
    if (!goal) return;
    if (t.rally?.s !== goal.s || t.rally?.row !== goal.row) w.issue({ type: 'setRally', team: this.team, s: goal.s, row: goal.row });
    if (w.units.some((u) => u.team === this.team && u.order === 'goto' && (u.dest?.s !== goal.s || u.dest?.row !== goal.row)))
      w.issue({ type: 'sendTo', team: this.team, s: goal.s, row: goal.row, who: 'out' });
  }

  private build(w: World, a: BuildAction, cell: Cell): void {
    const res = w.issue({ type: 'build', team: this.team, room: a.build, col: cell.col, floor: cell.floor });
    if (res.ok) this.built.set(`${cell.col},${cell.floor}`, a);
    if (res.ok && a.deploy) w.issue({ type: 'setDeploy', team: this.team, col: cell.col, floor: cell.floor, deploy: a.deploy });
  }

  /** Production rooms train their scripted unit, or nothing while saving (a unit in progress is finished first). */
  private reconcileTrainers(w: World, t: Tower): void {
    for (const r of t.rooms) {
      const trains = ROOMS[r.def].trains;
      if (!trains) continue;
      const want = this.saving ? null : (this.built.get(`${r.col},${r.floor}`)?.train ?? trains[0]);
      if (r.train === want) continue;
      if (want === null && r.job) continue;
      w.issue({ type: 'setTrain', team: this.team, col: r.col, floor: r.floor, unit: want });
    }
  }
}

/** One sim tick with AIs attached. */
export function stepWithAi(w: World, ais: readonly AiController[]): void {
  for (const ai of ais) ai.update(w);
  w.step();
}
