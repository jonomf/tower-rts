import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAP, SITES, TOWER } from '../src/sim/defs.ts';
import { generateMap, sectorCenter, sectorOf, siteAt } from '../src/sim/map.ts';
import { World } from '../src/sim/world.ts';
import { coreOf } from '../src/sim/tower.ts';

test('sectorOf: sector s spans [s*14 - 7, s*14 + 7)', () => {
  assert.equal(sectorOf(0), 0);
  assert.equal(sectorOf(-7), 0);
  assert.equal(sectorOf(6.99), 0);
  assert.equal(sectorOf(7), 1);
  assert.equal(sectorOf(-7.01), -1);
  assert.equal(sectorOf(sectorCenter(-4)), -4);
});

test('generation guarantees hold over 200 seeds', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const m = generateMap(seed);
    const R = MAP.radius, D = MAP.depth;
    assert.equal(m.sites.length, (2 * R + 1) * (2 * D + 1));
    const dist = (x: { sector: number; row: number }) => Math.abs(x.sector) + Math.abs(x.row);
    const where = (k: string) => m.sites.filter((x) => x.kind === k);
    assert.equal(siteAt(m, 0, 0)!.kind, 'home');
    assert.deepEqual(m.sites.map((x) => siteAt(m, x.sector, x.row)), m.sites, 'siteAt finds every site by sector and row');
    const [sh] = where('stronghold');
    assert.equal(where('stronghold').length, 1, `seed ${seed}: one stronghold`);
    assert.ok(dist(sh) >= SITES.stronghold[0] && dist(sh) <= SITES.stronghold[1], `seed ${seed}: stronghold at ${dist(sh)}`);
    const [tr] = where('trader');
    assert.equal(where('trader').length, 1, `seed ${seed}: one trader`);
    assert.ok(dist(tr) >= SITES.trader[0] && dist(tr) <= SITES.trader[1], `seed ${seed}: trader at ${dist(tr)}`);
    assert.ok(where('cache').some((x) => dist(x) <= SITES.cacheWithin), `seed ${seed}: a cache within 2`);
    assert.ok(!where('camp').some((x) => dist(x) <= SITES.noCampWithin), `seed ${seed}: no camp at distance 1`);
    assert.ok(where('camp').length <= SITES.maxCamps);
    for (const c of where('cache')) {
      const scale = 1 + SITES.cacheLoot.perSector * (dist(c) - 1);
      assert.ok(c.loot.minerals >= Math.round(SITES.cacheLoot.min * scale) && c.loot.minerals <= Math.round(SITES.cacheLoot.max * scale));
    }
    assert.ok(m.sites.every((x, i) => m.explored[i] === dist(x) <= MAP.startExplored));
    assert.ok(m.sites.every((x) => x.discovered === (dist(x) === 0)));
  }
});

test('a map of depth 0 is a single road (the old strip)', () => {
  const m = generateMap(9, 5, 0);
  assert.equal(m.sites.length, 11);
  assert.ok(m.sites.every((x) => x.row === 0));
});

test('the same seed gives the same map; different seeds vary', () => {
  assert.deepEqual(generateMap(42), generateMap(42));
  const layouts = new Set(Array.from({ length: 20 }, (_, i) => generateMap(i + 1).sites.map((s) => s.kind[0]).join('')));
  assert.ok(layouts.size > 15);
});

test('an Expedition world: one home tower centred in sector 0, open both ways, Core in the middle', () => {
  const w = new World({ mode: 'expedition', seed: 3 });
  // P3: camps are small hostile towers, so count main towers and camps separately.
  // P4: the Stronghold is a second main tower (team 1), facing home with its Core at the back.
  assert.deepEqual(w.towers.filter((t) => t.kind === 'main').map((t) => t.team), [0, 1]);
  const sh = w.tower(1);
  const shSector = Math.round((sh.x + 3) / MAP.sector);
  assert.equal(siteAt(w.map!, shSector, sh.row)!.kind, 'stronghold');
  assert.equal(sh.front, shSector > 0 ? 'left' : 'right');
  assert.equal(coreOf(sh)!.col, shSector > 0 ? 4 : 0);
  assert.deepEqual(sh.rally, { s: 0, row: 0 }, 'its units rally on the player\'s home');
  assert.equal(w.towers.filter((t) => t.kind === 'camp').length, w.map!.sites.filter((x) => x.kind === 'camp').length);
  const home = w.tower(0);
  assert.equal(home.x + TOWER.cols / 2, 0);
  assert.equal(home.front, 'both');
  assert.deepEqual([coreOf(home)!.col, coreOf(home)!.w], [2, 2]);
  assert.deepEqual(w.map, generateMap(3));
  w.stepSeconds(10);
  assert.equal(w.inOvertime, false);
});
