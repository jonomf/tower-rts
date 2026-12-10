# Tower RTS: design (first pass; numbers are starting points for balance sweeps)

## Pitch
Two towers, one lane. Build a Fallout Shelter-style cross-section of rooms: economy, supply, production, defense, research.
Units train on their own and march on the enemy. Your only weapon is the shape of your tower, so read what's coming and rebuild to counter it.

## Core loop
1. Collect resources (tap rooms, or let them auto-collect slowly).
2. Spend them on rooms. Placement matters: lane-side rooms are armor, and merged rooms are efficient.
3. Production rooms train their selected unit on repeat while you have the supply and the bank to pay.
4. Waves clash in the lane. Survivors chew into the enemy tower face, room by room.
5. Watch the enemy composition, then swap production, add defenses, and research counters.
Win: destroy the enemy Core. Overtime: from 5:00 both Cores burn 10 hp/s, so a match ends by 7:30; if both fall on the same tick, the tower with more room hp left wins.

## Tower
- Grid 6 wide × 8 high. Columns run left to right on the world axis (no mirroring). A tower's `front` is its lane side:
  in Skirmish yours faces right (Core in columns 1–2) and the enemy's faces left (Core in columns 5–6).
- Core: 2 cells at the back of floor 0, 1500 hp, trickles 1 mineral/s into the bank (a broke tower can recover). Pre-built, and it can't be removed.
- Support: build on floor 0 or directly above a room (including one still building), or rubble (M2).
- Removal: cancel a room under construction for a full refund, or demolish a built one for 50% (+ its uncollected buffer). Nothing may be left floating.
- Merge: 2 or 3 adjacent, built, same-type rooms on one floor merge. Output ×2.2 / ×3.6 (+10% / +20% per room); Quarters supply too. Runs longer than 3 split left to right. Tapping any room in a group collects the whole group.
- Rubble: a destroyed room leaves rubble. It still supports the floor above, is never targeted, and rebuilding on it costs 50%.
- Ground units leave from floor 0 on the lane side. Air units launch from their Hangar's cell.

## Damage
- Ground units reach floors 1–2 (0–1 in code). Air (and Siege, M4) reach any floor.
- Attackers target the frontmost (lane-side) column first, then the lowest floor, among their reachable floors; rubble is skipped.
- So the Core (back of floor 1) is only hit once everything in front of it on reachable floors is rubble or empty.
- When a Core falls the game ends.

## Resources
Minerals and gas. Start with 200 minerals and 0 gas. Each tower has one bank.
Collect (Q1): producers fill their own buffer, capped at 30 s of output. A tap collects all of it. Auto-collect drains 40% of the rate from the buffer to the bank on its own.
So an untapped room earns 40% of its rate, and a room tapped at least every ~30 s earns 100%. Measured at 3 minutes: tapping ≈ 2.5× income (`npm run match`).

## Rooms (cost m/g · build s · hp)
| Room | Cost | Build | HP | Effect |
|---|---|---|---|---|
| Mine | 75/0 | 8 | 200 | +2 minerals/s |
| Refinery | 75/0 | 10 | 200 | +1 gas/s |
| Quarters | 100/0 | 10 | 250 | +8 supply (base 6) |
| Barracks | 150/0 | 15 | 300 | trains ground units on repeat (Trooper, Scout, Bruiser; Marksman and Walker with tech) |
| Hangar | 150/100 | 20 | 300 | trains air units on repeat (Flyer; Interceptor with a Lab); floor 4+; **needs Workshop** |
| Gun Nest | 100/0 | 12 | 400 | outermost room; 8 dmg / 0.5 s to ground within 3 cells; **needs Barracks** |
| Flak | 100/50 | 12 | 400 | outermost room; 12 dmg / 0.6 s to air within 4 cells; **needs Workshop** |
| Cannon | 200/100 | 18 | 500 | outermost room; 45 dmg / 2.5 s to ground within 6 cells; **needs Lab** |
| Workshop | 150/0 | 15 | 300 | tech: unlocks Hangar, Flak, Lab, Walker; **needs Barracks** |
| Lab | 150/100 | 20 | 250 | tech: unlocks Cannon, Marksman, Interceptor; **needs Workshop** |
| Infirmary | 125/25 | 12 | 250 | each heals this tower's garrison at home by 3 hp/s per unit; **needs Quarters** |
| Wall | 50/0 | 6 | 600 | does nothing; cheap armor |

