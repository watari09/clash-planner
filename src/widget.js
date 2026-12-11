// Widget-Ansicht: liest den Stand vom Server (Kennung im #-Teil des Links) und zeigt kompakt eine
// der Ansichten (?ansicht=heute|mini|boosts|liste, siehe widgetview.js). Gedacht für Web-Widget-Apps auf dem Startbildschirm.

import { readVillage, analyze, GROUPS } from './village.js';
import { simulate } from './planner.js';
import { widgetModel, viewOf, widgetVillage } from './widgetview.js';
import { BOOST_TYPES } from './boosts.js';
import { applyEvents, slotsByGroup } from './state.js';
import { widgetKeys } from './sync.js';
import { t, setLang, LANG, locale } from './i18n.js';

window.__widgetOk = true; // Module geladen (siehe Schutz in widget.html)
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

// Gemeinsamer Aufbau aller Ansichten (außer Mini):
//   Titel oben links (rechts oben liegt bei Widget-Apps oft der Aktualisieren-Knopf)
//   großer Block fürs Wichtigste, darunter ein Kasten mit weiteren Zeilen, Fußzeile unten
// Eintrag: { at (ms) | null = jetzt, group, icon, title, sub, ok }
// Kurz für die Liste: heute nur Uhrzeit, sonst Wochentag + Uhrzeit (gleich breit, untereinander lesbar)
function shortClock(ms, now) {
  const d = new Date(ms);
  const time = new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(d);
  if (new Date(ms).setHours(0, 0, 0, 0) === new Date(now).setHours(0, 0, 0, 0)) return time;
  return `${new Intl.DateTimeFormat(locale(), { weekday: 'short' }).format(d).replace('.', '')} ${time}`;
}

function layout(r, now, hero, rows, foot) {
  const heroEl = hero ? el('div', { class: `hero ${hero.ok ? 'ok' : ''} ${GROUP_CLASS[hero.group] || ''}` },
    el('div', { class: 'hero-time' },
      el('b', {}, hero.at == null ? t('jetzt') : clock(hero.at, now)),
      hero.at != null && hero.at > now ? el('span', {}, t('in {d}', { d: left(hero.at - now) })) : null),
    el('div', { class: 'hero-name' }, hero.icon ? img(hero.icon) : null, hero.title),
    hero.sub ? el('div', { class: 'hero-sub' }, hero.sub) : null) : null;
  const list = rows.length ? el('ul', { class: 'panel' }, rows.map((e) => el('li', { class: `${e.ok ? 'ok' : ''} ${GROUP_CLASS[e.group] || ''}` },
    el('i', { class: 'dot' }),
    el('span', { class: 'at' }, e.at == null ? t('jetzt') : shortClock(e.at, now)),
    el('span', { class: 'name' }, e.icon ? img(e.icon) : null, e.short || e.title)))) : null;
  return [
    el('div', { class: 'top' }, el('span', { class: 'title' }, state.name || t('Rathaus {n}', { n: r.townHall }))),
    heroEl,
    // Fußzeile über dem Kasten: Widget-Apps schneiden unten manchmal ab, dann fehlen nur Listenzeilen
    el('div', { class: 'foot' }, ...foot.filter(Boolean), el('span', { class: 'age' }, t('Export vor {d}', { d: left(now - r.exportedAt) }))),
    list,
  ];
}

const heroLine = (m) => el('span', {}, m.heroesBusy.length
  ? t('Helden im Ausbau: {n}', { n: m.heroesBusy.map((h) => h.name).join(', ') })
  : t('alle Helden bereit'));

// „Heute zu tun“: was jetzt frei ist, was heute fertig wird bzw. startet; danach die nächsten Tage
function viewToday(r, m, now) {
  const items = m.free.map((f) => ({ at: null, ok: true, group: f.group,
    title: t('{g}: Platz frei', { g: gname(f.group) }),
    sub: f.next ? t('Jetzt starten: {what}', { what: stepText(f.next) }) : t('Nichts geplant für diesen Platz') }));
  const ready = m.helpers.filter((h) => h.ready).map((h) => h.name);
  if (ready.length) items.push({ at: null, ok: true, title: t('Bereit: ') + ready.join(', ') });
  if (m.tower?.ready) items.push({ at: null, ok: true, group: 'builder_builders', icon: 'clockTower', title: t('Uhrenturm bereit') });
  const seen = new Set();
  for (const e of m.today) {
    if (e.type === 'tower') items.push({ at: e.at, group: 'builder_builders', icon: 'clockTower', title: t('Uhrenturm wieder bereit') });
    else if (e.type === 'start') items.push({ at: e.at, group: e.group, title: t('Starten: {what}', { what: stepText(e.step) }), short: `▶ ${stepText(e.step)}` });
    else {
      seen.add(`${e.name}:${e.at}`);
      items.push({ at: e.at, group: e.group, title: t('{name} fertig', { name: upText(e) }), short: upText(e),
        sub: e.next ? t('Danach: {what}', { what: stepText(e.next) }) : gname(e.group) });
    }
  }
  // Rest des Platzes: was in den nächsten Tagen fertig wird
  for (const u of m.upcoming) {
    if (!seen.has(`${u.name}:${u.finishAt}`) && !items.some((x) => x.at === u.finishAt)) {
      items.push({ at: u.finishAt, group: u.group, title: upText(u), sub: gname(u.group) });
    }
  }
  if (!items.length) items.push({ at: null, title: t('Nichts im Ausbau') });
  const prep = costs(m.prepare);
  return layout(r, now, items[0], items.slice(1), [
    prep.length ? el('span', { class: 'prep' }, ...prep) : null, heroLine(m)]);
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
    : m.nextFree ? `${m.nextFree.name} · ${t('in {d}', { d: left(m.nextFree.at - now) })}` : t('Nichts im Ausbau');
  const extra = [];
  if (m.tower) extra.push(el('span', {}, img('clockTower'), m.tower.ready ? t('bereit') : clock(m.tower.readyAt, now)));
  for (const b of m.boosts) extra.push(el('span', {}, img(b.type), clock(b.end, now)));
  return [el('div', { class: 'mini' }, big, el('div', { class: 'mini-sub' }, sub),
    extra.length ? el('div', { class: 'mini-row' }, extra) : null)];
}

