/** The only way to change the world. Player input, AI and (later) the network all come through here. */
import { roomLocked, unitLocked } from './tech.ts';
import { ECON, OUTPOST, ROOMS, TOWER, TRADE, UNITS, type Cost } from './defs.ts';
import { cellIndex, inMap, sectorOf, siteAt } from './map.ts';
import { tradeOffer } from './systems/explore.ts';
import { buildCost, canAfford, defaultDeploy, groupOf, placeRoom, placementError, removalError, removeRoom, roomAt } from './tower.ts';
import type { Cell, Command, CommandResult, Room, Team } from './types.ts';
import type { World } from './world.ts';

const fail = (reason: string): CommandResult => ({ ok: false, reason });

/** Why an Outpost can't be founded in a sector right now (null if it can). Also used by the map sheet. */
export function foundError(w: World, team: Team, c: Cell): string | null {
  const m = w.map;
  if (!m || !inMap(m, c.s, c.row)) return 'No such sector';
  const site = siteAt(m, c.s, c.row)!;
  if (!m.explored[cellIndex(m, c.s, c.row)] || !site.discovered) return 'Explore that sector first';
  if (w.towers.some((t) => t.row === c.row && sectorOf(t.x + TOWER.cols / 2) === c.s)) return 'There is already a tower there';
  if (!OUTPOST.on.includes(site.kind)) return 'Can’t build there';
  if ((site.kind === 'cache' || site.kind === 'survivors') && !site.claimed) return 'Something is still there: reach its centre first';
  if (!w.units.some((u) => u.team === team && u.hp > 0 && !u.crossing && u.row === c.row && sectorOf(u.x) === c.s)) return 'One of your units must be standing there';
  if (!canAfford(w.tower(team).bank, OUTPOST.cost)) return 'Not enough minerals';
  return null;
}

/** Cost of a production room's unfinished job (refunded when the job is dropped). */
const jobRefund = (r: Room): Cost => (r.job ? { ...UNITS[r.job.unit].cost } : { minerals: 0, gas: 0 });

