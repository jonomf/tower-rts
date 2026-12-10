import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAP, OUTPOST, SITES, UNITS, type SiteKind } from '../src/sim/defs.ts';
import { cellIndex, generateMap, sectorCenter, sectorOf, siteAt } from '../src/sim/map.ts';
import { visibleSectors } from '../src/sim/systems/explore.ts';
import { cellOfTower } from '../src/sim/systems/director.ts';
import type { Cell, CommandResult } from '../src/sim/types.ts';
import { World } from '../src/sim/world.ts';

const why = (r: CommandResult) => (r.ok ? '' : r.reason);
const run = (w: World, seconds: number) => {
  for (let i = 0; i < seconds * 20 && w.winner === null; i++) w.step();
};
/** First seed whose map has `kind` at the given sector. */
function seedWith(kind: SiteKind, at: Cell, also: (m: ReturnType<typeof generateMap>) => boolean = () => true): number {
  for (let seed = 1; seed < 3000; seed++) {
    const m = generateMap(seed);
    if (siteAt(m, at.s, at.row)!.kind === kind && also(m)) return seed;
  }
  throw new Error(`no seed with ${kind} at ${at.s},${at.row}`);
}
/** A quiet world: no raids for an hour. */
function quiet(seed: number): World {
  const w = new World({ mode: 'expedition', seed });
  w.director!.nextAt = 20 * 3600;
  return w;
}
const here = (u: { x: number; row: number }): Cell => ({ s: sectorOf(u.x), row: u.row });

test('the map is a grid: 9 x 7 sectors, home in the middle, its four neighbours explored', () => {
  const w = new World({ mode: 'expedition', seed: 3 });
  const m = w.map!;
  assert.equal(m.sites.length, 63);
  assert.deepEqual([m.radius, m.depth], [MAP.radius, MAP.depth]);
  const explored = m.sites.filter((_, i) => m.explored[i]).map((x) => `${x.sector},${x.row}`).sort();
  assert.deepEqual(explored, ['-1,0', '0,-1', '0,0', '0,1', '1,0']);
  assert.deepEqual(visibleSectors(w), m.explored);
  assert.ok(w.towers.every((t) => siteAt(m, cellOfTower(t).s, t.row) !== undefined));
});

test('sendTo: the garrison walks to the column, changes row at a crossroads, explores on the way and holds the sector', () => {
  const seed = seedWith('empty', { s: 1, row: 1 }, (m) => siteAt(m, 1, 0)!.kind === 'empty');
  const w = quiet(seed);
  const u = w.spawnUnit('trooper', 0, 0, w.tower(0), 'home');
  assert.match(why(w.issue({ type: 'sendTo', team: 0, s: 9, row: 0 })), /No such sector/);
  assert.ok(w.issue({ type: 'sendTo', team: 0, s: 1, row: 1 }).ok);
  assert.deepEqual([u.order, u.dest], ['goto', { s: 1, row: 1 }]);
  // East along the home road to the near crossroads of column 1...
  const walk = (sectorCenter(1) - MAP.cross) / UNITS.trooper.speed;
  run(w, Math.ceil(walk) + 1);
  assert.ok(u.crossing && u.crossing.to === 1, 'changing row');
  assert.ok(Math.abs(u.x - (sectorCenter(1) - MAP.cross)) < 1e-6);
  assert.equal(w.map!.explored[cellIndex(w.map!, 1, 1)], true, 'not there yet, but seen from next door');
  // ...then north: one sector's walk.
  run(w, Math.ceil(MAP.sector / UNITS.trooper.speed) + 1);
  assert.deepEqual(here(u), { s: 1, row: 1 });
  assert.equal(u.crossing, null);
  assert.equal(w.map!.explored[cellIndex(w.map!, 1, 1)], true);
  assert.equal(siteAt(w.map!, 1, 1)!.discovered, true);
  run(w, 20);
  assert.ok(Math.abs(u.x - sectorCenter(1)) < 1e-6, 'holding the middle of the sector');
  // Recall brings it home across rows.
  assert.ok(w.issue({ type: 'recall', team: 0 }).ok);
  run(w, 60);
  assert.deepEqual(here(u), { s: 0, row: 0 });
  assert.ok(Math.abs(u.x) < 1e-6);
});

