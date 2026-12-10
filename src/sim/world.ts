import { CAMP_LAYOUT, ECON, LANE, OVERTIME, RAIDS, TOWER, TRADER_LAYOUT, UNITS, type RoomId, type UnitId } from './defs.ts';
import { supplyMax } from './tower.ts';
import type { Cell } from './types.ts';
import { applyCommand } from './commands.ts';
import { Rng, fnv1a } from './rng.ts';
import { constructionSystem, economySystem } from './systems/economy.ts';
import { productionSystem } from './systems/production.ts';
import { unitSystem } from './systems/units.ts';
import { exploreSystem, tradeSystem } from './systems/explore.ts';
import { defenseSystem } from './systems/defense.ts';
import { buildScenario, type ScenarioId } from './scenario.ts';
import { generateMap, sectorCenter, sectorOf, siteAt } from './map.ts';
import { createDirector, directorSystem } from './systems/director.ts';
import type { Director, Trade } from './types.ts';
import { coreOf, createTower, exitSide, faceOf, placeRoom, removeRoom, type TowerPlacement } from './tower.ts';
import type { Deploy } from './types.ts';
import { opponent, type Command, type CommandResult, type Effect, type Room, type Team, type Tower, type TowerId, type Unit, type WorldMap } from './types.ts';

export const TICK_RATE = 20;
export const DT = 1 / TICK_RATE;

export type WorldOptions = {
  seed: number;
  /** Which teams get a tower, in Skirmish layout (team 0 on the left facing right, team 1 across the lane). */
  teams: Team[];
  /** The micro dial: 0 = tap or nothing, 1 = tapping is pointless. */
  autoCollectRate: number;
  /** Extra setup after the empty towers exist (e.g. the M2 dummy enemy). */
  scenario: ScenarioId;
  /**
   * skirmish: two towers across a lane (M3). expedition: one home tower (Core in the middle, both faces open) centred
   * in sector 0 of a generated, fogged map; `teams` is ignored.
   */
  mode: 'skirmish' | 'expedition';
  /** Expedition difficulty: multiplies raid squad sizes (RAID_SCALE in defs.ts). */
  raidScale: number;
  /** Expedition map size, in sectors each side of home (defaults: MAP.radius, MAP.depth). depth 0 is a single road. */
  mapRadius?: number;
  mapDepth?: number;
  /** Tests and sandboxes: ignore the tech tree's `requires` (everything is unlocked). */
  freeTech: boolean;
};

/** Expedition home tower: centred on x = 0, open on both sides, Core in the middle columns. */
export const EXPEDITION_HOME: TowerPlacement = { x: -TOWER.cols / 2, front: 'both', coreCol: TOWER.cols / 2 - 1 };

/** Render-only effects are kept this many ticks. */
const EFFECT_TTL = 12;

/** Skirmish layout: team 0's tower at the left facing right; team 1's across the lane, facing left, Core at the back. */
export function skirmishPlacement(team: Team): TowerPlacement {
  return team === 0
    ? { x: 0, front: 'right', coreCol: TOWER.coreCol }
    : { x: TOWER.cols + LANE.length, front: 'left', coreCol: TOWER.cols - 2 };
}

export type LoggedCommand = { tick: number; cmd: Command };

/**
 * Everything needed to resume a world exactly (save games). Plain JSON. Bump SAVE_VERSION whenever the shape of any
 * sim state type changes (Tower, Room, Unit, WorldMap, options...), so old saves are discarded instead of misread.
 */
export const SAVE_VERSION = 8;
export type WorldSnapshot = {
  version: number;
  options: WorldOptions;
  tick: number;
  rng: number;
  nextId: number;
  towers: Tower[];
  units: Unit[];
  map: WorldMap | null;
  director: Director | null;
  trade: Trade | null;
  winner: Team | null;
  victoryAt: number | null;
  commandLog: LoggedCommand[];
};

/**
 * The whole simulation: plain data + fixed-tick systems. No DOM, no wall clock, no Math.random.
 * Deterministic: the same options plus the same commands on the same ticks give the same hash().
 */
