// Daten für die Widget-Ansichten („Heute zu tun“, Mini, „Boosts & Helfer“, Liste).
// Reine Funktionen auf Basis von analyze/applyEvents, simulate und dashboard – ohne DOM.

import { dashboard, dayView } from './dashboard.js';
import { BOOST_TYPES, EXPORT_BOOSTS } from './boosts.js';
import { withoutGroups } from './state.js';

export const VIEWS = ['heute', 'mini', 'boosts', 'liste'];
export const DEFAULT_VIEW = 'heute';
const HELPER_IDS = [93000000, 93000001];

/** Ansicht aus dem Link (`?ansicht=…`), sonst Standard. */
export function viewOf(search) {
  const v = new URLSearchParams(search).get('ansicht');
  return VIEWS.includes(v) ? v : DEFAULT_VIEW;
}

/**
 * Welches Dorf das Widget zeigt: `?dorf=TAG` aus dem Link (mit oder ohne #), sonst das zuletzt
 * in der App gewählte, sonst das erste. So kann man für zwei Dörfer zwei Widgets anlegen.
 */
export function widgetVillage(search, villages, current) {
  const want = new URLSearchParams(search).get('dorf');
  if (want) {
    const norm = (x) => x.replace(/^#/, '').toUpperCase();
    const hit = Object.keys(villages).find((k) => norm(k) === norm(want));
    if (hit) return hit;
  }
  return current && villages[current] ? current : Object.keys(villages)[0];
}

/** Laufende Tränke/Boosts: je Art das späteste Ende; dazu Tränke/Uhrenturm, die laut Export noch laufen. */
export function activeBoosts(r, village, now) {
  const ends = {};
  for (const b of r.boosts || []) {
    if (BOOST_TYPES[b.type]?.helper || b.end <= now) continue;
    ends[b.type] = Math.max(ends[b.type] || 0, b.end);
  }
  for (const [type, key] of Object.entries(EXPORT_BOOSTS)) {
    const left = village?.boosts?.[key] || 0;
    const fromExport = r.exportedAt + left * 1000;
    if (left > 0 && fromExport > now) ends[type] = Math.max(ends[type] || 0, fromExport);
  }
  return Object.entries(ends).map(([type, end]) => ({ type, end })).sort((a, b) => a.end - b.end);
}

/**
 * Alles, was die Widget-Ansichten brauchen.
 * @param r      analyze(...) mit applyEvents(...)
 * @param sim    simulate(...) für den Plan
 * @param slots  slotsByGroup(...)
 * @param opts   { now, village, towerHidden, ignored: [gruppe] }
 */
export function widgetModel(r, sim, slots, opts = {}) {
  const { now = Date.now(), village = null, towerHidden = false } = opts;
  const v = withoutGroups(r.running, slots, sim, opts.ignored);
  const d = dashboard(v.running, v.sim, v.slots, { now, limit: 6 });
  const endOfToday = new Date(now).setHours(24, 0, 0, 0);

  const helpers = r.helpers.filter((h) => HELPER_IDS.includes(h.id))
    .map((h) => ({ id: h.id, name: h.name, level: h.level, readyAt: h.readyAt, ready: h.readyAt <= now }));
  const tower = r.clockTowerReadyAt && !towerHidden
    ? { readyAt: r.clockTowerReadyAt, ready: r.clockTowerReadyAt <= now } : null;

  // Heute: Fertigstellungen und geplante Starts aus der Tagesansicht, Uhrenturm einsortiert.
  // Geplante Starts „jetzt“ stehen schon bei den freien Plätzen.
  const bucket = dayView(v.running, v.sim, now, 1).find((b) => b.today) || { entries: [], prepare: {} };
  const today = bucket.entries
    .filter((e) => !(e.type === 'start' && e.at <= now + 60e3))
    .map((e) => (e.type === 'finish'
      ? { type: 'finish', at: e.at, group: e.item.group, name: e.item.name, level: e.item.level, gearUp: !!e.item.gearUp, planned: !!e.planned, next: e.next || null }
      : { type: 'start', at: e.at, group: e.step.group, step: e.step }));
  if (tower && !tower.ready && tower.readyAt < endOfToday) today.push({ type: 'tower', at: tower.readyAt });
  today.sort((a, b) => a.at - b.at);

  // Nächster frei werdender Platz (fürs Mini-Widget)
  const nextFree = d.upcoming[0] ? { at: d.upcoming[0].finishAt, group: d.upcoming[0].group, name: d.upcoming[0].name } : null;
  const freeCount = {};
  for (const f of d.free) freeCount[f.group] = (freeCount[f.group] || 0) + 1;

  return {
    free: d.free,
    freeCount,
    upcoming: d.upcoming,
    nextFree,
    today,
    prepare: bucket.prepare,
    helpers,
    helperDayEnd: r.helperDayEnd > now ? r.helperDayEnd : null,
    tower,
    boosts: activeBoosts(r, village, now),
    heroesBusy: r.running.filter((x) => x.section === 'heroes' && x.finishAt > now),
  };
}