export function applyCommand(w: World, cmd: Command): CommandResult {
  if (cmd.type === 'recall' || cmd.type === 'sendGarrison') return orderUnits(w, cmd);
  if (cmd.type === 'trade') {
    const home = w.towers.find((x) => x.team === cmd.team && x.kind === 'main');
    if (!home || !w.trade?.unlocked) return fail('Find the Trader first');
    const offer = tradeOffer(w.trade.rate);
    if (cmd.sell === 'minerals') {
      if (home.bank.minerals < TRADE.mineralsIn) return fail('Not enough minerals');
      home.bank.minerals -= TRADE.mineralsIn;
      home.bank.gas += offer.gas;
      return { ok: true, gained: { minerals: 0, gas: offer.gas } };
    }
    if (home.bank.gas < TRADE.gasIn) return fail('Not enough gas');
    home.bank.gas -= TRADE.gasIn;
    home.bank.minerals += offer.minerals;
    return { ok: true, gained: { minerals: offer.minerals, gas: 0 } };
  }
  if (cmd.type === 'sendTo') {
    if (!w.map || !inMap(w.map, cmd.s, cmd.row)) return fail('No such sector');
    let n = 0;
    for (const u of w.units) {
      if (u.team !== cmd.team || u.home === null || u.order !== (cmd.who === 'out' ? 'goto' : 'garrison')) continue;
      u.order = 'goto';
      u.dest = { s: cmd.s, row: cmd.row };
      n++;
    }
    return n ? { ok: true } : fail(cmd.who === 'out' ? 'No units out' : 'No units at home');
  }
  if (cmd.type === 'found') {
    const err = foundError(w, cmd.team, { s: cmd.s, row: cmd.row });
    if (err) return fail(err);
    const bank = w.tower(cmd.team).bank;
    bank.minerals -= OUTPOST.cost.minerals;
    bank.gas -= OUTPOST.cost.gas;
    w.addOutpost(cmd.team, { s: cmd.s, row: cmd.row });
    return { ok: true };
  }
  if (cmd.type === 'keepPlaying') {
    if (!w.map || w.winner !== cmd.team || cmd.team !== 0) return fail('Nothing to continue');
    w.keepPlaying();
    return { ok: true };
  }
  const t = cmd.tower == null ? w.towers.find((x) => x.team === cmd.team && x.kind === 'main') : w.towerById(cmd.tower);
  if (!t) return fail(cmd.tower == null ? 'No such team' : 'No such tower');
  if (t.team !== cmd.team) return fail('Not your tower');
  if ((t.kind === 'main' || t.kind === 'outpost') && !t.rooms.some((r) => r.def === 'core')) return fail('That tower has fallen');
  if (cmd.type === 'setRally') {
    if (!w.map || !inMap(w.map, cmd.s, cmd.row)) return fail('No such sector');
    t.rally = { s: cmd.s, row: cmd.row };
    return { ok: true };
  }

  switch (cmd.type) {
    case 'build': {
      const d = ROOMS[cmd.room];
      if (!d || !d.buildable) return fail('Can’t build that');
      if (w.winner !== null) return fail('The game is over');
      const need = roomLocked(w, t.team, cmd.room);
      if (need) return fail(`Needs a ${ROOMS[need].name} first`);
      const err = placementError(t, cmd.room, cmd.col, cmd.floor);
      if (err) return fail(err);
      const cost = buildCost(t, cmd.room, cmd.col, cmd.floor);
      if (!canAfford(t.bank, cost)) return fail(cost.gas > t.bank.gas ? 'Not enough gas' : 'Not enough minerals');
      const rubble = roomAt(t, cmd.col, cmd.floor);
      if (rubble) removeRoom(t, rubble);
      t.bank.minerals -= cost.minerals;
      t.bank.gas -= cost.gas;
      const r = placeRoom(t, w.newId(), cmd.room, cmd.col, cmd.floor, d.buildTime <= 0);
      r.paid = cost;
      return { ok: true };
    }

    case 'cancel': {
      const r = roomAt(t, cmd.col, cmd.floor);
      if (!r) return fail('Nothing there');
      if (r.built) return fail('Already built');
      const err = removalError(t, r);
      if (err) return fail(err);
      removeRoom(t, r);
      t.bank.minerals += r.paid.minerals;
      t.bank.gas += r.paid.gas;
      return { ok: true, gained: { ...r.paid } };
    }

    case 'demolish': {
      const r = roomAt(t, cmd.col, cmd.floor);
      if (!r) return fail('Nothing there');
      if (!r.built) return fail('Still building (cancel instead)');
      const err = removalError(t, r);
      if (err) return fail(err);
      const job = jobRefund(r);
      const gained = {
        minerals:
          Math.floor(r.paid.minerals * ECON.demolishRefund) + Math.floor(ROOMS[r.def].produces?.res === 'minerals' ? r.buffer : 0) + job.minerals,
        gas: Math.floor(r.paid.gas * ECON.demolishRefund) + Math.floor(ROOMS[r.def].produces?.res === 'gas' ? r.buffer : 0) + job.gas,
      };
      removeRoom(t, r);
      t.bank.minerals += gained.minerals;
      t.bank.gas += gained.gas;
      return { ok: true, gained };
    }

    case 'collect': {
      const r = roomAt(t, cmd.col, cmd.floor);
      const p = r && ROOMS[r.def].produces;
      if (!r || !p) return fail('Nothing to collect');
      let total = 0;
      for (const m of groupOf(t, r)) {
        total += m.buffer;
        m.buffer = 0;
      }
      if (total <= 0) return fail('Nothing to collect');
      t.bank[p.res] += total;
      t.income[p.res] += total;
      return { ok: true, gained: { minerals: p.res === 'minerals' ? total : 0, gas: p.res === 'gas' ? total : 0 } };
    }

    case 'setTrain': {
      const r = roomAt(t, cmd.col, cmd.floor);
      const trains = r && ROOMS[r.def].trains;
      if (!r || !trains) return fail('This room doesn’t train units');
      if (cmd.unit !== null && !trains.includes(cmd.unit)) return fail(`${ROOMS[r.def].name} can’t train that`);
      if (r.train === cmd.unit) return fail('Already set');
      const need = cmd.unit && unitLocked(w, t.team, cmd.unit);
      if (need) return fail(`Needs a ${ROOMS[need].name} first`);
      // Switching or pausing drops the job in progress, refunded in full.
      const refund = jobRefund(r);
      t.bank.minerals += refund.minerals;
      t.bank.gas += refund.gas;
      r.job = null;
      r.train = cmd.unit;
      return { ok: true, gained: refund };
    }

    case 'setPosture': {
      if (cmd.posture !== 'army' && cmd.posture !== 'build') return fail('Unknown posture');
      if (t.posture === cmd.posture) return fail('Already set');
      t.posture = cmd.posture;
      return { ok: true };
    }

    case 'setDeploy': {
      const r = roomAt(t, cmd.col, cmd.floor);
      if (!r || !ROOMS[r.def].trains) return fail('This room doesn’t train units');
      if (!['home', 'left', 'right', 'rally'].includes(cmd.deploy)) return fail('Unknown deploy');
      if (cmd.deploy === 'rally' && !w.map) return fail('No map to rally on');
      if ((r.deploy ?? defaultDeploy(t)) === cmd.deploy) return fail('Already set');
      r.deploy = cmd.deploy;
      return { ok: true };
    }
  }
}

/** Recall and Send act on units, not on a room. */
function orderUnits(w: World, cmd: Extract<Command, { type: 'recall' | 'sendGarrison' }>): CommandResult {
  let n = 0;
  for (const u of w.units) {
    if (u.team !== cmd.team || u.home === null) continue;
    if (cmd.type === 'recall') {
      if (u.order === 'garrison') continue;
      u.order = 'garrison';
    } else {
      if (u.order !== 'garrison') continue;
      u.order = 'march';
      u.dir = cmd.dir;
    }
    n++;
  }
  if (n === 0) return fail(cmd.type === 'recall' ? 'No units are out' : 'No units at home');
  return { ok: true };
}