// Boosts & Helfer: laufende Tränke, Helfer-Bereitschaft, Uhrenturm
function viewBoosts(r, m, now) {
  const items = m.boosts.map((b) => ({ at: b.end, ok: true, icon: b.type,
    title: BOOST_TYPES[b.type]?.[LANG] || b.type, sub: t('aktiv, noch {d}', { d: left(b.end - now) }) }));
  const rows = m.helpers.map((h) => ({ at: h.ready ? null : h.readyAt, ok: h.ready,
    title: t('{name} (Stufe {n})', { name: h.name, n: h.level }), sub: h.ready ? t('bereit') : t('in {d}', { d: left(h.readyAt - now) }) }));
  if (m.tower) rows.push({ at: m.tower.ready ? null : m.tower.readyAt, ok: m.tower.ready, group: 'builder_builders', icon: 'clockTower',
    title: t('Uhrenturm'), sub: m.tower.ready ? t('bereit') : t('in {d}', { d: left(m.tower.readyAt - now) }) });
  const hero = items[0] || { at: null, title: t('Kein Trank aktiv') };
  return layout(r, now, hero, [...items.slice(1), ...rows], []);
}

// Liste: freie Plätze und die nächsten Fertig-Zeiten mit Restzeit
function viewList(r, m, now) {
  const items = [
    ...m.free.map((f) => ({ at: null, ok: true, group: f.group, title: t('{g}: Platz frei', { g: gname(f.group) }), sub: f.next ? f.next.name : null })),
    ...m.upcoming.map((u) => ({ at: u.finishAt, group: u.group, title: upText(u), sub: t('in {d}', { d: left(u.finishAt - now) }) })),
  ];
  if (!items.length) items.push({ at: null, title: t('Nichts im Ausbau') });
  const tower = m.tower ? el('span', {}, img('clockTower'), m.tower.ready ? t('bereit') : clock(m.tower.readyAt, now)) : null;
  return layout(r, now, items[0], items.slice(1), [tower, heroLine(m)]);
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
  const m = widgetModel(r, sim, slots, { now, village, towerHidden: (state.quickHidden || []).includes('clockTower'), ignored: state.ignored });
  $('w').replaceChildren(...RENDER[view](r, m, now).filter(Boolean));
}

/** Aus den Konto-Einträgen (localStorage-Schlüssel) den Stand des Dorfs aus dem Link bzw. des zuletzt angezeigten bauen. */
function fromKeys(keys) {
  if (!keys) return null;
  const val = (k, d) => { try { return keys[k]?.v != null ? JSON.parse(keys[k].v) : d; } catch { return d; } };
  const villages = val('planner.villages', {});
  const tag = widgetVillage(location.search, villages, keys['planner.current']?.v);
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
    ignored: val('planner.ignore', {})[tag] || [],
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

// Groß geöffnet: neuen Export direkt aus der Zwischenablage übernehmen. Das Lesen muss hier beim Tippen
// passieren (Browser erlauben es nur nach einer Berührung); die Hauptseite übernimmt dann den Text.
$('paste').textContent = t('Neuen Export einfügen');
$('site').textContent = t('Zur Seite');
$('paste').addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text && text.includes('"timestamp"')) sessionStorage.setItem('planner.pendingImport', text);
  } catch { /* ohne Erlaubnis: die Seite zeigt die Einfügen-Karte */ }
  location.href = './#einfuegen';
});

(async () => {
  if (!id) { $('w').replaceChildren(el('p', { class: 'err' }, t('Kein Widget-Link – auf der Seite unter „Widget“ einrichten.'))); return; }
  game = await (await fetch('data/game.json')).json();
  await load();
  // Zeiten jede Minute neu, Stand alle 10 Minuten neu laden
  setInterval(() => { if (Date.now() - loadedAt > 10 * 60e3) load(); else if (state) render(); }, 60e3);
})();
