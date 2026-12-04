// Termine für Push-Benachrichtigungen: was wann fertig bzw. bereit wird – je Dorf aus Export, Boosts und Plan.
// Ohne DOM. Der Server (server/push.js) bekommt nur die fertige Liste und stellt sich einen Wecker.

import { readVillage, analyze } from './village.js';
import { applyEvents, slotsByGroup, withoutGroups } from './state.js';
import { simulate } from './planner.js';
import { dashboard } from './dashboard.js';
import { GROUPS } from './village.js';
import { t } from './i18n.js';

/** Was man an- und abwählen kann (Standard: alles an). */
export const NOTIFY_DEFAULT = { upgrades: true, tower: true, helpers: true };
/** Auswahl für ein Dorf: eigene (villages[tag]), sonst die frühere gemeinsame, sonst alles an. */
export const notifyPrefs = (all, tag) => {
  const { villages, ...common } = all || {};
  return { ...NOTIFY_DEFAULT, ...common, ...villages?.[tag] };
};
export const MAX_EVENTS = 100;
const HELPER_IDS = [93000000, 93000001];

/**
 * @param input { villages: { tag: json }, names, plans: { tag: [] }, boosts: { tag: [] }, slots, boost, prefs, ignore: { tag: [gruppe] }, lang }
 * @returns [{ at, title, body, tag, key }] (key: dasselbe Upgrade, auch wenn sich die Zeit verschiebt) zeitlich sortiert, nur künftige
 */
export function notifications(input, game, now = Date.now()) {
  const { villages = {}, names = {}, plans = {}, boosts = {}, slots: overrides = {}, boost = {}, lang = 'de' } = input;
  const many = Object.keys(villages).length > 1;
  const out = [];
  for (const [tag, text] of Object.entries(villages)) {
    const prefs = notifyPrefs(input.prefs, tag);
    let village;
    try { village = readVillage(text); } catch { continue; } // ein kaputtes Dorf soll die anderen nicht blockieren
    const r = analyze(village, game, lang);
    applyEvents(r, (boosts[tag] || []).filter((e) => e.at >= r.exportedAt), game, village);
    const prefix = many ? `${names[tag] || tag}: ` : '';
    const add = (kind, at, title, body, key, same = key) => {
      if (prefs[kind] && at > now) out.push({ at: Math.round(at), title: prefix + title, body, tag: `${tag}:${key}`, key: `${tag}:${same}` });
    };

    const slots = slotsByGroup(r, now, overrides);
    const sim = simulate(village, game, plans[tag] || [], r.running, slots,
      { now, timeFactor: 1 - (boost.time || 0) / 100, costFactor: 1 - (boost.cost || 0) / 100, lang });
    const v = withoutGroups(r.running, slots, sim, input.ignore?.[tag]);
    for (const u of dashboard(v.running, v.sim, v.slots, { now, limit: Infinity }).upcoming) {
      const what = u.gearUp ? `${u.name} (${t('Gear-Up')})` : u.supercharge ? `${u.name} ⚡${u.supercharge}` : `${u.name} → ${u.level}`;
      const n = u.next;
      const next = n && (n.kind === 'gear' ? t('{name} umrüsten', { name: n.name }) : `${n.name} ${n.from}→${n.to}`);
      add('upgrades', u.finishAt, t('{name} fertig', { name: what }),
        next ? t('Danach: {what}', { what: next }) : t('{g}: Platz frei', { g: GROUPS[u.group]?.[lang] || u.group }),
        `u:${u.group}:${u.id}:${Math.round(u.finishAt / 60e3)}`,
        `u:${u.group}:${u.id}:${u.level}${u.gearUp ? 'g' : ''}${u.supercharge ? `s${u.supercharge}` : ''}`);
    }
    if (r.clockTowerReadyAt) add('tower', r.clockTowerReadyAt, t('Uhrenturm bereit'), t('Boost fürs Nachtdorf starten'), 'tower');
    // Helfer, die gleichzeitig bereit werden, in einer Nachricht
    const ready = new Map();
    for (const h of r.helpers.filter((x) => HELPER_IDS.includes(x.id))) ready.set(h.readyAt, [...(ready.get(h.readyAt) || []), h.name]);
    for (const [at, list] of ready) add('helpers', at, t('Bereit: ') + list.join(', '), t('Neuer Arbeitstag – Helfer zuweisen'), `helpers:${at}`, 'helpers');
  }
  return out.sort((a, b) => a.at - b.at).slice(0, MAX_EVENTS);
}
