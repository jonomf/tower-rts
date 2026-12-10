/** DOM HUD: top bar, build palette, selected-room panel, toasts, help. Rebuilt cheaply each frame via text diffing. */
import { ECON, EXPEDITION_ONLY, MERGE_MULT, PALETTE, ROOMS, TRADE, UNITS, type Cost, type UnitId } from '../sim/defs.ts';
import { tradeOffer } from '../sim/systems/explore.ts';
import { recordRun, runStats } from './runs.ts';
import { roomLocked, unitLocked } from '../sim/tech.ts';
import { TechTree } from './techtree.ts';
import { MapSheet } from './mapsheet.ts';
import { cellName } from '../sim/map.ts';
import { cellOfTower } from '../sim/systems/director.ts';
import { bufferCap, canAfford, coreOf, defaultDeploy, groupOf, mergeGroups, openSidesAt, removalError, roomAt, roomRate } from '../sim/tower.ts';
import { DEFAULT_MATCH, type Game, type GameMode, type MatchConfig } from '../game.ts';
import { SCRIPTS } from '../ai/scripts.ts';
import type { AiLevel } from '../ai/types.ts';
import type { Deploy } from '../sim/types.ts';
import { clearSave, describeSave, loadSave } from './save.ts';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

export class Hud {
  private readonly minerals = $('#minerals');
  private readonly gas = $('#gas');
  private readonly supply = $('#supply');
  private readonly clock = $('#clock');
  private readonly pauseBtn = $<HTMLButtonElement>('#pause');
  private readonly speedBtn = $<HTMLButtonElement>('#speed');
  private readonly postureBtn = $<HTMLButtonElement>('#posture');
  private readonly palette = $('#palette');
  private readonly panel = $('#panel');
  private readonly toast = $('#toast');
  private readonly help = $('#help');
  private readonly gameover = $('#gameover');
  private shownWinner: number | null = null;
  private readonly buttons = new Map<string, HTMLButtonElement>();
  private panelKey = '';
  private readonly game: Game;
  private readonly tech: TechTree;
  private readonly map: MapSheet;

