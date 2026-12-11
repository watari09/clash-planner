// Neues Dorf mit niedrigem Rathaus: keine Event-Fallen, nichts Gesperrtes als Vorschlag.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { progress } from '../src/village.js';

const game = JSON.parse(readFileSync(new URL('../data/game.json', import.meta.url)));
const village = (th, extra = []) => ({
  tag: '#TEST', timestamp: 0,
  buildings: [{ data: 1000001, lvl: th }, { data: 1000007, lvl: 1 }, ...extra],
  traps: [], units: [], spells: [], heroes: [],
});
const allItems = (p) => p.home.categories.flatMap((c) => c.items);
const find = (p, en) => allItems(p).find((i) => game.items[String(i.id)].name.en === en);

test('Schrumpf- und Frostfalle (nur aus Events) tauchen nie auf', () => {
  for (const th of [4, 5, 8, 12, 17]) {
    const p = progress(village(th), game);
    assert.equal(find(p, 'Shrink Trap'), undefined, `RH ${th}`);
    assert.equal(find(p, 'Freeze Trap'), undefined, `RH ${th}`);
  }
});

test('Barbarenkönig ohne Heldenhalle: gesperrt; mit Heldenhalle 1: startbar', () => {
  const ohne = find(progress(village(5), game), 'Barbarian King');
  assert.deepEqual(ohne.next.locked, { need: 'heroHall', level: 1 });
  const mit = find(progress(village(5, [{ data: 1000071, lvl: 1 }]), game), 'Barbarian King');
  assert.equal(mit.next.locked, null);
});

test('Truppen über der Labor-Stufe sind gesperrt', () => {
  const p = progress({ ...village(8), units: [{ data: 4000000, lvl: 2 }] }, game);
  const barb = allItems(p).find((i) => i.id === 4000000);
  assert.deepEqual(barb.next.locked, { need: 'lab', level: 3 });
});