## Tech tree
A room or unit with a requirement is unlocked while your team owns a **built** room of that kind (any of your towers).
Lose the tech room and the things it unlocked can't be started again until it is rebuilt (rooms already built stay).

```
Core ─ Mine · Refinery · Wall
     ├ Quarters ─ Infirmary
     └ Barracks (Trooper, Scout, Bruiser) ─ Gun Nest
                └ Workshop (+ Walker) ─ Hangar (Flyer) · Flak
                           └ Lab (+ Marksman, Interceptor) ─ Cannon
```
Gun Nest, Flak and Cannon are Expedition only. The Skirmish AIs use none of the gated things (`match --all` unchanged).

## Lane & units
The lane is 1-D: 16 cells between the two lane faces (one cell = one tower column wide). Range and speed are in cells.
Units walk until something they can hit is within range (+0.25 contact), then stand and fight. Rooms count as ground targets.
Production rooms train their picked unit on repeat; each job is paid when it starts and needs free supply (base 6, Quarters +8).

| Unit | From | Cost | Sup | Train | HP | Dmg/cd | Rng | Spd | Hits | Role |
|---|---|---|---|---|---|---|---|---|---|---|
| Trooper | Barracks | 50/0 | 1 | 6 s | 45 | 6/0.6 | 2 | 1.0 | G+A | cheap all-rounder |
| Bruiser | Barracks | 100/25 | 2 | 9 s | 120 | 20/1.5 | 0.6 | 0.8 | G | armored melee, eats Troopers |
| Flyer | Hangar | 125/75 | 2 | 10 s | 90 | 12/1.0 | 1.5 | 1.4 | G | air-to-ground; rooms on any floor |
| Scout | Barracks | 40/0 | 1 | 4 s | 35 | 3/0.8 | 1.5 | 2.2 | G | fast explorer, loses fights |
| Marksman | Barracks + Lab | 75/40 | 1 | 9 s | 40 | 22/1.6 | 4 | 0.9 | G+A | long range, fragile |
| Walker | Barracks + Workshop | 150/100 | 3 | 16 s | 180 | 40/3.0 | 4 | 0.5 | G; rooms on any floor ×2 | tower breaker |
| Interceptor | Hangar + Lab | 100/75 | 2 | 10 s | 80 | 10/0.5 | 2.5 | 1.6 | A | air superiority |

Intended counters: Bruiser > Trooper swarm · Trooper/Flak/Interceptor > Flyer · Flyer > Bruiser and Walker · Gun Nest > ground waves · Walker > turrets and walls.

## Production order
A tower has a **posture**: Army (rooms train as usual) or Build (no room starts a new unit; one in training finishes).
An idle production room records why it waits: minerals, gas, supply, or posture; the room shows the matching icon.

Rooms are served oldest first. A room that can't afford its unit holds that price back from the rooms after it
(only for resources the later unit needs), so cheap units can't starve an expensive one.

## AI scripts (data)
`src/ai/scripts.ts`. A script is an ordered list of steps: `{ build, at, train? }` or `{ train: seconds }`, where
`at` is `front` (lane-side column), `back`, `merge` (next to a same-type room) or `up` (highest floor).
By default the AI stops training to save for the next build (`saves: false` turns that off). After the order, standing
rules fire when they hold and are affordable (`supplyCapped`, `bankOver`), and `rebuild` restores destroyed rooms.
Levels: Relaxed never taps (40% producer income); Steady taps every 90 s (about 70%); Sharp taps every 3 s. It's the same shape the player-automation tie-in will use later.