export class World {
  tick = 0;
  readonly options: WorldOptions;
  readonly rng: Rng;
  /** Every tower on the axis, in creation order. */
  readonly towers: Tower[] = [];
  /** Expedition only: sectors, sites and fog. */
  readonly map: WorldMap | null = null;
  /** Expedition only: the raid schedule. */
  director: Director | null = null;
  /** Expedition only: trading with the Trader. */
  trade: Trade | null = null;
  units: Unit[] = [];
  /** Render-only events (shots, deaths, destroyed rooms). Not part of the hash. */
  effects: Effect[] = [];
  /** Set when a Core falls; the sim freezes. */
  winner: Team | null = null;
  /** Expedition: when the player won (seconds), kept after they choose to keep playing. Null until then. */
  victoryAt: number | null = null;
  /** Every accepted command and the tick it was applied on (replays, lockstep later). */
  readonly commandLog: LoggedCommand[] = [];
  private nextId = 1;

  constructor(options: Partial<WorldOptions> = {}) {
    this.options = { seed: 1, teams: [0], autoCollectRate: ECON.autoCollectRate, scenario: 'none', mode: 'skirmish', raidScale: 1, freeTech: false, ...options };
    this.rng = new Rng(this.options.seed);
    if (this.options.mode === 'expedition') {
      this.options.teams = [0];
      this.addTower(0, EXPEDITION_HOME);
      this.map = generateMap(this.options.seed, this.options.mapRadius, this.options.mapDepth);
      for (const site of this.map.sites) {
        if (site.kind === 'camp') this.addCamp(site.sector, site.row);
        if (site.kind === 'trader') this.addSmall(2, 'trader', site.sector, site.row, TRADER_LAYOUT);
        // The Stronghold: a full hostile tower facing home, Core at its back. An AiController runs it (see Game).
        // Its units rally on the player's home.
        if (site.kind === 'stronghold') {
          const right = site.sector > 0;
          const t = this.addTower(1, { x: sectorCenter(site.sector) - TOWER.cols / 2, row: site.row, front: right ? 'left' : 'right', coreCol: right ? TOWER.cols - 2 : 0 });
          t.rally = { s: 0, row: 0 };
        }
      }
      this.director = createDirector(this);
      this.trade = { unlocked: false, rate: 1, nextDrift: 0 };
    } else for (const team of this.options.teams) this.addTower(team, skirmishPlacement(team));
    buildScenario(this, this.options.scenario);
  }

  /** A deep copy of the full sim state (render-only effects are dropped). */
  snapshot(): WorldSnapshot {
    return structuredClone({
      version: SAVE_VERSION,
      options: this.options,
      tick: this.tick,
      rng: this.rng.state,
      nextId: this.nextId,
      towers: this.towers,
      units: this.units,
      map: this.map,
      director: this.director,
      trade: this.trade,
      winner: this.winner,
      victoryAt: this.victoryAt,
      commandLog: this.commandLog,
    });
  }

  /** Rebuild a world from a snapshot. Throws if the snapshot is from another save version. */
  static fromSnapshot(snap: WorldSnapshot): World {
    if (snap.version !== SAVE_VERSION) throw new Error(`save version ${snap.version}, expected ${SAVE_VERSION}`);
    const s = structuredClone(snap);
    const w = new World({ ...s.options, scenario: 'none' });
    (w.options as WorldOptions).scenario = s.options.scenario;
    w.tick = s.tick;
    w.rng.state = s.rng;
    w.nextId = s.nextId;
    w.towers.splice(0, w.towers.length, ...s.towers);
    // Outposts share their team's home bank: one object again after the copy.
    for (const t of w.towers) if (t.kind === 'outpost') t.bank = w.tower(t.team).bank;
    (w as { map: WorldMap | null }).map = s.map;
    w.director = s.director;
    w.trade = s.trade;
    w.units = s.units;
    w.winner = s.winner;
    w.victoryAt = s.victoryAt;
    w.commandLog.splice(0, w.commandLog.length, ...s.commandLog);
    return w;
  }

