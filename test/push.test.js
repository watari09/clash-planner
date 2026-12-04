import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encrypt, vapid, publicKey, allowedEndpoint, b64, unb64 } from '../server/webpush.js';
import { PushAlarm, cleanSub } from '../server/push.js';
import { notifications } from '../src/notify.js';
import { analyze, readVillage } from '../src/village.js';

const game = JSON.parse(readFileSync(new URL('../data/game.json', import.meta.url)));
const text = readFileSync(new URL('./fixtures/village-full.json', import.meta.url), 'utf8');
const village = readVillage(text);
const now = village.timestamp * 1000;

// Beispiel aus RFC 8291, Abschnitt 5 / Anhang A
const UA = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
const AS = { pub: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8', d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' };
const raw = unb64(AS.pub);
const jwk = { kty: 'EC', crv: 'P-256', x: b64(raw.slice(1, 33)), y: b64(raw.slice(33)), d: AS.d };

test('Verschlüsselung stimmt mit dem Beispiel der RFC 8291 überein', async () => {
  const alg = { name: 'ECDH', namedCurve: 'P-256' };
  const keys = {
    privateKey: await crypto.subtle.importKey('jwk', jwk, alg, false, ['deriveBits']),
    publicKey: await crypto.subtle.importKey('raw', raw, alg, true, []),
  };
  const out = await encrypt('When I grow up, I want to be a watermelon', UA, { keys, salt: unb64('DGv6ra1nlYgDCS1FRnbzlw') });
  assert.equal(b64(out), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('VAPID-Unterschrift ist gültig', async () => {
  assert.equal(publicKey(jwk), AS.pub);
  const h = await vapid('https://fcm.googleapis.com/fcm/send/x', jwk, 'https://example.org/');
  const [, a, b, sig] = h.match(/^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=/);
  const key = await crypto.subtle.importKey('raw', raw, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, unb64(sig), new TextEncoder().encode(`${a}.${b}`)));
  assert.equal(JSON.parse(new TextDecoder().decode(unb64(b))).aud, 'https://fcm.googleapis.com');
});

test('nur echte Push-Dienste als Ziel', () => {
  assert.ok(allowedEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
  assert.ok(allowedEndpoint('https://web.push.apple.com/abc'));
  for (const bad of ['http://fcm.googleapis.com/x', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.example/', 'https://evilpush.apple.com.x/', 'quatsch', undefined]) assert.ok(!allowedEndpoint(bad), String(bad));
  assert.equal(cleanSub({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'kurz', auth: 'x' } }), null);
});

function alarm(statuses = {}) {
  const m = new Map(); const kv = new Map([['user:U', '{"token":"T"}']]); const sent = [];
  const storage = {
    at: null,
    get: async (k) => structuredClone(m.get(k)), put: async (k, v) => { m.set(k, structuredClone(v)); },
    setAlarm: async (t) => { storage.at = t; }, deleteAlarm: async () => { storage.at = null; }, deleteAll: async () => m.clear(),
  };
  const env = { VAPID_JWK: JSON.stringify(jwk), KV: { get: async (k) => kv.get(k) ?? null },
    fetch: async (url) => { sent.push(url); return { status: statuses[url] ?? 201 }; } };
  const o = new PushAlarm({ storage }, env);
  const call = (op, data, token = 'T') => o.fetch(new Request('https://push/', { method: 'POST', body: JSON.stringify({ op, uid: 'U', token, data }) }));
  return { o, m, kv, sent, storage, call };
}
const ev = (...events) => ({ v: 1, events });
const sub = (n) => ({ endpoint: `https://fcm.googleapis.com/${n}`, keys: UA });

test('Wecker: steht auf dem nächsten Termin, sendet Fälliges einmal, vergisst tote Geräte', async () => {
  const a = alarm({ 'https://fcm.googleapis.com/tot': 410 });
  const t0 = Date.now();
  await a.call('events', ev({ at: t0 + 9e6, title: 'später' }));
  assert.equal(a.storage.at, null); // noch kein Gerät
  await a.call('subscribe', sub('ok'));
  await a.call('subscribe', sub('tot'));
  await a.call('subscribe', sub('alt'), 'ALTER_CODE'); // Login-Code wurde zurückgesetzt
  a.m.set('events', [{ at: t0 - 9e7, title: 'uralt' }, { at: t0 - 1000, title: 'jetzt' }, ...a.m.get('events')]);
  await a.o.alarm();
  assert.deepEqual(a.sent, ['https://fcm.googleapis.com/ok', 'https://fcm.googleapis.com/tot']);
  assert.ok(!a.m.get('subs').some((s) => s.endpoint.endsWith('tot')));
  assert.equal(a.storage.at, t0 + 9e6);
  await a.o.alarm();
  assert.equal(a.sent.length, 2);
});

test('Wecker: Störung beim Push-Dienst → begrenzte Wiederholung nur für dieses Gerät', async () => {
  const st = { 'https://fcm.googleapis.com/a': 503 };
  const a = alarm(st);
  await a.call('subscribe', sub('a')); await a.call('subscribe', sub('b'));
  a.m.set('events', [{ at: Date.now() - 1, title: 'x' }]);
  for (let i = 0; i < 6; i++) await a.o.alarm();
  assert.equal(a.sent.filter((u) => u.endsWith('/b')).length, 1);
  assert.equal(a.sent.filter((u) => u.endsWith('/a')).length, 4);
  assert.equal(a.storage.at, null);
});

test('Wecker: gelöschtes Konto → alles weg, nichts gesendet', async () => {
  const a = alarm();
  await a.call('subscribe', sub('a')); a.m.set('events', [{ at: Date.now() - 1, title: 'x' }]);
  a.kv.clear();
  await a.o.alarm();
  assert.equal(a.sent.length, 0);
  assert.equal(a.m.size, 0);
});

test('Termine: alle laufenden Upgrades, Uhrenturm, Helfer zusammen; abwählbar; nur Künftiges', () => {
  const r = analyze(village, game);
  const base = { villages: { '#TEST': text }, lang: 'de' };
  const all = notifications(base, game, now);
  assert.equal(all.filter((e) => e.tag.includes(':u:')).length, r.running.length);
  assert.equal(all.filter((e) => e.tag.includes('helpers')).length, 1);
  assert.equal(all.filter((e) => e.tag.endsWith(':tower')).length, 1);
  assert.ok(all.every((e, i) => e.at > now && (!i || e.at >= all[i - 1].at)));
  assert.equal(new Set(all.map((e) => e.tag)).size, all.length);
  assert.ok(notifications({ ...base, prefs: { upgrades: false, helpers: false } }, game, now).every((e) => e.tag.endsWith(':tower')));
  assert.deepEqual(notifications(base, game, now + 1e11), []);
});

test('Termine: Boost verschiebt die Zeit, mehrere Dörfer tragen ihren Namen, kaputtes Dorf stört nicht', () => {
  const base = { villages: { '#TEST': text, '#KAPUTT': '{' }, names: { '#TEST': 'Haupt' } };
  const first = (b) => notifications({ ...base, boosts: b }, game, now + 2000).find((e) => e.tag.includes(':home_builders:'));
  assert.ok(first({}).title.startsWith('Haupt: '));
  assert.ok(first({ '#TEST': [{ type: 'builderPotion', at: now + 1000 }] }).at < first({}).at);
});

test('Worker: Push-Routen nur mit Login, öffentlicher Schlüssel ohne', async () => {
  const { default: worker } = await import('../server/worker.js');
  const { createHash } = await import('node:crypto');
  const code = 'C'.repeat(32);
  const hash = createHash('sha256').update(code).digest('hex');
  const calls = [];
  const env = {
    VAPID_JWK: JSON.stringify(jwk),
    KV: { get: async (k) => (k === `token:${hash}` ? 'U' : null) },
    PUSH: { idFromName: (n) => n, get: (id) => ({ fetch: async (u, o) => { calls.push([id, JSON.parse(o.body)]); return new Response('{"ok":true}'); } }) },
  };
  const req = (path, opts) => worker.fetch(new Request(`https://x/v1/${path}`, opts), env);
  assert.equal((await (await req('push/key')).json()).key, AS.pub);
  assert.equal((await req('me/push/events', { method: 'POST', body: '[]' })).status, 401);
  assert.equal(calls.length, 0);
  const ok = await req('me/push/events', { method: 'POST', body: '[]', headers: { Authorization: `Bearer ${code}` } });
  assert.equal(ok.status, 200);
  assert.deepEqual(calls, [['U', { op: 'events', uid: 'U', token: hash, data: [] }]]);
});

test('mehrmals exportieren: alte Zeiten werden ersetzt, knapp Verschobenes nicht doppelt gemeldet', async () => {
  const a = alarm();
  const t0 = Date.now(); const min = 60e3;
  const x = (m, key = 'xbogen8') => ({ at: t0 + m * min, title: key, tag: `${key}${m}`, key });
  const times = () => a.m.get('events').map((e) => Math.round((e.at - t0) / min));
  await a.call('subscribe', sub('a'));
  await a.call('events', ev(x(300)));
  await a.call('events', ev(x(30))); // Trank benutzt, neu exportiert
  assert.deepEqual(times(), [30]);

  // gerade gemeldet, der neue Export sagt aber „noch 5 min“ → keine zweite Meldung, auch bei erneutem Export
  a.m.set('events', [x(-1), x(60)]); // ein zweiter X-Bogen läuft noch
  await a.o.alarm();
  assert.equal(a.sent.length, 1);
  await a.call('events', ev(x(5), x(60)));
  assert.deepEqual(times(), [60]);
  await a.call('events', ev(x(4), x(60)));
  assert.deepEqual(times(), [60]);
  // zweiter X-Bogen rückt durch einen Trank nah heran → bleibt, er wurde noch nicht gemeldet
  await a.call('events', ev(x(10)));
  assert.deepEqual(times(), [10]);
  // deutlich spätere Zeit (neues Upgrade oder grob falsche Schätzung) → wird gemeldet
  await a.call('events', ev(x(10), x(120)));
  assert.deepEqual(times(), [10, 120]);
});

test('Gerät mit älterem Stand überschreibt nichts; Vergangenes kommt nach dem Einschalten nicht nach', async () => {
  const a = alarm();
  const t0 = Date.now();
  await a.call('events', { v: 5, events: [{ at: t0 + 1e6, title: 'neu' }] });
  await a.call('events', { v: 4, events: [{ at: t0 + 2e6, title: 'alt' }] });
  assert.deepEqual(a.m.get('events').map((e) => e.title), ['neu']);
  a.m.set('events', [{ at: t0 - 1000, title: 'vorbei' }]);
  await a.call('subscribe', sub('a'));
  assert.deepEqual(a.m.get('events'), []);
});

test('Auswahl je Dorf: gilt nur dort; ohne eigene Auswahl zählt die frühere gemeinsame', () => {
  const second = JSON.stringify({ ...JSON.parse(text), tag: '#ZWEI' });
  const of = (prefs, tag) => notifications({ villages: { '#TEST': text, '#ZWEI': second }, prefs }, game, now).filter((e) => e.tag.startsWith(tag));
  const off = { upgrades: false, tower: false, helpers: false };
  assert.equal(of({ villages: { '#TEST': off } }, '#TEST').length, 0);
  assert.ok(of({ villages: { '#TEST': off } }, '#ZWEI').length > 3);
  assert.deepEqual(of({ upgrades: false, helpers: false }, '#ZWEI').map((e) => e.key), ['#ZWEI:tower']);
  assert.deepEqual(of({ ...off, villages: { '#ZWEI': { ...off, tower: true } } }, '#ZWEI').map((e) => e.key), ['#ZWEI:tower']);
});

test('Termine: ausgeblendete Bereiche melden sich nicht', () => {
  const base = { villages: { '#TEST': text }, lang: 'de' };
  const ups = (input) => notifications(input, game, now).filter((e) => e.tag.includes(':u:'));
  const starLab = (list) => list.filter((e) => e.tag.includes(':u:star_lab:'));
  assert.ok(starLab(ups(base)).length > 0);
  const without = ups({ ...base, ignore: { '#TEST': ['star_lab'] } });
  assert.equal(starLab(without).length, 0);
  assert.equal(without.length, ups(base).length - starLab(ups(base)).length);
  // anderes Dorf ausgeblendet: dieses bleibt
  assert.equal(ups({ ...base, ignore: { '#ANDERS': ['star_lab'] } }).length, ups(base).length);
});
