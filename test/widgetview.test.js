import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readVillage, analyze } from '../src/village.js';
import { simulate } from '../src/planner.js';
import { applyEvents } from '../src/state.js';
import { widgetModel, viewOf, activeBoosts } from '../src/widgetview.js';

const game = JSON.parse(readFileSync(new URL('../data/game.json', import.meta.url)));
const village = readVillage(readFileSync(new URL('./fixtures/village-full.json', import.meta.url), 'utf8'));
const now = village.timestamp * 1000;
const slots = { home_builders: 5, lab: 1, pets: 0, builder_builders: 3, star_lab: 1 };

function model(events = [], at = now, s = slots, extra = {}) {
  const r = applyEvents(analyze(village, game), events, game, village);
  const sim = simulate(village, game, [], r.running, s, { now: at });
  return widgetModel(r, sim, s, { now: at, village, ...extra });
}

test('Ansicht aus dem Link, unbekannte → Standard', () => {
  assert.equal(viewOf('?ansicht=mini'), 'mini');
  assert.equal(viewOf('?ansicht=boosts'), 'boosts');
  assert.equal(viewOf('?ansicht=quatsch'), 'heute');
  assert.equal(viewOf(''), 'heute');
});

test('Heute: Fertigstellungen bis Mitternacht, chronologisch; Uhrenturm nur wenn heute', () => {
  const m = model();
  const end = new Date(now).setHours(24, 0, 0, 0);
  assert.ok(m.today.every((e) => e.at >= now && e.at < end));
  assert.deepEqual(m.today.map((e) => e.at), [...m.today.map((e) => e.at)].sort((a, b) => a - b));
  const towerAt = now + 57004e3;
  assert.equal(m.today.some((e) => e.type === 'tower'), towerAt < end);
  assert.equal(m.tower.ready, false);
  assert.equal(model([], now, slots, { towerHidden: true }).tower, null);
});

test('Mini: freie Plätze gezählt, sonst nächster frei werdender', () => {
  const m = model();
  assert.deepEqual(m.freeCount, {});
  assert.equal(m.nextFree.name, 'Multimörser');
  const m2 = model([], now, { ...slots, home_builders: 7 });
  assert.equal(m2.freeCount.home_builders, 2);
});

test('Boosts: Helfer-Bereitschaft und laufender Trank', () => {
  const m = model([{ type: 'builderPotion', at: now + 60e3 }], now + 120e3);
  assert.equal(m.boosts.length, 1);
  assert.equal(m.boosts[0].type, 'builderPotion');
  assert.equal(m.boosts[0].end, now + 60e3 + game.boosts.builderPotion.sec * 1000);
  assert.equal(m.helpers.length, 2); // Lehrling und Laborgehilfe, nicht der dritte Helfer
  assert.ok(m.helpers.every((h) => !h.ready)); // Arbeitstag läuft beim Export noch
  // Nach Ablauf: nicht mehr aktiv
  assert.equal(model([{ type: 'builderPotion', at: now + 60e3 }], now + 3 * 86400e3).boosts.length, 0);
});

test('Bauarbeitertrank aus dem Export zählt als aktiv', () => {
  const v = { ...village, boosts: { ...village.boosts, builder_boost: 1800 } };
  const r = analyze(v, game);
  r.boosts = [];
  assert.deepEqual(activeBoosts(r, v, now + 60e3), [{ type: 'builderPotion', end: now + 1800e3 }]);
  assert.deepEqual(activeBoosts(r, v, now + 1900e3), []);
});

test('Ausgeblendete Bereiche fehlen im Widget', () => {
  const all = model();
  const m = model([], now, slots, { ignored: ['star_lab', 'builder_builders'] });
  assert.ok(all.upcoming.some((u) => u.group === 'star_lab' || u.group === 'builder_builders'));
  for (const g of ['star_lab', 'builder_builders']) {
    assert.ok(!m.upcoming.some((u) => u.group === g));
    assert.ok(!m.free.some((f) => f.group === g));
    assert.ok(!m.today.some((e) => e.group === g));
  }
  assert.ok(m.upcoming.length > 0); // der Rest bleibt
});

test('Widget-Dorf: ?dorf= aus dem Link, sonst zuletzt gewähltes, sonst erstes', async () => {
  const { widgetVillage } = await import('../src/widgetview.js');
  const { widgetUrl } = await import('../src/sync.js');
  const v = { '#AAA': 1, '#BBB': 2 };
  assert.equal(widgetVillage('?dorf=bbb', v, '#AAA'), '#BBB');
  assert.equal(widgetVillage('?ansicht=mini', v, '#BBB'), '#BBB');
  assert.equal(widgetVillage('?dorf=XYZ', v, null), '#AAA');
  const url = new URL(widgetUrl('k', 'mini', 'https://x/', '#BBB'));
  assert.equal(url.search, '?ansicht=mini&dorf=BBB');
  assert.equal(widgetVillage(url.search, v, '#AAA'), '#BBB');
  assert.equal(widgetUrl('k', 'heute', 'https://x/'), 'https://x/widget.html#k');
});
