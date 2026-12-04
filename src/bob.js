// B.O.B.s Zentrale: Aufgaben für den 6. Bauarbeiter im Heimatdorf und der kürzeste Weg dorthin.
// Reine Funktionen; Aufgaben und Werte kommen aus den Spieldaten (game.bob, gearUp, Stufen).

import { levelEntry, maxLevel, schedule, levelTimer, isGearing } from './village.js';

export const TASK_TEXT = {
  GearUp: { de: 'Verteidigungen im Heimatdorf umrüsten (Gear-Up)', en: 'Gear up defenses in the Home Village' },
  HighestBuilderTroopLevel: { de: 'Eine Nachtdorf-Truppe auf Stufe', en: 'Upgrade any Builder Base troop to level' },
  HighestBuilderDefenceLevel: { de: 'Eine Nachtdorf-Verteidigung auf Stufe', en: 'Upgrade any Builder Base defense to level' },
  TotalBuilderHeroLevels: { de: 'Summe der Nachtdorf-Helden-Stufen', en: 'Combined Builder Base hero levels' },
};

const BUILDER_HALL = 1000034;
const STAR_LAB = 1000046;
const CLOCK_TOWER = 1000039;

/** Exemplare aus einer Export-Liste; laufende Upgrades zählen als Zielstufe. */
function instances(list) {
  const out = [];
  for (const e of list || []) {
    const lvl = (e.lvl || 0) + (typeof levelTimer(e) === 'number' ? 1 : 0);
    // ein laufender Gear-Up zählt für die Aufgabe schon mit
    for (let i = 0; i < (e.cnt || 1); i++) out.push({ id: e.data, lvl, gearUp: !!e.gear_up || isGearing(e) });
  }
  return out;
}

/** Zeit und Kosten, um ein Objekt von `from` auf `to` zu bringen (oder null, wenn die Grenze `cap` das verhindert). */
function path(item, from, to, cap) {
  if (to > maxLevel(item, cap)) return null;
  let seconds = 0;
  const cost = {};
  for (let L = from + 1; L <= to; L++) {
    const [, sec, c, res] = levelEntry(item, L) || [0, 0, 0, ''];
    seconds += sec;
    if (c && res !== 'Diamonds') cost[res] = (cost[res] || 0) + c;
  }
  return { seconds, cost };
}

const addCost = (a, b) => { for (const [r, n] of Object.entries(b)) a[r] = (a[r] || 0) + n; return a; };

/**
 * Stand und kürzester Weg zu B.O.B.
 * @returns {{ control, tasks: [...], totals, blocked }} – je Aufgabe current/target/done und der günstigste Weg.
 */
/**
 * Bester Weg für "eine X auf Stufe N": Optionen mit der Zeit AB der Stufe, die der Plan ohnehin schon erreicht
 * (was im Plan steht, wird sowieso gebaut). Eigene Wahl (choice = Objekt-ID) geht vor, sonst die schnellste.
 */
function pickOption(list, target, cap, planned, choice, name, game) {
  const options = list.map((x) => {
    const start = Math.max(x.lvl, Math.min(planned[x.id] || 0, target));
    const p = path(game.items[String(x.id)], start, target, cap);
    return p && { id: x.id, name: name(x.id), current: x.lvl, from: start, to: target, viaPlan: start > x.lvl, ...p };
  }).filter(Boolean);
  // je Objekt nur das höchste Exemplar
  const best = new Map();
  for (const o of options) if (!best.has(o.id) || o.seconds < best.get(o.id).seconds) best.set(o.id, o);
  const sorted = [...best.values()].sort((a, b) => a.seconds - b.seconds || b.current - a.current);
  const pick = sorted.find((o) => o.id === choice) || sorted[0];
  return { pick, options: sorted };
}