## Expedition (design and raid table in docs/expedition.md; the grid is P6 in .plan)
- **The map is a grid**: 9 columns (west 4 … east 4) by 7 rows (south 3 … north 3) of sectors, each 14 cells wide.
  Every row is its own east-west road, drawn side-on like home; you look at one row at a time. Home is the middle
  sector. Units change row at a sector's crossroads (5.5 cells either side of its centre): a north-south walk of one
  sector, during which they can't fight or be hit. Units on different rows never meet.
- Sites per seed: Empty, Cache, Ruin, Camp (at most 7), **Survivors**, plus one Stronghold and one Trader, each 4–6
  steps from home (east-west plus north-south). A Cache is always within 2 steps; no Camp next to home.
- Fog: home and its four neighbours start explored. **A unit sees its own sector and the four next to it**: their
  terrain is explored and their sites found. You see hostile units only in sectors next to your units or towers.
- Caches: the first of your units to reach the centre loots it (150–300 minerals, sometimes gas; more the farther out).
  **Survivors**: the first unit to reach them gets 2 free Troopers, who walk home and garrison it.
- **Orders**, from the **Map** sheet (M): pick a sector, then **Send** (every unit at home goes there; it attacks a
  hostile tower there, else holds the sector), **Rally** (that tower's rooms on **Deploy: Rally** send new units
  there), **Look**, or **Outpost**. **Recall** brings every unit home. Each Barracks/Hangar deploys **Home** (default,
  the garrison) or **Rally**.
- **Outposts**: 300 ◆, in an explored sector with no tower, where one of your units is standing (a Cache must be
  looted, a Camp destroyed, Survivors met first). A full tower with a Core in the middle, open on both sides. Your
  towers share one bank, one supply pool (supply cap is the sum of every tower's) and the tech tree. Tap a tower on
  screen, or Look at it on the map, to build in it. If an Outpost's Core falls it becomes rubble and its units belong
  to home; the run goes on. Losing the home Core ends it.
- **Raids**: the first launches at 2:30, then every 55–90 s. Each picks a target (home, or an Outpost; home twice as
  likely) and an origin: any living Camp (weight 2) or one of the four map edges in line with the target (weight 1),
  never three running from one place. A warning comes 12 s before launch (the toast names the target and compass
  direction; the origin is outlined on the map and the strip's ▲/▼ turn red). Squads start at 3–5 Troopers and grow;
  Bruisers from 5:00, Flyers from 9:00. They arrive together; if their target has fallen they go for your nearest tower.
  Difficulty scales squad size (Relaxed ×0.7, Steady ×1, Sharp ×1.3).
- **Camps**: wall, Camp core (600 hp), wall. Destroying the core removes the camp, pays 200 minerals, and adds 15 s to
  raid intervals (half that per Camp since P6: they all share one schedule).
- **Gun Nest** (100 ◆; 16 dmg/s to ground units within 3 cells) and **Flak** (100 ◆ 50 ▲; 20 dmg/s to air within
  4 cells) must be the outermost room on their floor and cover the face(s) they have a clear line to.
- **Stronghold**: a full hostile tower, hidden until a scout finds its sector. It only builds economy until then; once
  found it builds three Barracks and sends Troopers to your home (AI difficulty from the menu). No Gun Nest.
- **Trader**: a neutral post nobody attacks. The first unit to reach it brings home 150 ◆ and 50 ▲ and unlocks trading
  from the tower summary: 100 ◆ → about 40 ▲, or 50 ▲ → about 80 ◆ (the rate drifts ±20% each minute).
- You win by destroying the Stronghold's Core and lose when your Core falls. No overtime. A win doesn't end the run:
  the sheet offers **Keep playing** (the Stronghold turns to rubble; raids and the rest of the map carry on) or End. The game-over sheet shows the
  run summary (time, sectors, raids repelled, camps, rooms built, score) and your best score in this browser.

## Save games
One save slot in the browser. The match autosaves every 5 s and when you leave the page; the menu's **Continue** resumes
it, paused. Starting a new game replaces it; winning or losing clears it.
