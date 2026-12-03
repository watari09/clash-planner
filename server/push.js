// Push-Wecker je Konto (Durable Object): merkt sich Geräte und Termine und wacht genau zum nächsten Termin auf.
//   uid, subs: [{ endpoint, keys, token }], events: [{ at, title, body, tag, key }]
//   v: Stand der Daten, aus denen events berechnet wurde; sent: [{ key, at }] zuletzt Gemeldetes
// token = Hash des Login-Codes, mit dem sich das Gerät angemeldet hat: Nach `users.mjs reset` bekommt ein
// altes Gerät nichts mehr, bis es sich neu anmeldet. Nach `remove` löscht sich der Wecker selbst.

import { send, allowedEndpoint } from './webpush.js';

const SUBJECT = 'https://watari09.github.io/clash-planner/';
const MAX_SUBS = 10;
const MAX_EVENTS = 100;
const LATE = 4 * 3600e3; // ältere Termine nicht mehr melden
const RETRY = 60e3;
const PENDING = 5 * 60e3; // so lange kann eine fällige Meldung noch unterwegs sein (Wiederholungen)
const SAME = 30 * 60e3; // verschiebt sich ein schon gemeldetes Upgrade um weniger, nicht nochmal melden
const str = (s, n) => (typeof s === 'string' ? s.slice(0, n) : '');
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });

export function cleanSub(s) {
  if (!allowedEndpoint(s?.endpoint) || s.endpoint.length > 1000) return null;
  const { p256dh, auth } = s.keys || {};
  if (!/^[\w-]{87}=?$/.test(p256dh || '') || !/^[\w-]{22}(==)?$/.test(auth || '')) return null;
  return { endpoint: s.endpoint, keys: { p256dh, auth } };
}

export function cleanEvents(list) {
  if (!Array.isArray(list)) return null;
  return list.filter((e) => Number.isFinite(e?.at) && typeof e.title === 'string')
    .map((e) => ({ at: e.at, title: str(e.title, 120), body: str(e.body, 200), tag: str(e.tag, 120), key: str(e.key, 120) }))
    .sort((a, b) => a.at - b.at).slice(0, MAX_EVENTS);
}

/**
 * Schon Gemeldetes, das nach einem neuen Export mit leicht späterer Zeit wieder auftaucht, weglassen.
 * Gleiche Gebäude (zwei X-Bögen → 8) haben denselben key: Nur was gegenüber den noch offenen Terminen
 * zusätzlich da ist, kann das schon gemeldete sein.
 */
export function dropRepeated(events, open, sent) {
  const extra = {};
  for (const e of events) extra[e.key] = (extra[e.key] || 0) + 1;
  for (const e of open) extra[e.key] = (extra[e.key] || 0) - 1;
  const left = [...sent];
  const known = new Set(open.map((e) => e.tag)); // unverändert offene Termine bleiben auf jeden Fall
  return events.filter((e) => {
    if (known.has(e.tag)) return true;
    const i = e.key && extra[e.key] > 0 ? left.findIndex((s) => s.key === e.key && Math.abs(e.at - s.at) < SAME) : -1;
    if (i < 0) return true;
    left.splice(i, 1);
    extra[e.key]--;
    return false;
  });
}

export class PushAlarm {
  constructor(ctx, env) { this.store = ctx.storage; this.env = env; }

  async get(key) { return (await this.store.get(key)) || []; }

  /** Wecker auf den nächsten Termin – nur, wenn es auch ein Gerät gibt. */
  async arm(min = 0) {
    const [subs, events] = [await this.get('subs'), await this.get('events')];
    if (subs.length && events.length) await this.store.setAlarm(Math.max(events[0].at, Date.now() + min));
    else await this.store.deleteAlarm();
  }