test('units on different rows never fight; a unit changing row can neither hit nor be hit', () => {
  const w = quiet(3);
  const a = w.spawnUnit('trooper', 0, 0, w.tower(0), 'home');
  const foe = w.spawnRaider('trooper', 1, 1, { s: 0, row: 1 }, 7, 1);
  run(w, 5);
  assert.deepEqual([a.hp, foe.hp], [UNITS.trooper.hp, UNITS.trooper.hp]);
  const b = w.spawnRaider('trooper', 0.5, 0, { s: 0, row: 0 }, 8, 1);
  b.crossing = { to: 0, left: 3 };
  run(w, 2);
  assert.deepEqual([a.hp, b.hp], [UNITS.trooper.hp, UNITS.trooper.hp]);
  run(w, 5);
  assert.ok(a.hp < UNITS.trooper.hp || b.hp < UNITS.trooper.hp, 'once it has arrived they fight');
});

test('Deploy: Rally sends new units to the tower\'s rally sector', () => {
  const w = quiet(3);
  const t = w.tower(0);
  t.bank = { minerals: 1000, gas: 0 };
  w.issue({ type: 'build', team: 0, room: 'barracks', col: 0, floor: 0 });
  run(w, 16);
  assert.ok(w.issue({ type: 'setDeploy', team: 0, col: 0, floor: 0, deploy: 'rally' }).ok, 'a room can be set to Rally');
  w.issue({ type: 'setTrain', team: 0, col: 0, floor: 0, unit: null });
  assert.ok(w.issue({ type: 'setRally', team: 0, s: -1, row: -1 }).ok);
  const u = w.spawnUnit('trooper', 0, 0, t, 'rally');
  assert.deepEqual([u.order, u.dest, u.dir, u.x], ['goto', { s: -1, row: -1 }, -1, t.x]);
  run(w, 60);
  assert.deepEqual(here(u), { s: -1, row: -1 });
  // A field army can be moved on: 'out' re-targets units on a goto order, and leaves the garrison alone.
  const g = w.spawnUnit('trooper', 0, 0, t, 'home');
  assert.ok(w.issue({ type: 'sendTo', team: 0, s: 1, row: -1, who: 'out' }).ok);
  assert.deepEqual([u.dest, g.order], [{ s: 1, row: -1 }, 'garrison']);
  run(w, 60);
  assert.deepEqual(here(u), { s: 1, row: -1 });
});

test('survivors join once: free units that walk home and garrison it', () => {
  const seed = seedWith('survivors', { s: 0, row: 1 });
  const w = quiet(seed);
  const scout = w.spawnUnit('scout', 0, 0, w.tower(0), 'home');
  w.issue({ type: 'sendTo', team: 0, s: 0, row: 1 });
  run(w, 40);
  const joined = w.units.filter((u) => u !== scout);
  assert.deepEqual(joined.map((u) => u.def), SITES.survivors);
  assert.ok(joined.every((u) => u.order === 'garrison' && u.home === w.tower(0).id));
  run(w, 60);
  assert.ok(joined.every((u) => u.row === 0 && Math.abs(u.x) < 1e-6), 'they came home');
  assert.equal(w.units.length, 1 + SITES.survivors.length, 'only once');
});

test('raids on the grid: they arrive from another row and attack the home tower', () => {
  const w = new World({ mode: 'expedition', seed: 3 });
  w.director!.from = { s: 0, row: w.map!.depth };
  run(w, 151);
  const raiders = w.units.filter((u) => u.raid === 1);
  assert.ok(raiders.length >= 3 && raiders.every((u) => u.row === w.map!.depth && u.dest!.row === 0));
  const hp = () => w.tower(0).rooms.reduce((s, r) => s + r.hp, 0);
  const before = hp();
  run(w, 200);
  assert.ok(hp() < before || w.winner === 1, 'they reached the tower and hit it');
});

// ---- Outposts ----------------------------------------------------------------------

function withScoutAt(cell: Cell, kind: SiteKind = 'empty') {
  const w = quiet(seedWith(kind, cell));
  const home = w.tower(0);
  home.bank = { minerals: 1000, gas: 0 };
  const u = w.spawnUnit('trooper', 0, 0, home, 'home');
  const found = () => w.issue({ type: 'found', team: 0, s: cell.s, row: cell.row });
  const arrive = () => {
    u.order = 'goto';
    u.dest = cell;
    u.x = u.px = sectorCenter(cell.s) + 1;
    u.row = cell.row;
    w.step();
  };
  return { w, home, u, found, arrive };
}

