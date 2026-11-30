// Widget-Ansicht: liest den Stand vom Server (Kennung im #-Teil des Links) und zeigt kompakt eine
// der Ansichten (?ansicht=heute|mini|boosts|liste, siehe widgetview.js). Gedacht für Web-Widget-Apps auf dem Startbildschirm.

import { readVillage, analyze, GROUPS } from './village.js';
import { simulate } from './planner.js';
import { widgetModel, viewOf } from './widgetview.js';
import { BOOST_TYPES } from './boosts.js';
import { applyEvents, slotsByGroup } from './state.js';
import { widgetKeys } from './sync.js';
import { t, setLang, LANG, locale } from './i18n.js';

const $ = (id) => document.getElementById(id);
const id = location.hash.slice(1);
const view = viewOf(location.search);
document.body.dataset.view = view;
let game = null;
let state = null;
let loadedAt = 0;

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) e.setAttribute(k, v);
  for (const c of children.flat()) if (c != null && c !== false) e.append(c);
  return e;
}

const GROUP_CLASS = { home_builders: 'g-home', lab: 'g-lab', pets: 'g-pets', builder_builders: 'g-bb', star_lab: 'g-star' };
const short = { home_builders: { de: 'Bauarbeiter', en: 'Builder' }, lab: { de: 'Labor', en: 'Lab' }, pets: { de: 'Begleiter', en: 'Pets' }, builder_builders: { de: 'Nachtdorf', en: 'Builder Base' }, star_lab: { de: 'Sternlabor', en: 'Star Lab' } };

