import type { Cost, RoomId, SiteKind, UnitId } from './defs.ts';

/** 0: the player. 1: hostile to the player. 2: neutral (a trader; at war with no one). */
export type Team = 0 | 1 | 2;
export const PLAYER: Team = 0;
export const ENEMY: Team = 1;
export const NEUTRAL: Team = 2;

/** Whether two teams fight each other. Only the player and the hostile team do. */
export const hostile = (a: Team, b: Team): boolean => (a === 0 && b === 1) || (a === 1 && b === 0);

/** The other side of the war (Skirmish win rule): 0 ↔ 1. Neutral has no opponent. */
export const opponent = (t: Team): Team | null => (t === 0 ? 1 : t === 1 ? 0 : null);

export type RoomInstId = number;

export type Room = {
  id: RoomInstId;
  def: RoomId;
  /** Leftmost column, counted from the tower's left edge (world-oriented: no mirroring). */
  col: number;
  floor: number;
  w: number;
  hp: number;
  built: boolean;
  /** Seconds of construction done. */
  progress: number;
  /** Uncollected output (producers only). */
  buffer: number;
  /** What was paid, for refunds. */
  paid: Cost;
  /** Production rooms: the unit this room keeps training (null = paused). */
  train: UnitId | null;
  /** Production rooms: the unit in progress (already paid for). */
  job: { unit: UnitId; progress: number } | null;
  /** Production rooms: where new units go. null = the tower's default (see defaultDeploy). */
  deploy: Deploy | null;
  /** Production rooms: why no unit is in training right now (set each tick), or null if one is. */
  waiting: Waiting | null;
  /** Defense rooms: seconds until the next shot. */
  cooldown: number;
};

/** Why a production room isn't training: short of a resource, out of supply, Build posture, or its tech room is gone. */
export type Waiting = 'minerals' | 'gas' | 'supply' | 'posture' | 'tech';

/** army: production rooms train as usual. build: no room starts a new unit (one in progress finishes). */
export type Posture = 'army' | 'build';

/** Where a production room sends new units: hold at the home tower, or march out of its left or right face. */
/** 'rally' sends new units to the tower's rally sector (Expedition); left/right march out of that face. */
export type Deploy = 'home' | 'left' | 'right' | 'rally';
/** A sector of the Expedition map: column `s` (east is +) and `row` (north is +). Home is 0,0. */
export type Cell = { s: number; row: number };

/** garrison: hold at the home tower and defend its sector. march: walk in `dir`, fight, hold at the map edge. */
/** garrison: defend the home tower · march: walk on in `dir` · goto: travel to `dest`, attack a hostile tower there, else hold it. */
export type Order = 'garrison' | 'march' | 'goto';

export type UnitInstId = number;

export type Unit = {
  id: UnitInstId;
  def: UnitId;
  team: Team;
  /** Position on the world axis, in cells (a tower spans [tower.x, tower.x + TOWER.cols)). */
  x: number;
  /** x at the start of the last tick (render interpolation). */
  px: number;
  /** Which east-west road (map row) the unit is on. 0 outside the Expedition. */
  row: number;
  /** Walking direction on the axis. */
  dir: 1 | -1;
  /** Order 'goto': the sector to reach. */
  dest: Cell | null;
  /** Changing row at a crossroads: the row it will arrive in and the seconds left. It can't fight or be hit meanwhile. */
  crossing: { to: number; left: number } | null;
  /** The tower that trained this unit (it counts against that tower's supply), or null (raiders, test spawns). */
  home: TowerId | null;
  order: Order;
  /** Height in floors (0 for ground units). */
  alt: number;
  /** 0..1 visual spread across the lane's depth (no gameplay effect). */
  depth: number;
  hp: number;
  cooldown: number;
  target: Target | null;
  /** Raiders: which raid this unit belongs to. */
  raid: number | null;
  /** Raiders: speed cap while marching (the squad's slowest unit), so a raid arrives together. */
  pace: number | null;
};

/** The raid director's state (Expedition). */
export type Director = {
  /** Tick the next raid launches, where it starts, and which of the player's towers it goes for. */
  nextAt: number;
  from: Cell;
  target: TowerId;
  /** The warning for the next raid has been given. */
  warned: boolean;
  /** Origins of the last two raids, as "s,row" (never three in a row from one place). */
  recent: string[];
  /** Raids launched, raids whose units have all died, and ids of raids still alive. */
  raids: number;
  repelled: number;
  live: number[];
  /** Raids launched in the last (growing) phase. */
  late: number;
  /** Camps the player has destroyed (each slows the raids). */
  campsDown: number;
};

export type TowerId = number;

export type Target = { kind: 'unit'; id: UnitInstId } | { kind: 'room'; tower: TowerId; id: RoomInstId };

/** Which side of a tower faces danger: where its units leave from and where attackers are expected. */
export type Front = 'left' | 'right' | 'both';
export type Side = 'left' | 'right';