  /** Anfragen kommen nur vom Worker (Login schon geprüft): { op, uid, token, ... } */
  async fetch(req) {
    const { op, uid, token, data } = await req.json();
    await this.store.put('uid', uid);
    const subs = await this.get('subs');
    if (op === 'subscribe') {
      const sub = cleanSub(data);
      if (!sub) return reply({ error: 'bad subscription' }, 400);
      // Erstes Gerät: Vergangenes nicht nachträglich melden
      if (!subs.length) await this.store.put('events', (await this.get('events')).filter((e) => e.at > Date.now()));
      await this.store.put('subs', [...subs.filter((s) => s.endpoint !== sub.endpoint), { ...sub, token }].slice(-MAX_SUBS));
    } else if (op === 'unsubscribe') {
      await this.store.put('subs', subs.filter((s) => s.endpoint !== data?.endpoint));
    } else if (op === 'events') {
      const list = cleanEvents(data?.events);
      if (!list || !Number.isFinite(data.v)) return reply({ error: 'bad events' }, 400);
      // Ein Gerät mit älterem Stand (z. B. offener Laptop) darf neuere Termine nicht überschreiben
      if (data.v < ((await this.store.get('v')) || 0)) return reply({ ok: true, stale: true });
      const now = Date.now();
      const old = await this.get('events');
      // Gerade fällige, noch nicht gesendete Termine nicht verlieren
      const due = subs.length ? old.filter((e) => e.at <= now && now - e.at < PENDING) : [];
      const events = dropRepeated(list.filter((e) => e.at > now), old.filter((e) => e.at > now),
        [...await this.get('sent'), ...due.filter((e) => !e.only)]);
      await this.store.put('events', [...due, ...events]);
      await this.store.put('v', data.v);
    } else if (op === 'test') {
      const sub = subs.find((s) => s.endpoint === data?.endpoint);
      if (!sub) return reply({ error: 'not subscribed' }, 404);
      const status = await this.send(sub, { title: str(data.title, 120), body: str(data.body, 200), tag: 'test' });
      return reply({ status }, status >= 200 && status < 300 ? 200 : 502);
    } else return reply({ error: 'bad op' }, 400);
    await this.arm();
    return reply({ ok: true });
  }

  send(sub, message) { return send(sub, message, JSON.parse(this.env.VAPID_JWK), SUBJECT, this.env.fetch); }

  async alarm() {
    const user = JSON.parse((await this.env.KV.get(`user:${await this.store.get('uid')}`)) || 'null');
    if (!user) { await this.store.deleteAlarm(); await this.store.deleteAll(); return; }
    const now = Date.now();
    const events = await this.get('events');
    const due = events.filter((e) => e.at <= now);
    // Erst austragen, dann senden: lieber einmal zu wenig als doppelt, falls der Wecker wiederholt wird
    await this.store.put('events', events.filter((e) => e.at > now));
    await this.store.put('sent', [...(await this.get('sent')).filter((s) => now - s.at < 2 * SAME),
      ...due.filter((e) => !e.only).map(({ key, at }) => ({ key, at }))].slice(-MAX_EVENTS));
    const gone = new Set();
    const failed = [];
    for (const e of due.filter((x) => now - x.at < LATE)) {
      const only = e.only; // Wiederholung nur an Geräte, bei denen es nicht geklappt hat
      const retry = [];
      for (const s of await this.get('subs')) {
        if (s.token !== user.token || gone.has(s.endpoint) || (only && !only.includes(s.endpoint))) continue;
        const { at, title, body, tag } = e;
        const status = await this.send(s, { at, title, body, tag });
        if (status === 404 || status === 410) gone.add(s.endpoint);
        else if (status === 0 || status === 429 || status >= 500) retry.push(s.endpoint);
      }
      if (retry.length && (e.tries || 0) < 3) failed.push({ ...e, only: retry, tries: (e.tries || 0) + 1 });
    }
    // Neu lesen: währenddessen kann ein Gerät Termine oder Anmeldungen geändert haben
    if (gone.size) await this.store.put('subs', (await this.get('subs')).filter((s) => !gone.has(s.endpoint)));
    if (failed.length) await this.store.put('events', [...failed, ...await this.get('events')]);
    await this.arm(failed.length ? RETRY : 0);
  }
}