  get seconds(): number {
    return this.tick / TICK_RATE;
  }

  newId(): number {
    return this.nextId++;
  }

  /** Create a tower with its Core. */
  addTower(team: Team, at: TowerPlacement): Tower {
    const t = createTower(this.newId(), team, at);
    placeRoom(t, this.newId(), 'core', at.coreCol, 0, true);
    this.towers.push(t);
    return t;
  }

  /** A raider camp (team 1) centred in a sector: a small tower that never builds. */
  addCamp(sector: number, row = 0): Tower {
    return this.addSmall(1, 'camp', sector, row, CAMP_LAYOUT);
  }

  /** A small preset tower (camp or trading post) centred in a sector. */
  private addSmall(team: Team, kind: 'camp' | 'trader', sector: number, row: number, layout: (RoomId | null)[][]): Tower {
    const t = createTower(this.newId(), team, { x: sectorCenter(sector) - TOWER.cols / 2, row, front: 'both', coreCol: 2 });
    t.kind = kind;
    t.bank = { minerals: 0, gas: 0 };
    layout.forEach((row, floor) =>
      row.forEach((def, col) => {
        if (def) placeRoom(t, this.newId(), def, col, floor, true);
      }),
    );
    this.towers.push(t);
    return t;
  }

  /** A team's first tower (its home). */
  tower(team: Team): Tower {
    const t = this.towers.find((x) => x.team === team && x.kind === 'main');
    if (!t) throw new Error(`team ${team} has no tower`);
    return t;
  }

  towerById(id: TowerId | null | undefined): Tower | undefined {
    return id == null ? undefined : this.towers.find((t) => t.id === id);
  }

  /** Apply a command now (before the next step). Accepted commands are logged. */
  issue(cmd: Command): CommandResult {
    const res = applyCommand(this, cmd);
    if (res.ok) this.commandLog.push({ tick: this.tick, cmd: structuredClone(cmd) });
    return res;
  }

  step(): void {
    if (this.winner !== null) return;
    for (const t of this.towers) {
      constructionSystem(t, DT);
      economySystem(t, DT, this.options.autoCollectRate);
    }
    defenseSystem(this, DT);
    // Units act before production, so a unit never moves on the tick it is born.
    unitSystem(this, DT);
    exploreSystem(this);
    tradeSystem(this);
    productionSystem(this, DT);
    directorSystem(this);
    this.overtime();
    this.tick++;
    if (this.effects.length) this.effects = this.effects.filter((e) => this.tick - e.tick <= EFFECT_TTL);
  }

  get inOvertime(): boolean {
    return this.options.teams.length === 2 && this.seconds >= OVERTIME.start;
  }

  /** Both sides' home Cores burn in overtime. If both fall on the same tick, the tower in better shape wins. */
  private overtime(): void {
    if (!this.inOvertime || this.winner !== null) return;
    const fallen: Team[] = [];
    for (const t of [this.tower(0), this.tower(1)]) {
      const core = coreOf(t);
      if (!core) continue;
      core.hp -= OVERTIME.burn * DT;
      if (core.hp <= 0) fallen.push(t.team);
    }
    if (fallen.length === 1) this.winner = opponent(fallen[0]);
    else if (fallen.length === 2) {
      const score = (team: Team) =>
        this.tower(team).rooms.reduce((s, r) => s + Math.max(0, r.hp), 0) + this.units.filter((u) => u.team === team).length;
      this.winner = score(0) >= score(1) ? 0 : 1;
    }
  }

  // ---- Units & damage -----------------------------------------------------------

  /** Supply in use by a tower: its living units plus units it is training. A team's number means its home tower. */
  supplyUsed(of: Team | Tower): number {
    let s = 0;
    for (const t of this.bases(of)) {
      for (const u of this.units) if (u.home === t.id) s += UNITS[u.def].supply;
      for (const r of t.rooms) if (r.job) s += UNITS[r.job.unit].supply;
    }
    return s;
  }