function clock(ms, now) {
  const d = new Date(ms);
  const fmt = new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' });
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 864e5);
  if (days === 0) return fmt.format(d);
  if (days === 1) return `${t('morgen')} ${fmt.format(d)}`;
  return new Intl.DateTimeFormat(locale(), { weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(d);
}

function left(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ${m % 60} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

const gname = (g) => short[g]?.[LANG] || GROUPS[g]?.[LANG] || g;
const RES_ICONS = new Set(['Gold', 'Elixir', 'DarkElixir', 'Gold2', 'Elixir2']);
const img = (name, cls = 'ico') => el('img', { class: cls, src: `img/${name}.webp`, alt: '' });
const stepText = (s) => (s.kind === 'gear' ? t('{name} umrüsten', { name: s.name }) : `${s.name} ${s.from}→${s.to}`);
const upText = (u) => `${u.name}${u.gearUp ? ` (${t('Gear-Up')})` : ` → ${u.level}`}`;

function costs(c) {
  const fmt = new Intl.NumberFormat(locale(), { notation: 'compact', maximumFractionDigits: 1 });
  return Object.entries(c || {}).filter(([, n]) => n > 0).map(([r, n]) =>
    el('span', { class: 'cost' }, RES_ICONS.has(r) ? img(r) : `${r} `, fmt.format(n)));
}

const row = (cls, at, name, sub) => el('li', { class: cls }, el('span', { class: 'at' }, at),
  el('span', { class: 'name' }, name, sub ? el('span', { class: 'sub' }, sub) : null));

function header(r, now) {
  return el('header', {},
    el('h1', {}, state.name || t('Rathaus {n}', { n: r.townHall })),
    el('span', { class: 'muted' }, t('Export vor {d}', { d: left(now - r.exportedAt) })));
}

function heroLine(m) {
  return el('span', {}, m.heroesBusy.length
    ? t('Helden im Ausbau: {n}', { n: m.heroesBusy.map((h) => h.name).join(', ') })
    : t('alle Helden bereit'));
}

// „Heute zu tun“: was jetzt frei ist, was heute fertig wird bzw. startet, was bereitzulegen ist
function viewToday(r, m, now) {
  const items = m.free.map((f) => row(`free ${GROUP_CLASS[f.group] || ''}`, t('jetzt'),
    t('{g}: Platz frei', { g: gname(f.group) }),
    f.next ? t('Jetzt starten: {what}', { what: stepText(f.next) }) : t('Nichts geplant für diesen Platz')));
  const ready = m.helpers.filter((h) => h.ready).map((h) => h.name);
  if (ready.length) items.push(row('free', t('jetzt'), t('Bereit: ') + ready.join(', ')));
  if (m.tower?.ready) items.push(row('free g-bb', t('jetzt'), el('span', {}, img('clockTower'), t('Uhrenturm bereit'))));
  for (const e of m.today) {
    if (e.type === 'tower') items.push(row('g-bb', clock(e.at, now), el('span', {}, img('clockTower'), t('Uhrenturm wieder bereit'))));
    else if (e.type === 'start') items.push(row(`start ${GROUP_CLASS[e.group] || ''}`, clock(e.at, now), t('Starten: {what}', { what: stepText(e.step) })));
    else {
      items.push(row(`${GROUP_CLASS[e.group] || ''}`, clock(e.at, now), t('{name} fertig', { name: upText(e) }),
        e.next ? t('Danach: {what}', { what: stepText(e.next) }) : null));
    }
  }
  if (!items.length) {
    items.push(row('', '', el('span', { class: 'muted' }, t('Heute steht nichts an.'))));
    const u = m.upcoming[0];
    if (u) items.push(row(GROUP_CLASS[u.group] || '', clock(u.finishAt, now), t('Als Nächstes: {what}', { what: upText(u) })));
  }
  const prep = costs(m.prepare);
  return [header(r, now), el('ul', {}, items),
    prep.length ? el('div', { class: 'row prep' }, t('Heute bereitlegen:'), ...prep) : null,
    el('div', { class: 'row' }, heroLine(m))];
}

// Mini: eine große Zeile – wie viel frei ist, sonst wann der nächste Platz frei wird
function viewMini(r, m, now) {
  const free = Object.entries(m.freeCount);
  const total = free.reduce((s, [, n]) => s + n, 0);
  const big = total
    ? el('div', { class: 'big ok' }, t('{n} frei', { n: total }))
    : m.nextFree ? el('div', { class: 'big' }, clock(m.nextFree.at, now)) : el('div', { class: 'big muted' }, '–');
  const sub = total
    ? free.map(([g, n]) => (n > 1 ? `${n}× ${gname(g)}` : gname(g))).join(' · ')
    : m.nextFree ? `${gname(m.nextFree.group)} · ${m.nextFree.name} · ${t('in {d}', { d: left(m.nextFree.at - now) })}` : t('Nichts im Ausbau');
  const extra = [];
  if (m.tower) extra.push(el('span', {}, img('clockTower'), m.tower.ready ? t('bereit') : clock(m.tower.readyAt, now)));
  for (const b of m.boosts) extra.push(el('span', {}, img(b.type), clock(b.end, now)));
  return [el('div', { class: 'mini' }, big, el('div', { class: 'mini-sub' }, sub),
    extra.length ? el('div', { class: 'row mini-row' }, extra) : null)];
}

// Boosts & Helfer: laufende Tränke, Helfer-Bereitschaft, Uhrenturm
function viewBoosts(r, m, now) {
  const items = m.boosts.map((b) => row('active', clock(b.end, now),
    el('span', {}, img(b.type), BOOST_TYPES[b.type]?.[LANG] || b.type), t('aktiv, noch {d}', { d: left(b.end - now) })));
  if (!m.boosts.length) items.push(row('', '', el('span', { class: 'muted' }, t('Kein Trank aktiv'))));
  for (const h of m.helpers) {
    items.push(row(h.ready ? 'free' : '', h.ready ? t('bereit') : clock(h.readyAt, now),
      t('{name} (Stufe {n})', { name: h.name, n: h.level }), h.ready ? null : t('in {d}', { d: left(h.readyAt - now) })));
  }
  if (m.tower) {
    items.push(row(m.tower.ready ? 'free g-bb' : 'g-bb', m.tower.ready ? t('bereit') : clock(m.tower.readyAt, now),
      el('span', {}, img('clockTower'), t('Uhrenturm')), m.tower.ready ? null : t('in {d}', { d: left(m.tower.readyAt - now) })));
  }
  return [header(r, now), el('ul', {}, items)];
}

// Liste: freie Plätze und die nächsten Fertig-Zeiten mit Restzeit
function viewList(r, m, now) {
  const free = m.free.map((f) => row(`free ${GROUP_CLASS[f.group] || ''}`, t('frei'),
    `${gname(f.group)}${f.next ? ` → ${f.next.name}` : ''}`));
  const next = m.upcoming.map((u) => el('li', { class: GROUP_CLASS[u.group] || '' },
    el('span', { class: 'at' }, clock(u.finishAt, now)),
    el('span', { class: 'name' }, upText(u)),
    el('span', { class: 'muted' }, left(u.finishAt - now))));
  const info = [];
  if (m.tower) {
    info.push(el('span', {}, img('clockTower'),
      m.tower.ready ? el('b', {}, t('Uhrenturm bereit')) : `${t('Uhrenturm')} ${clock(m.tower.readyAt, now)}`));
  }
  info.push(heroLine(m));
  return [header(r, now), free.length ? el('ul', {}, free) : null,
    el('ul', {}, next.length ? next : el('li', {}, el('span', { class: 'name muted' }, t('Nichts im Ausbau')))),
    el('div', { class: 'row' }, info)];
}

const RENDER = { heute: viewToday, mini: viewMini, boosts: viewBoosts, liste: viewList };

function render() {
  const now = Date.now();
  const village = readVillage(state.village);
  const r = analyze(village, game, LANG);
  applyEvents(r, (state.boosts || []).filter((e) => e.at >= r.exportedAt), game, village);
  const slots = slotsByGroup(r, now, state.slots || {});
  const b = { time: 0, cost: 0, ...(state.boost || {}) };
  const sim = simulate(village, game, state.plan || [], r.running, slots, { now, timeFactor: 1 - b.time / 100, costFactor: 1 - b.cost / 100, lang: LANG });
  const m = widgetModel(r, sim, slots, { now, village, towerHidden: (state.quickHidden || []).includes('clockTower') });
  $('w').replaceChildren(...RENDER[view](r, m, now).filter(Boolean));
}

/** Aus den Konto-Einträgen (localStorage-Schlüssel) den Stand des zuletzt angezeigten Dorfs bauen. */
function fromKeys(keys) {
  if (!keys) return null;
  const val = (k, d) => { try { return keys[k]?.v != null ? JSON.parse(keys[k].v) : d; } catch { return d; } };
  const villages = val('planner.villages', {});
  const tag = keys['planner.current']?.v && villages[keys['planner.current'].v] ? keys['planner.current'].v : Object.keys(villages)[0];
  if (!tag) return null;
  return {
    lang: keys['planner.lang']?.v,
    name: val('planner.names', {})[tag] || '',
    village: villages[tag],
    boosts: val(`planner.boosts.${tag}`, []),
    plan: val(`planner.plan.${tag}`, []),
    slots: val('planner.slots', {}),
    boost: val('planner.boost', {}),
    quickHidden: val('planner.quickHidden', []),
  };
}

async function load() {
  try {
    state = fromKeys(await widgetKeys(id));
    loadedAt = Date.now();
    if (!state) { $('w').replaceChildren(el('p', { class: 'err' }, t('Kein Stand gefunden – auf der Seite anmelden und ein Dorf einfügen.'))); return; }
    if (state.lang) setLang(state.lang);
    render();
  } catch (e) {
    if (state) render(); // offline: letzten Stand weiter anzeigen
    else $('w').replaceChildren(el('p', { class: 'err' }, t('Keine Verbindung zum Server.')));
  }
}

(async () => {
  if (!id) { $('w').replaceChildren(el('p', { class: 'err' }, t('Kein Widget-Link – auf der Seite unter „Widget“ einrichten.'))); return; }
  game = await (await fetch('data/game.json')).json();
  await load();
  // Zeiten jede Minute neu, Stand alle 10 Minuten neu laden
  setInterval(() => { if (Date.now() - loadedAt > 10 * 60e3) load(); else if (state) render(); }, 60e3);
})();