export function bobStatus(village, game, lang = 'de', opts = {}) {
  // opts.planned: { id: höchste geplante Stufe }, opts.choice: { Aufgabentyp: Objekt-ID }
  // opts.running/opts.now: laufende Upgrades (analyze) – belegen Bauarbeiter bzw. Sternlabor noch so lange
  const planned = opts.planned || {};
  const now = opts.now ?? village.timestamp * 1000;
  const busy = []; // laufend im Nachtdorf: { id, left } (Sekunden ab jetzt)
  let labBusy = 0;
  for (const x of opts.running || []) {
    const left = Math.max(0, (x.finishAt - now) / 1000);
    if (!left) continue;
    if (x.group === 'builder_builders' && !x.master) busy.push({ id: x.id, left });
    else if (x.group === 'star_lab') labBusy = Math.max(labBusy, left);
  }
  const peek = (id) => busy.find((b) => b.id === id)?.left || 0;
  const take = (id) => { const i = busy.findIndex((b) => b.id === id); return i < 0 ? 0 : busy.splice(i, 1)[0].left; };
  const choice = opts.choice || {};
  const b2 = instances(village.buildings2);
  const bh = Math.max(0, ...b2.filter((x) => x.id === BUILDER_HALL).map((x) => x.lvl));
  const starLabCap = maxLevel(game.items[String(STAR_LAB)], bh);
  const name = (id) => game.items[String(id)]?.name[lang] || `#${id}`;
  const controlId = game.bob.control;
  const controlLevel = Math.max(0, ...b2.filter((x) => x.id === controlId).map((x) => x.lvl));

  const tasks = [];
  const bbChains = []; // Nachtdorf-Bauarbeiter: je Kette nacheinander
  let labSeconds = 0;
  const gearChains = []; // Gear-Ups: macht der Meisterbauarbeiter, also nacheinander auf einem Nachtdorf-Bauarbeiter
  const homeChains = []; // Vorarbeit im Heimatdorf (Heimatdorf-Bauarbeiter)
  const cost = {};

  // Gear-Ups zuerst: deren Nachtdorf-Voraussetzungen (z. B. Multimörser auf 7) werden sowieso gebaut
  // und zählen für "eine Verteidigung auf Stufe N" schon mit.
  const gearPlanned = {}; // id → { level, chain }
  const order = [...game.bob.tasks.keys()].sort((a, b) => (game.bob.tasks[b].type === 'GearUp') - (game.bob.tasks[a].type === 'GearUp'));
  for (const ti of order) {
    const t = game.bob.tasks[ti];
    const task = { type: t.type, target: t.target, current: 0, steps: [], blocked: null };
    if (t.type === 'HighestBuilderDefenceLevel') {
      const defs = b2.filter((x) => game.items[String(x.id)]?.group === 'defense');
      task.current = Math.max(0, ...defs.map((x) => x.lvl));
      if (task.current < t.target) {
        const ahead = { ...planned };
        for (const [id, g] of Object.entries(gearPlanned)) ahead[id] = Math.max(ahead[id] || 0, g.level);
        const { pick, options } = pickOption(defs, t.target, bh, ahead, choice[t.type], name, game);
        task.options = options;
        if (pick) {
          task.steps.push(pick);
          // gleiches Gebäude wie eine Gear-Up-Voraussetzung → läuft danach auf demselben Bauarbeiter weiter
          const g = gearPlanned[pick.id];
          if (g && pick.seconds) bbChains[g.chain] += pick.seconds;
          else if (pick.seconds) bbChains.push(take(pick.id) + pick.seconds);
          addCost(cost, pick.cost);
        } else task.blocked = 'hall';
      }
    } else if (t.type === 'HighestBuilderTroopLevel') {
      const troops = instances(village.units2);
      task.current = Math.max(0, ...troops.map((x) => x.lvl));
      if (task.current < t.target) {
        const { pick, options } = pickOption(troops, t.target, starLabCap, planned, choice[t.type], name, game);
        task.options = options;
        if (pick) {
          task.steps.push(pick);
          labSeconds += pick.seconds;
          addCost(cost, pick.cost);
        } else task.blocked = 'lab';
      }
    } else if (t.type === 'TotalBuilderHeroLevels') {
      const heroes = instances(village.heroes2).map((x) => ({ ...x, start: x.lvl, item: game.items[String(x.id)] }));
      task.current = heroes.reduce((n, x) => n + x.lvl, 0);
      let missing = t.target - task.current;
      // Helden laufen parallel auf verschiedenen Bauarbeitern: jede Stufe dem Helden geben,
      // dessen Kette danach am kürzesten ist (so wird die längste Kette möglichst kurz)
      for (const h of heroes) h.chain = peek(h.id); // ein laufendes Upgrade muss erst fertig werden
      while (missing > 0) {
        const next = heroes
          .map((h) => ({ h, e: h.lvl < maxLevel(h.item, bh) ? levelEntry(h.item, h.lvl + 1) : null }))
          .filter((o) => o.e)
          .sort((a, c) => (a.h.chain + a.e[1]) - (c.h.chain + c.e[1]))[0];
        if (!next) { task.blocked = 'hall'; break; }
        next.h.lvl += 1;
        next.h.chain += next.e[1];
        missing -= 1;
      }
      for (const h of heroes) {
        if (h.lvl === h.start) continue;
        const p = path(h.item, h.start, h.lvl, bh);
        task.steps.push({ id: h.id, name: name(h.id), from: h.start, to: h.lvl, ...p });
        bbChains.push(take(h.id) + p.seconds);
        addCost(cost, p.cost);
      }
    } else if (t.type === 'GearUp') {
      const home = instances(village.buildings);
      task.current = home.filter((x) => x.gearUp).length;
      const geared = new Set(home.filter((x) => x.gearUp).map((x) => x.id));
      const th = Math.max(0, ...home.filter((x) => x.id === 1000001).map((x) => x.lvl));
      const candidates = [];
      for (const [id, item] of Object.entries(game.items)) {
        const g = item.gearUp;
        if (!g || geared.has(Number(id))) continue;
        const own = home.filter((x) => x.id === Number(id));
        if (!own.length) continue;
        // Heimatdorf-Gebäude auf die nötige Stufe (das höchste Exemplar)
        const top = Math.max(...own.map((x) => x.lvl));
        const homeP = top >= g.from ? { seconds: 0, cost: {} } : path(item, top, g.from, th);
        // Nachtdorf-Gebäude auf die nötige Stufe
        const req = game.items[String(g.requires)];
        const reqTop = Math.max(0, ...b2.filter((x) => x.id === g.requires).map((x) => x.lvl));
        const bbP = reqTop >= g.requiresLevel ? { seconds: 0, cost: {} } : path(req, reqTop, g.requiresLevel, bh);
        if (!homeP || !bbP) continue;
        candidates.push({ id: Number(id), item, g, homeP, bbP, reqTop, total: Math.max(homeP.seconds, bbP.seconds) + g.sec });
      }
      candidates.sort((a, c) => a.total - c.total);
      for (const c of candidates.slice(0, Math.max(0, t.target - task.current))) {
        task.steps.push({
          id: c.id, name: name(c.id), gearUp: true, seconds: c.g.sec, cost: { [c.g.resource]: c.g.cost },
          prereq: [
            c.homeP.seconds ? { id: c.id, name: name(c.id), to: c.g.from, ...c.homeP, village: 'home' } : null,
            c.bbP.seconds ? { id: c.g.requires, name: name(c.g.requires), from: c.reqTop, to: c.g.requiresLevel, ...c.bbP, village: 'builder' } : null,
          ].filter(Boolean),
        });
        if (c.bbP.seconds) {
          bbChains.push(take(c.g.requires) + c.bbP.seconds);
          gearPlanned[c.g.requires] = { level: Math.max(gearPlanned[c.g.requires]?.level || 0, c.g.requiresLevel), chain: bbChains.length - 1 };
        }
        gearChains.push(c.g.sec);
        if (c.homeP.seconds) homeChains.push(c.homeP.seconds);
        addCost(cost, c.g.cost ? { [c.g.resource]: c.g.cost } : {});
        addCost(cost, c.homeP.cost);
        addCost(cost, c.bbP.cost);
      }
      if (task.current + task.steps.length < t.target) task.blocked = 'gear';
    }
    task.done = task.current >= t.target;
    tasks[ti] = task;
  }

  // Zentrale bauen bzw. auf Stufe 5 bringen (Stufe n braucht n-1 erledigte Aufgaben)
  const control = game.items[String(controlId)];
  const controlMax = control.levels.length;
  const controlCost = {};
  for (let L = controlLevel + 1; L <= controlMax; L++) {
    const [, , c, res] = levelEntry(control, L);
    if (c) controlCost[res] = (controlCost[res] || 0) + c;
  }
  addCost(cost, controlCost);

  // Was sonst noch läuft, belegt seinen Bauarbeiter bis dahin; das Sternlabor erst nach dem laufenden Upgrade frei
  for (const b of busy) bbChains.push(b.left);
  if (labSeconds) labSeconds += labBusy;

  // Uhrenturm täglich genutzt: je Zyklus (Abklingzeit + Boost) arbeitet das Nachtdorf `sec` lang 10× so schnell.
  // Gilt für Nachtdorf-Bauarbeiter und Sternlabor, nicht für Gear-Ups (die laufen im Heimatdorf).
  const towerLevel = Math.max(0, ...b2.filter((x) => x.id === CLOCK_TOWER).map((x) => x.lvl));
  const tower = game.boosts?.clockTower;
  let towerFactor = 1;
  if (opts.clockTower !== false && towerLevel && tower) {
    const sec = tower.secByLevel[Math.min(towerLevel, tower.secByLevel.length) - 1];
    const cycle = tower.cooldown + sec;
    towerFactor = cycle / (cycle + sec * (tower.mult - 1));
  }
  for (let i = 0; i < bbChains.length; i++) bbChains[i] *= towerFactor;
  labSeconds *= towerFactor;

  const bbBuilders = Math.max(1, 1 + (b2.some((x) => x.id === 1000078) ? 1 : 0) + (b2.some((x) => x.id === 1000047) ? 1 : 0));
  const gearSeconds = gearChains.reduce((n, s) => n + s, 0);
  const builderSeconds = schedule(gearSeconds ? [...bbChains, gearSeconds] : bbChains, bbBuilders);
  const homeSeconds = Math.max(0, ...homeChains);
  return {
    control: { level: controlLevel, max: controlMax, unlocked: controlLevel >= controlMax, built: controlLevel > 0, requiredHall: control.levels[0][0], cost: controlCost },
    builderHall: bh,
    tasks,
    totals: {
      builderSeconds,
      bbBuilders,
      labSeconds,
      gearSeconds,
      homeSeconds,
      clockTower: { level: towerLevel, factor: towerFactor, used: towerFactor < 1 },
      seconds: Math.max(builderSeconds, labSeconds, homeSeconds),
      cost,
    },
  };
}