test('founding an Outpost: explored sector, no tower there, a unit standing in it, 300 minerals', () => {
  const cell = { s: 2, row: -1 };
  const { w, home, found, arrive } = withScoutAt(cell);
  assert.match(why(found()), /Explore that sector first/);
  arrive();
  home.bank.minerals = 100;
  assert.match(why(found()), /Not enough minerals/);
  home.bank.minerals = 1000;
  assert.ok(found().ok);
  const post = w.towers.find((t) => t.kind === 'outpost')!;
  assert.deepEqual(cellOfTower(post), cell);
  assert.equal(home.bank.minerals, 1000 - OUTPOST.cost.minerals);
  assert.match(why(found()), /already a tower there/);
  assert.match(why(w.issue({ type: 'found', team: 0, s: 0, row: 0 })), /already a tower there/);
  const camp = w.map!.sites.find((s) => s.kind === 'camp')!;
  assert.equal(w.issue({ type: 'found', team: 0, s: camp.sector, row: camp.row }).ok, false, 'not on a living camp');
});

test('an Outpost is a tower you build in: shared bank, supply and tech with home', () => {
  const { w, home, found, arrive } = withScoutAt({ s: 1, row: 1 });
  arrive();
  found();
  const post = w.towers.find((t) => t.kind === 'outpost')!;
  assert.equal(post.bank, home.bank, 'one bank');
  const bank = home.bank.minerals;
  assert.ok(w.issue({ type: 'build', team: 0, tower: post.id, room: 'barracks', col: 0, floor: 0 }).ok);
  assert.equal(home.bank.minerals, bank - 150);
  assert.match(why(w.issue({ type: 'build', team: 0, tower: post.id, room: 'gunNest', col: 5, floor: 0 })), /Needs a Barracks/);
  run(w, 16);
  assert.ok(w.issue({ type: 'build', team: 0, tower: home.id, room: 'gunNest', col: 5, floor: 0 }).ok, 'tech counts across towers');
  assert.equal(w.supplyCap(home), 12);
  assert.equal(w.supplyCap(post), 12);
  run(w, 30);
  const trained = w.units.filter((u) => u.home === post.id);
  assert.ok(trained.length >= 2 && trained.every((u) => u.row === 1), 'its Barracks trains units there');
  assert.equal(w.supplyUsed(home), w.units.length + 1, 'pooled: every unit plus the one in training');
  // The bank survives a save as one object.
  const copy = World.fromSnapshot(w.snapshot());
  assert.equal(copy.towers.find((t) => t.kind === 'outpost')!.bank, copy.tower(0).bank);
  assert.equal(copy.hash(), w.hash());
});

test('losing an Outpost\'s Core turns it to rubble; the run goes on, and raids can target it', () => {
  const { w, home, found, arrive } = withScoutAt({ s: -1, row: 1 });
  arrive();
  found();
  const post = w.towers.find((t) => t.kind === 'outpost')!;
  const u = w.spawnUnit('trooper', 0, 0, post, 'home');
  w.director!.target = post.id;
  w.director!.from = { s: -w.map!.radius, row: 1 };
  w.director!.nextAt = w.tick + 20;
  run(w, 2);
  assert.ok(w.units.some((x) => x.raid === 1 && x.dest!.s === -1 && x.dest!.row === 1), 'a raid bound for the Outpost');
  w.damageRoom(post, post.rooms.find((r) => r.def === 'core')!, 1e9);
  assert.equal(w.winner, null);
  assert.ok(post.rooms.every((r) => r.def === 'rubble'));
  assert.equal(u.home, home.id, 'its units now belong to home');
  assert.match(why(w.issue({ type: 'build', team: 0, tower: post.id, room: 'mine', col: 0, floor: 0 })), /has fallen/);
  assert.equal(w.supplyCap(home), 6);
  run(w, 120);
  assert.ok(w.units.filter((x) => x.raid === 1).every((x) => x.dest!.s === 0 && x.dest!.row === 0), 'the raiders move on to home');
});