  /** Supply cap shared by a tower and its team's other bases. */
  supplyCap(of: Team | Tower): number {
    return this.bases(of).reduce((s, t) => s + supplyMax(t), 0);
  }

  /**
   * The towers that pool supply (and bank, and tech) with this one: a team's home and its standing Outposts.
   * Any other tower (a camp, the trading post, a fallen Outpost) is on its own.
   */
  bases(of: Team | Tower): Tower[] {
    const t = typeof of === 'number' ? this.tower(of) : of;
    const base = (x: Tower) => x.kind === 'main' || (x.kind === 'outpost' && !!coreOf(x));
    return base(t) ? this.towers.filter((x) => x.team === t.team && base(x)) : [t];
  }

  /**
   * Found an Outpost (Expedition): a second full tower for `team`, centred in a sector. It shares the home tower's
   * bank (the same object), supply and tech. Losing its Core turns it to rubble; it does not end the game.
   */
  addOutpost(team: Team, cell: Cell): Tower {
    const t = createTower(this.newId(), team, { x: sectorCenter(cell.s) - TOWER.cols / 2, row: cell.row, front: 'both', coreCol: TOWER.cols / 2 - 1 });
    t.kind = 'outpost';
    t.bank = this.tower(team).bank;
    placeRoom(t, this.newId(), 'core', t.coreCol, 0, true);
    this.towers.push(t);
    return t;
  }

  /** An Outpost whose Core fell: every room becomes rubble and its units now belong to the home tower. */
  private loseOutpost(t: Tower): void {
    for (const r of [...t.rooms]) {
      if (r.def === 'rubble') continue;
      removeRoom(t, r);
      placeRoom(t, this.newId(), 'rubble', r.col, r.floor, true);
    }
    const home = this.tower(t.team);
    for (const u of this.units) if (u.home === t.id) u.home = home.id;
    this.effects.push({ kind: 'outpostLost', tick: this.tick, x: t.x + TOWER.cols / 2, row: t.row });
  }

  /**
   * A new unit leaves a tower (default: the team's home). With a deploy of left/right it marches out of that face;
   * with 'home' it appears at the tower's centre on garrison; with none it marches out of the tower's exit face.
   * Ground units walk at floor 0; air units fly at their room's floor. Units spawned for a team count against
   * that tower's supply.
   */
  spawnUnit(def: UnitId, team: Team, floor: number, from: Tower = this.tower(team), deploy?: Deploy): Unit {
    const d = UNITS[def];
    // Rally: leave by the face on the way to the rally sector (the tower's own sector if none is set).
    const own: Cell = { s: sectorOf(from.x + TOWER.cols / 2), row: from.row };
    const dest = deploy === 'rally' ? (from.rally ?? own) : null;
    const side = deploy === 'left' || deploy === 'right' ? deploy : dest ? (dest.s < own.s ? 'left' : 'right') : exitSide(from);
    const x = deploy === 'home' ? from.x + TOWER.cols / 2 : faceOf(from, side);
    const u: Unit = {
      id: this.newId(),
      def,
      team,
      x,
      px: x,
      row: from.row,
      dir: side === 'right' ? 1 : -1,
      dest,
      crossing: null,
      home: from.team === team ? from.id : null,
      order: deploy === 'home' ? 'garrison' : dest ? 'goto' : 'march',
      alt: d.air ? floor + 0.5 : 0,
      depth: this.rng.next(),
      hp: d.hp,
      cooldown: 0,
      target: null,
      raid: null,
      pace: null,
    };
    this.units.push(u);
    return u;
  }

  /** A raider (team 1, no home) appears at `x` on `row`, bound for the sector `dest`. */
  spawnRaider(def: UnitId, x: number, row: number, dest: Cell, raid: number, pace: number): Unit {
    const d = UNITS[def];
    const u: Unit = {
      id: this.newId(),
      def,
      team: 1,
      x,
      px: x,
      row,
      dir: sectorCenter(dest.s) < x ? -1 : 1,
      dest,
      crossing: null,
      home: null,
      order: 'goto',
      alt: d.air ? RAIDS.flyerAlt : 0,
      depth: this.rng.next(),
      hp: d.hp,
      cooldown: 0,
      target: null,
      raid,
      pace,
    };
    this.units.push(u);
    return u;
  }