  constructor(game: Game) {
    this.game = game;
    this.tech = new TechTree(game);
    this.map = new MapSheet(game);
    for (const id of PALETTE) {
      const d = ROOMS[id];
      const b = document.createElement('button');
      b.className = 'build';
      b.style.setProperty('--room', d.color);
      b.innerHTML = `<span class="name">${d.name}</span><span class="cost">${costHtml(d.cost)}</span><span class="lock"></span>`;
      b.title = `${d.name}: ${d.blurb} (${d.buildTime}s)`;
      b.addEventListener('click', () => game.togglePlacing(id));
      this.palette.append(b);
      this.buttons.set(id, b);
    }
    this.pauseBtn.addEventListener('click', () => game.togglePause());
    this.speedBtn.addEventListener('click', () => game.rotateSpeed());
    this.postureBtn.addEventListener('click', () => game.togglePosture());
    $('#debug').addEventListener('click', () => (game.debug = !game.debug));
    $('#help-btn').addEventListener('click', () => this.help.classList.toggle('open'));
    $('#help-close').addEventListener('click', () => this.help.classList.remove('open'));
    $('#new-game').addEventListener('click', () => {
      this.help.classList.remove('open');
      this.openMenu();
    });
    this.buildMenu();
    this.panel.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act === 'recall') return game.recall();
      if (act === 'sell-minerals') return game.trade('minerals');
      if (act === 'sell-gas') return game.trade('gas');
      if (act === 'send-left') return game.send(-1);
      if (act === 'send-right') return game.send(1);
      if (act === 'map') return this.map.toggle(true);
      const s = game.selected;
      if (!act || !s) return;
      if (act.startsWith('deploy:')) game.setDeploy(s, act.slice(7) as Deploy);
      if (act === 'collect') game.collect(s);
      if (act === 'remove') game.demolishOrCancel(s);
      if (act.startsWith('train:')) {
        const u = act.slice(6);
        game.setTrain(s, u === 'off' ? null : (u as UnitId));
      }
      this.panelKey = '';
    });
    $('#again').addEventListener('click', () => game.start());
    $('#keep-playing').addEventListener('click', () => game.keepPlaying());
    $('#to-menu').addEventListener('click', () => {
      clearSave(); // ending a won run here: nothing left to continue
      this.gameover.classList.remove('open');
      this.openMenu();
    });
  }

  // ---- Start menu -------------------------------------------------------------

  private readonly menu = $('#menu');
  private choice: MatchConfig = loadChoice();

  /** Called just before the menu opens over a running match (main.ts saves it). */
  onBeforeMenu: () => void = () => {};

  private openMenu(): void {
    this.onBeforeMenu();
    this.game.started = false;
    this.refreshContinue();
    this.menu.classList.add('open');
  }

  /** Show "Continue" when there is a save to resume. */
  private refreshContinue(): void {
    const s = loadSave();
    const btn = $<HTMLButtonElement>('#continue');
    btn.hidden = !s;
    if (s) btn.innerHTML = `Continue <span>${describeSave(s)}</span>`;
    set($('#start'), s ? 'New game' : 'Start');
  }

  private buildMenu(): void {
    const opponents = [
      ...Object.values(SCRIPTS).map((sc) => ({ id: sc.id, name: sc.name, blurb: sc.blurb })),
      { id: 'dummy', name: 'Target dummy', blurb: 'A tower that never fights back. For practice.' },
    ];
    const levels: { id: AiLevel; name: string; blurb: string }[] = [
      { id: 'relaxed', name: 'Relaxed', blurb: 'The AI never taps to collect, so its economy runs at 40%.' },
      { id: 'steady', name: 'Steady', blurb: 'The AI collects now and then: about 70% economy.' },
      { id: 'sharp', name: 'Sharp', blurb: 'The AI collects everything. You’ll need to tap too.' },
    ];
    const group = <T extends string>(sel: string, items: { id: T; name: string; blurb: string }[], get: () => T, set: (id: T) => void) => {
      const el = $(sel);
      const render = () => {
        el.innerHTML = items
          .map((o) => `<button data-id="${o.id}" class="${get() === o.id ? 'on' : ''}"><b>${o.name}</b><span>${o.blurb}</span></button>`)
          .join('');
      };
      el.addEventListener('click', (e) => {
        const id = (e.target as HTMLElement).closest<HTMLElement>('[data-id]')?.dataset.id as T | undefined;
        if (!id) return;
        set(id);
        render();
        $('#level-wrap').classList.toggle('off', this.choice.opponent === 'dummy');
      });
      render();
      return render;
    };
    const raidLevels: { id: AiLevel; name: string; blurb: string }[] = [
      { id: 'relaxed', name: 'Relaxed', blurb: 'Smaller raids (about 70% size). Room to learn.' },
      { id: 'steady', name: 'Steady', blurb: 'Standard raids. Expect to need turrets and a garrison.' },
      { id: 'sharp', name: 'Sharp', blurb: 'Bigger raids (130%). You’ll need to tap everything.' },
    ];
    const modes: { id: GameMode; name: string; blurb: string }[] = [
      { id: 'expedition', name: 'Expedition', blurb: 'One tower in fogged country. Hold off raids, explore, and destroy the hidden Stronghold.' },
      { id: 'skirmish', name: 'Skirmish', blurb: 'Two towers, one lane. Destroy the enemy Core.' },
    ];
    const syncMode = () => {
      const exp = this.choice.mode === 'expedition';
      $('#skirmish-opts').classList.toggle('hidden', exp);
      $('#expedition-opts').classList.toggle('hidden', !exp);
      renderLevels();
      renderRaidLevels();
      $('#level-wrap').classList.toggle('off', this.choice.opponent === 'dummy');
    };
    group('#modes', modes, () => this.choice.mode, (id) => {
      this.choice.mode = id;
      syncMode();
    });
    group('#opponents', opponents, () => this.choice.opponent, (id) => (this.choice.opponent = id));
    const renderLevels = group('#levels', levels, () => this.choice.level, (id) => (this.choice.level = id));
    const renderRaidLevels = group('#raid-levels', raidLevels, () => this.choice.level, (id) => (this.choice.level = id));
    syncMode();
    $('#continue').addEventListener('click', () => {
      const s = loadSave();
      this.menu.classList.remove('open');
      if (s) {
        try {
          this.game.resume(s);
          return;
        } catch {
          clearSave();
        }
      }
      this.game.start(this.choice);
    });
    this.refreshContinue();
    $('#start').addEventListener('click', () => {
      saveChoice(this.choice);
      this.menu.classList.remove('open');
      this.game.start(this.choice);
    });
  }

  update(): void {
    const g = this.game;
    const t = g.tower;
    set(this.minerals, String(Math.floor(t.bank.minerals)));
    set(this.gas, String(Math.floor(t.bank.gas)));
    set(this.supply, `${g.world.supplyUsed(g.team)}/${g.world.supplyCap(t)}`);
    this.map.update();
    const s = Math.floor(g.world.seconds);
    set(this.clock, `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
    this.clock.classList.toggle('overtime', g.world.inOvertime);
    const build = t.posture === 'build';
    set(this.postureBtn, build ? 'Build' : 'Army');
    this.postureBtn.classList.toggle('on', build);
    this.postureBtn.title = build
      ? 'Build posture: no new units (saving for rooms). Click for Army. (B)'
      : 'Army posture: rooms train units. Click for Build to pause all training. (B)';
    set(this.pauseBtn, g.paused ? '▶' : '❚❚');
    this.pauseBtn.classList.toggle('on', g.paused);
    set(this.speedBtn, `${g.speed}×`);

    for (const [id, b] of this.buttons) {
      const d = ROOMS[id as keyof typeof ROOMS];
      b.classList.toggle('active', g.placing === id);
      b.hidden = !g.world.map && EXPEDITION_ONLY.includes(id as keyof typeof ROOMS);
      b.classList.toggle('poor', !canAfford(t.bank, d.cost));
      const need = roomLocked(g.world, g.team, id as keyof typeof ROOMS);
      b.classList.toggle('locked', !!need);
      set(b.querySelector<HTMLElement>('.lock')!, need ? `needs ${ROOMS[need].name}` : '');
    }
    this.tech.update();

    if (g.toast) {
      set(this.toast, g.toast.text);
      this.toast.className = `show ${g.toast.kind}`;
      this.toast.style.opacity = String(Math.min(1, (2.5 - g.toast.age) * 2));
    } else this.toast.className = '';

    this.updatePanel();
    this.updateGameOver();
  }

  private updateGameOver(): void {
    const w = this.game.world;
    if (w.winner === this.shownWinner) return;
    this.shownWinner = w.winner;
    if (w.winner === null) {
      this.gameover.classList.remove('open');
      return;
    }
    const s = Math.floor(w.seconds);
    const time = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    const won = w.winner === this.game.team;
    const stats = $('#gameover-stats');
    if (w.map) {
      // Expedition: the run summary, and the best run so far (kept in this browser).
      const run = runStats(w);
      const { best, isBest } = recordRun(run);
      const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t) % 60).padStart(2, '0')}`;
      $('#gameover-title').textContent = won ? 'Victory! The Stronghold has fallen' : run.won ? 'Your Core fell (after your victory)' : 'Defeat: your Core fell';
      $('#gameover-detail').textContent = won
        ? `You won in ${time}. End the run here, or keep playing on this map.`
        : run.won
          ? `You won at ${mmss(w.victoryAt!)} and played on until ${time}.`
          : `You held out for ${time}.`;
      const row = (k: string, v: string | number) => `<div><span>${k}</span><b>${v}</b></div>`;
      stats.innerHTML =
        row('Sectors explored', `${run.explored} / ${w.map.sites.length}`) +
        row('Raids repelled', run.repelled) +
        row('Camps destroyed', run.camps) +
        row('Rooms built', run.rooms) +
        row('Score', run.score) +
        `<div class="best"><span>${isBest ? 'New best!' : 'Best score'}</span><b>${best.score}</b></div>`;
      stats.hidden = false;
      set($('#again'), won ? 'End: new run' : 'New run');
      set($('#to-menu'), won ? 'End: menu' : 'Menu');
    } else {
      $('#gameover-title').textContent = won ? 'Victory! Enemy Core destroyed' : 'Defeat: your Core fell';
      $('#gameover-detail').textContent = won ? `Took ${time}. Core HP left: ${Math.ceil(coreOf(this.game.tower)?.hp ?? 0)}.` : `You held out for ${time}.`;
      stats.hidden = true;
      set($('#again'), 'Rematch');
      set($('#to-menu'), 'Change opponent');
    }
    this.gameover.classList.toggle('won', won || (!!w.map && w.victoryAt !== null));
    $('#keep-playing').hidden = !this.game.canKeepPlaying;
    if (!this.game.canKeepPlaying) clearSave(); // a finished match isn't resumable
    this.gameover.classList.add('open');
  }

  /** Nothing selected: a summary of the whole tower. */
  private updateSummary(): void {
    const g = this.game;
    const t = g.tower;
    const auto = g.world.options.autoCollectRate;
    const full = { minerals: ECON.coreRate.minerals, gas: ECON.coreRate.gas };
    const untapped = { ...full };
    let ready = 0;
    for (const grp of mergeGroups(t)) {
      const p = ROOMS[grp[0].def].produces;
      if (!p || !grp[0].built) continue;
      const rate = roomRate(t, grp[0]) * grp.length;
      full[p.res] += rate;
      untapped[p.res] += rate * auto;
      if (grp.reduce((a, m) => a + m.buffer, 0) >= bufferCap(roomRate(t, grp[0])) * grp.length * 0.5) ready++;
    }
    const used = g.world.supplyUsed(g.team);
    const max = g.world.supplyCap(t);
    const counts = new Map<string, number>();
    for (const u of g.world.units) if (u.team === g.team) counts.set(u.def, (counts.get(u.def) ?? 0) + 1);
    const army = [...counts].map(([id, n]) => `${n} ${UNITS[id as UnitId].name}${n > 1 ? 's' : ''}`).join(', ') || 'none';
    const has = (def: string) => t.rooms.some((r) => r.def === def);
    const exp = !!g.world.map;
    const out = g.world.units.filter((u) => u.team === g.team && u.order !== 'garrison').length;
    const home = g.world.units.filter((u) => u.team === g.team && u.order === 'garrison').length;
    const explored = g.world.map ? g.world.map.explored.filter(Boolean).length : 0;
    const hint = t.posture === 'build' && has('barracks')
      ? 'Build posture: no new units. Switch to Army to train again.'
      : !has('mine')
      ? 'Build Mines, then tap them to collect.'
      : !has('barracks') && !has('hangar')
        ? 'Build a Barracks to train units.'
        : ready > 0
          ? `${ready === 1 ? 'A producer is' : `${ready} producers are`} filling up: tap to collect.`
          : t.rooms.some((r) => ROOMS[r.def].trains && r.built && !r.job && r.train) && used >= max - 1
            ? 'Supply is full: build Quarters.'
            : exp && out === 0 && home > 0
              ? 'Open the Map (M) and send the garrison somewhere to explore.'
              : 'Tap a room for details.';
    const rate = (n: number) => n.toFixed(1);
    const html = `
      <div class="info">
        <div class="head" style="--room:#4b516e"><b>${t.kind === 'outpost' ? `Outpost at ${cellName(cellOfTower(t))}` : 'Your tower'}</b>${g.bases.length > 1 ? ` <span class="dim">(${g.bases.length} towers)</span>` : ''}</div>
        <p><i class="m">◆</i> ${rate(full.minerals)}/s <span class="dim">(${rate(untapped.minerals)} untapped)</span></p>
        ${full.gas > 0 ? `<p><i class="g">▲</i> ${rate(full.gas)}/s <span class="dim">(${rate(untapped.gas)} untapped)</span></p>` : ''}
      </div>
      <div class="ctrl">
        <p><i class="s">☗</i> Supply ${used} / ${max}</p>
        <p>Army: ${army}${exp ? ` <span class="dim">(${home} home, ${out} out)</span>` : ''}</p>
        ${exp ? `<p>Explored ${explored}/${g.world.map!.sites.length} · Raids repelled ${g.world.director?.repelled ?? 0}</p>` : ''}
        <p class="hint">${hint}</p>
      </div>`;
    // Buttons are built once per layout and only enabled/disabled after that (never rebuilt on a timer).
    const trading = !!g.world.trade?.unlocked;
    const key = exp ? (trading ? 'summary:exp:trade' : 'summary:exp') : 'summary';
    if (this.panelKey !== key) {
      this.panelKey = key;
      this.panel.innerHTML = `<div class="summary${trading ? ' has-trade' : ''}"><div class="sum-text"></div>${
        trading
          ? `<div class="acts trade" title="The Trader's rate changes every minute">
              <button data-act="sell-minerals"></button>
              <button data-act="sell-gas"></button>
            </div>`
          : ''
      }${
        exp
          ? `<div class="acts orders">
              <button data-act="map" title="The whole map: send units, set a rally point, found an Outpost (M)">Map…</button>
              <button data-act="recall" title="Every unit comes home">Recall</button>
            </div>`
          : ''
      }</div>`;
    }
    const el = this.panel.querySelector('.sum-text')!;
    if (el.innerHTML !== html) el.innerHTML = html;
    for (const b of this.panel.querySelectorAll<HTMLButtonElement>('.orders button')) {
      if (b.dataset.act === 'recall') b.disabled = out === 0;
    }
    if (trading) {
      const offer = tradeOffer(g.world.trade!.rate);
      const [sellM, sellG] = this.panel.querySelectorAll<HTMLButtonElement>('.trade button');
      setHtml(sellM, `${TRADE.mineralsIn}<i class="m">◆</i> → ${offer.gas}<i class="g">▲</i>`);
      setHtml(sellG, `${TRADE.gasIn}<i class="g">▲</i> → ${offer.minerals}<i class="m">◆</i>`);
      sellM.disabled = t.bank.minerals < TRADE.mineralsIn;
      sellG.disabled = t.bank.gas < TRADE.gasIn;
    }
  }

  private updatePanel(): void {
    const g = this.game;
    const s = g.selected;
    const r = s && roomAt(g.tower, s.col, s.floor);
    if (!r) {
      this.updateSummary();
      return;
    }
    const d = ROOMS[r.def];
    const group = groupOf(g.tower, r);
    const lines: string[] = [];
    if (!r.built) {
      lines.push(`Building… ${Math.floor((r.progress / d.buildTime) * 100)}% (${Math.ceil(d.buildTime - r.progress)}s left)`);
    } else if (d.produces) {
      const rate = roomRate(g.tower, r) * group.length;
      const buf = group.reduce((a, m) => a + m.buffer, 0);
      const cap = bufferCap(roomRate(g.tower, r)) * group.length;
      lines.push(`${rate.toFixed(1)} ${d.produces.res}/s${group.length > 1 ? ` (merged ×${group.length}: +${Math.round((MERGE_MULT[group.length] / group.length - 1) * 100)}%)` : ''}`);
      lines.push(`Ready: ${Math.floor(buf)} / ${Math.floor(cap)} · auto ${Math.round(g.world.options.autoCollectRate * 100)}%`);
    } else if (d.supply) {
      lines.push(`+${Math.floor(d.supply * MERGE_MULT[group.length])} supply${group.length > 1 ? ` (merged ×${group.length})` : ''}`);
    } else if (r.def === 'core') {
      lines.push(`HP ${Math.ceil(r.hp)} / ${d.hp} · +${ECON.coreRate.minerals} minerals/s`);
    } else if (d.heals) {
      lines.push(`Heals units at home: +${d.heals} hp/s each`);
    } else if (d.requires && !d.turret && !d.trains && !d.produces && !d.supply) {
      lines.push('Tech room: see the Tech sheet (T) for what it unlocks.');
    } else if (d.turret) {
      const open = openSidesAt(g.tower, r.col, r.floor);
      lines.push(`Hits ${d.turret.hitsAir ? 'air' : 'ground'} units within ${d.turret.range} cells · ${Math.round(d.turret.damage / d.turret.cooldown)} dmg/s`);
      lines.push(open.length ? `Covers: ${open.join(' and ')}` : '<span class="why">Blocked: a room stands between it and the edge</span>');
    }
    let trainHtml = '';
    let deployHtml = '';
    if (r.built && d.trains) {
      if (r.job) {
        const u = UNITS[r.job.unit];
        lines.push(`Training ${u.name}: ${Math.floor((r.job.progress / u.trainTime) * 100)}%`);
      } else if (!r.train) lines.push('Paused');
      else {
        const why = {
          minerals: 'Waiting for <i class="m">◆</i> minerals',
          gas: `Waiting for <i class="g">▲</i> gas${g.tower.rooms.some((x) => x.def === 'refinery') ? '' : ' (build a Refinery)'}`,
          supply: 'Waiting for <i class="s">☗</i> supply (build Quarters)',
          posture: 'Paused: Build posture',
          tech: `Needs a ${ROOMS[unitLocked(g.world, g.team, r.train) ?? 'workshop'].name} (it was lost)`,
        }[r.waiting ?? 'minerals'];
        lines.push(why);
      }
      trainHtml = `<div class="acts train">${d.trains
        .map((id) => {
          const u = UNITS[id];
          const need = unitLocked(g.world, g.team, id);
          if (need) return `<button disabled class="locked" title="${u.blurb}">${u.name}<span class="cost">needs ${ROOMS[need].name}</span></button>`;
          return `<button data-act="train:${id}" class="${r.train === id ? 'on' : ''}" title="${u.blurb}">${u.name}<span class="cost">${costHtml(u.cost)}</span><span class="cost">${u.supply} supply</span></button>`;
        })
        .join('')}<button data-act="train:off" class="${r.train ? '' : 'on'}">Pause</button></div>`;
      if (g.tower.front === 'both') {
        const dep = r.deploy ?? defaultDeploy(g.tower);
        const opt = (id: Deploy, label: string) => `<button data-act="deploy:${id}" class="${dep === id ? 'on' : ''}">${label}</button>`;
        deployHtml = g.world.map
          ? `<p class="sub">Deploy new units</p><div class="acts deploy">${opt('home', 'Home')}${opt('rally', `Rally${g.tower.rally ? ` (${cellName(g.tower.rally)})` : ''}`)}</div>`
          : `<p class="sub">Deploy new units</p><div class="acts deploy">${opt('left', '◀ Left')}${opt('home', 'Home')}${opt('right', 'Right ▶')}</div>`;
      }
    }
    if (r.built && r.hp < d.hp && d.hp > 0) lines.push(`Damaged: ${Math.ceil(r.hp)} / ${d.hp} HP`);
    const removeErr = removalError(g.tower, r);
    const refund = r.built
      ? { minerals: Math.floor(r.paid.minerals * ECON.demolishRefund), gas: Math.floor(r.paid.gas * ECON.demolishRefund) }
      : r.paid;
    const canCollect = r.built && !!d.produces && group.some((m) => m.buffer >= 1);
    // Only rebuild the panel's buttons when its structure changes. Rebuilding on every progress tick
    // replaced a button between mousedown and mouseup, which swallowed clicks.
    const linesHtml = lines.map((l) => `<p>${l}</p>`).join('');
    const locks = (d.trains ?? []).map((id) => unitLocked(g.world, g.team, id));
    const key = JSON.stringify([r.id, r.built, removeErr, canCollect, group.length, r.train, r.deploy, g.tower.posture, locks, g.tower.rally, g.tower.id]);
    if (key === this.panelKey) {
      this.setLines(linesHtml);
      return;
    }
    this.panelKey = key;
    const removeLabel = r.def === 'core' || r.def === 'rubble' ? '' : `${r.built ? 'Demolish' : 'Cancel'} <span class="cost">+${costHtml(refund)}</span>`;
    const actsHtml =
      d.produces || removeLabel
        ? `<div class="acts">
        ${d.produces ? `<button data-act="collect" ${canCollect ? '' : 'disabled'}>Collect</button>` : ''}
        ${removeLabel ? `<button data-act="remove" ${removeErr ? `disabled title="${removeErr}"` : ''}>${removeLabel}</button>` : ''}
      </div>`
        : '';
    this.panel.innerHTML = `
      <div class="info">
        <div class="head" style="--room:${d.color}"><b>${d.name}</b></div>
        <p class="blurb">${d.blurb}</p>
        <div class="lines"></div>
        ${deployHtml}
        ${removeErr && r.def !== 'core' && r.def !== 'rubble' ? `<p class="why">${removeErr}</p>` : ''}
      </div>
      <div class="ctrl">${trainHtml}${actsHtml}</div>`;
    this.setLines(linesHtml);
  }

  private setLines(html: string): void {
    const el = this.panel.querySelector('.lines');
    if (el && el.innerHTML !== html) el.innerHTML = html;
  }
}

const CHOICE_KEY = 'tower-rts.match';

function loadChoice(): MatchConfig {
  try {
    const c = JSON.parse(localStorage.getItem(CHOICE_KEY) ?? 'null');
    if (c && (c.opponent === 'dummy' || SCRIPTS[c.opponent]) && ['relaxed', 'steady', 'sharp'].includes(c.level))
      return { ...c, mode: c.mode === 'skirmish' ? 'skirmish' : 'expedition' };
  } catch {
    // storage unavailable: fall through to the default
  }
  return { ...DEFAULT_MATCH };
}

function saveChoice(c: MatchConfig): void {
  try {
    localStorage.setItem(CHOICE_KEY, JSON.stringify(c));
  } catch {
    // not fatal
  }
}

function costHtml(c: Cost): string {
  const parts = [];
  if (c.minerals) parts.push(`<i class="m">◆</i>${c.minerals}`);
  if (c.gas) parts.push(`<i class="g">▲</i>${c.gas}`);
  return parts.join(' ') || 'free';
}

function setHtml(el: HTMLElement, html: string): void {
  if (el.dataset.html !== html) {
    el.dataset.html = html;
    el.innerHTML = html;
  }
}

function set(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}
