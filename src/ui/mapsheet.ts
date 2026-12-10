/**
 * The Map sheet (Expedition, key M): the whole grid of sectors, north at the top. Tap a sector to pick it, then
 * Look (the view goes there), Send (every unit at home travels there), Rally (the tower you are building in sends
 * new units there) or Found an Outpost. The grid is built once per map; cells update only when their state changes.
 */
import { OUTPOST, TOWER } from '../sim/defs.ts';
import { cellIndex, cellName, sectorOf } from '../sim/map.ts';
import { visibleSectors } from '../sim/systems/explore.ts';
import type { Cell } from '../sim/types.ts';
import { SITE_ICON } from '../render/renderer.ts';
import type { Game } from '../game.ts';

export class MapSheet {
  private readonly root = document.querySelector<HTMLElement>('#map')!;
  private readonly grid = document.querySelector<HTMLElement>('#map-grid')!;
  private readonly info = document.querySelector<HTMLElement>('#map-info')!;
  private readonly game: Game;
  private builtFor = '';
  private key = '';
  private pick: Cell = { s: 0, row: 0 };

  constructor(game: Game) {
    this.game = game;
    document.querySelector('#map-btn')!.addEventListener('click', () => this.toggle());
    document.querySelector('#map-close')!.addEventListener('click', () => this.toggle(false));
    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) return this.toggle(false);
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-s]');
      if (el) {
        this.pick = { s: Number(el.dataset.s), row: Number(el.dataset.row) };
        this.key = '';
        return this.update();
      }
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act === 'look') {
        game.look(this.pick);
        this.toggle(false);
      } else if (act === 'send') game.sendTo(this.pick);
      else if (act === 'rally') game.setRally(this.pick);
      else if (act === 'found') {
        if (game.found(this.pick)) this.toggle(false);
      }
      this.key = '';
      this.update();
    });
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      if ((e.key === 'm' || e.key === 'M') && game.started && game.world.map) this.toggle();
      else if (e.key === 'Escape') this.toggle(false);
    });
  }

  get isOpen(): boolean {
    return this.root.classList.contains('open');
  }

  toggle(open = !this.isOpen): void {
    if (open && !this.game.world.map) return;
    this.root.classList.toggle('open', open);
    if (open) {
      // Start on the sector in view.
      this.pick = { s: Math.max(-this.game.world.map!.radius, Math.min(this.game.world.map!.radius, sectorOf(this.game.tower.x + TOWER.cols / 2))), row: this.game.viewRow };
      this.key = '';
      this.update();
    }
  }

  /** Call every frame; does nothing while closed or while nothing changed. */
  update(): void {
    const g = this.game;
    const m = g.world.map;
    document.querySelector<HTMLElement>('#map-btn')!.hidden = !m;
    if (!this.isOpen || !m) return;
    const shape = `${m.radius}x${m.depth}:${g.world.options.seed}`;
    if (this.builtFor !== shape) {
      this.builtFor = shape;
      this.key = '';
      let html = '';
      for (let row = m.depth; row >= -m.depth; row--) {
        for (let s = -m.radius; s <= m.radius; s++) html += `<button class="cell" data-s="${s}" data-row="${row}"><b></b><i></i></button>`;
      }
      this.grid.innerHTML = html;
      this.grid.style.setProperty('--cols', String(m.radius * 2 + 1));
    }
    const vis = visibleSectors(g.world);
    const d = g.world.director;
    const mine = new Map<number, string>();
    for (const t of g.bases) mine.set(cellIndex(m, sectorOf(t.x + TOWER.cols / 2), t.row), t === g.tower ? 'cur' : 'base');
    const units = new Array<number>(m.sites.length).fill(0);
    for (const u of g.world.units) {
      if (u.team !== g.team || u.hp <= 0) continue;
      const s = sectorOf(u.x), row = u.crossing ? u.crossing.to : u.row;
      if (Math.abs(s) <= m.radius) units[cellIndex(m, s, row)]++;
    }
    const raid = d?.warned ? cellIndex(m, d.from.s, d.from.row) : -1;
    const found = g.foundError(this.pick);
    const key = JSON.stringify([m.explored, m.sites.map((x) => [x.discovered, x.claimed]), vis, [...mine], units, raid, this.pick, g.viewRow, found, g.tower.rally]);
    if (key === this.key) return;
    this.key = key;
    for (const el of this.grid.querySelectorAll<HTMLElement>('.cell')) {
      const s = Number(el.dataset.s), row = Number(el.dataset.row);
      const i = cellIndex(m, s, row);
      const site = m.sites[i];
      const base = mine.get(i);
      const look = base ? { icon: '⌂', color: base === 'cur' ? '#ffd36b' : '#7ab8ff' } : site.discovered && site.kind !== 'empty' && site.kind !== 'home' ? SITE_ICON[site.kind] : null;
      const b = el.querySelector('b')!;
      b.textContent = look?.icon ?? '';
      b.style.color = look?.color ?? '';
      el.querySelector('i')!.textContent = units[i] ? String(units[i]) : '';
      el.classList.toggle('fog', !m.explored[i]);
      el.classList.toggle('seen', vis[i]);
      el.classList.toggle('done', !base && site.claimed && ['cache', 'camp', 'survivors'].includes(site.kind));
      el.classList.toggle('raid', i === raid);
      el.classList.toggle('pick', s === this.pick.s && row === this.pick.row);
      el.classList.toggle('row', row === g.viewRow);
      el.classList.toggle('rally', !!g.tower.rally && g.tower.rally.s === s && g.tower.rally.row === row);
    }
    // The picked sector: what is there, and what you can do.
    const p = this.pick;
    const i = cellIndex(m, p.s, p.row);
    const site = m.sites[i];
    const base = mine.get(i);
    const what = base
      ? base === 'cur' ? 'Your tower (building here)' : 'Your Outpost'
      : !m.explored[i] ? 'Unexplored'
      : site.discovered ? (site.kind === 'empty' || site.kind === 'home' ? 'Open ground' : SITE_ICON[site.kind].label + (site.claimed ? ' (done)' : ''))
      : 'Explored';
    const garrison = g.world.units.filter((u) => u.team === g.team && u.order === 'garrison').length;
    this.info.innerHTML = `
      <p><b>${cellName(p)}</b> · ${what}${units[i] ? ` · ${units[i]} of your units` : ''}${i === raid ? ' · <span class="bad">raid coming from here</span>' : ''}</p>
      <div class="acts">
        <button data-act="look">Look</button>
        <button data-act="send" ${garrison ? '' : 'disabled'} title="Every unit at home travels here">Send ${garrison || ''}</button>
        <button data-act="rally" title="Rooms of the tower you are building in that are on Deploy: Rally send new units here">Rally</button>
        <button data-act="found" ${found ? 'disabled' : ''} title="${found ?? `Found an Outpost here (${OUTPOST.cost.minerals} minerals)`}">Outpost ${OUTPOST.cost.minerals}◆</button>
      </div>
      ${found && !base ? `<p class="dim small">Outpost: ${found}</p>` : ''}`;
  }
}