  /** Damage a room; at 0 hp it becomes rubble, and a fallen Core ends the game. A team's number means its home tower. */
  /**
   * Expedition: after winning, play on. The fallen Stronghold's remaining rooms collapse to rubble and its units
   * scatter; raids, camps and the rest of the map carry on. The win stays recorded in `victoryAt`.
   */
  keepPlaying(): void {
    this.winner = null;
    for (const t of this.towers) {
      if (t.team !== 1 || t.kind !== 'main') continue;
      for (const r of [...t.rooms]) {
        if (r.def === 'rubble') continue;
        removeRoom(t, r);
        placeRoom(t, this.newId(), 'rubble', r.col, r.floor, true);
      }
      for (const u of this.units) if (u.home === t.id) u.hp = 0;
    }
  }

  damageRoom(of: Team | Tower, room: Room, amount: number): void {
    const t = typeof of === 'number' ? this.tower(of) : of;
    if (room.hp <= 0) return;
    room.hp -= amount;
    if (room.hp > 0) return;
    this.effects.push({ kind: 'destroyed', tick: this.tick, team: t.team, x: t.x, row: t.row, col: room.col, floor: room.floor });
    removeRoom(t, room);
    if (room.def === 'campCore') return this.destroyCamp(t);
    if (room.def === 'core' && t.kind === 'outpost') return this.loseOutpost(t);
    if (room.def === 'core') {
      // A side's Core falling ends the game. (A neutral tower's Core just becomes rubble.)
      const winner = opponent(t.team);
      if (winner !== null) {
        this.winner = winner;
        if (winner === 0 && this.map && this.victoryAt === null) this.victoryAt = this.seconds;
        return;
      }
    }
    placeRoom(t, this.newId(), 'rubble', room.col, room.floor, true);
  }

  /** A camp whose Core fell is gone: no more raids from it, loot for the player, slower raids on that side. */
  private destroyCamp(t: Tower): void {
    this.towers.splice(this.towers.indexOf(t), 1);
    const centre = t.x + TOWER.cols / 2;
    const sector = sectorOf(centre);
    const site = this.map && siteAt(this.map, sector, t.row);
    if (site) site.claimed = true;
    const gained = { minerals: RAIDS.campLoot, gas: 0 };
    const home = this.towers.find((x) => x.team === 0 && x.kind === 'main');
    if (home) {
      home.bank.minerals += gained.minerals;
      home.income.minerals += gained.minerals;
    }
    if (this.director) this.director.campsDown++;
    this.effects.push({ kind: 'campDestroyed', tick: this.tick, x: centre, row: t.row, sector, gained });
  }

  stepSeconds(s: number): void {
    const n = Math.round(s * TICK_RATE);
    for (let i = 0; i < n; i++) this.step();
  }

  /** Fingerprint of the full sim state. */
  hash(): string {
    return fnv1a(
      JSON.stringify({
        tick: this.tick,
        rng: this.rng.state,
        id: this.nextId,
        towers: this.towers,
        units: this.units,
        map: this.map,
        director: this.director,
        trade: this.trade,
        winner: this.winner,
        victoryAt: this.victoryAt,
      }),
    );
  }
}

/** Rebuild a world from options + a command log, stepping to `ticks`. */
export function replay(options: Partial<WorldOptions>, log: readonly LoggedCommand[], ticks: number): World {
  const w = new World(options);
  let i = 0;
  while (w.tick < ticks) {
    while (i < log.length && log[i].tick === w.tick) w.issue(log[i++].cmd);
    w.step();
  }
  while (i < log.length && log[i].tick === w.tick) w.issue(log[i++].cmd);
  return w;
}