/** Render-only events produced by the sim (not hashed). */
export type Effect =
  | {
      kind: 'shot';
      tick: number;
      row: number;
      team: Team;
      fx: number;
      falt: number;
      /** Unit target: world position. */
      tx: number;
      talt: number;
      /** Room target (drawn at the room instead of tx/talt). `x` is the tower's x; `side` is the face that was hit. */
      room: { x: number; side: Side; col: number; floor: number; w: number } | null;
    }
  | { kind: 'destroyed'; tick: number; team: Team; x: number; row: number; col: number; floor: number }
  | { kind: 'died'; tick: number; x: number; row: number; alt: number; team: Team }
  /** Expedition: a player unit entered a sector and found its site. */
  | { kind: 'discovered'; tick: number; sector: number; row: number; site: SiteKind }
  /** Expedition: a cache was looted at axis position x. */
  | { kind: 'loot'; tick: number; x: number; row: number; gained: Cost }
  /** Expedition: survivors joined the player at x. */
  | { kind: 'survivors'; tick: number; x: number; row: number; count: number }
  /** Expedition: a raid will launch from `side` in `seconds`. */
  | { kind: 'traderMet'; tick: number; x: number; row: number; gained: Cost }
  | { kind: 'warning'; tick: number; from: Cell; target: TowerId; seconds: number }
  | { kind: 'raid'; tick: number; from: Cell; target: TowerId; size: number }
  | { kind: 'repelled'; tick: number; count: number }
  | { kind: 'outpostLost'; tick: number; x: number; row: number }
  | { kind: 'campDestroyed'; tick: number; x: number; row: number; sector: number; gained: Cost };

export type Tower = {
  id: TowerId;
  team: Team;
  /** Left edge on the world axis, in cells. Faces are at x (left) and x + TOWER.cols (right). */
  x: number;
  /** Map row (Expedition); 0 otherwise. */
  row: number;
  /** Where rooms on Deploy: Rally send new units (Expedition). */
  rally: Cell | null;
  /** Leftmost column of the Core (on floor 0). */
  coreCol: number;
  front: Front;
  /** main: a full tower with a Core. camp: a small raider camp (Expedition); destroyed with its campCore. trader: the neutral trading post. */
  kind: 'main' | 'outpost' | 'camp' | 'trader';
  posture: Posture;
  bank: Cost;
  rooms: Room[];
  /** grid[floor][col] = room id or null. */
  grid: (RoomInstId | null)[][];
  /** Lifetime totals, for stats and tests. */
  income: Cost;
};

/** `tower` picks one of the team's towers; omitted, the command goes to the team's first (home) tower. */
type TowerRef = { team: Team; tower?: TowerId };

export type Command =
  | (TowerRef & { type: 'build'; room: RoomId; col: number; floor: number })
  | (TowerRef & { type: 'cancel'; col: number; floor: number })
  | (TowerRef & { type: 'demolish'; col: number; floor: number })
  | (TowerRef & { type: 'collect'; col: number; floor: number })
  | (TowerRef & { type: 'setTrain'; col: number; floor: number; unit: UnitId | null })
  | (TowerRef & { type: 'setDeploy'; col: number; floor: number; deploy: Deploy })
  | (TowerRef & { type: 'setPosture'; posture: Posture })
  /** Every unit of the team that has a home tower goes back to garrison it. */
  /** Sell minerals for gas, or gas for minerals, at the Trader's current rate (once met). */
  | { type: 'trade'; team: Team; sell: 'minerals' | 'gas' }
  | { type: 'recall'; team: Team }
  /** Expedition: units of the team travel to a sector (attack a hostile tower there, else hold it): every unit at home
   *  (the default), or every unit already out on a goto order (to move a field army on). */
  | { type: 'sendTo'; team: Team; s: number; row: number; who?: 'home' | 'out' }
  /** Expedition: where this tower's rooms on Deploy: Rally send their new units. */
  | (TowerRef & { type: 'setRally'; s: number; row: number })
  /** Expedition: found an Outpost in a sector (explored, no tower there, one of your units standing in it). */
  | { type: 'found'; team: Team; s: number; row: number }
  /** Expedition: the winner chooses to keep playing after the Stronghold has fallen. */
  | { type: 'keepPlaying'; team: Team }
  /** Every garrisoned unit of the team marches out in `dir`. */
  | { type: 'sendGarrison'; team: Team; dir: 1 | -1 };

export type CommandResult = { ok: true; gained?: Cost } | { ok: false; reason: string };

/** One sector's point of interest (Expedition). */
export type Site = {
  sector: number;
  row: number;
  kind: SiteKind;
  /** A player unit has entered the sector. */
  discovered: boolean;
  /** Caches: already looted. */
  claimed: boolean;
  /** Caches: what's inside. */
  loot: Cost;
};

/** The Expedition map: a grid of sectors, columns -radius..radius by rows -depth..depth. Arrays are indexed by cellIndex(). */
export type WorldMap = {
  radius: number;
  depth: number;
  sites: Site[];
  /** Terrain seen at least once (fog lifted). */
  explored: boolean[];
};

/** Trading state (Expedition). `rate` multiplies what a sale pays out. */
export type Trade = { unlocked: boolean; rate: number; nextDrift: number };
