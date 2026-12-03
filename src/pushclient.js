// Push-Benachrichtigungen auf diesem Gerät ein-/ausschalten und die Termine fürs Konto hochladen.
import { API } from './sync.js';

const STORE = 'planner.push'; // { on, sig } – nur auf diesem Gerät

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export function createPush(sync) {
  const read = () => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } };
  const write = (o) => localStorage.setItem(STORE, JSON.stringify({ ...read(), ...o }));
  const post = (op, body) => sync.call(`me/push/${op}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const manager = async () => (await navigator.serviceWorker.ready).pushManager;
  const existing = async () => (await manager()).getSubscription();

  async function register() {
    const res = await fetch(`${API}push/key`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { key } = await res.json();
    const applicationServerKey = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const pm = await manager();
    const opts = { userVisibleOnly: true, applicationServerKey };
    let sub;
    try { sub = await pm.subscribe(opts); } catch (e) {
      // noch mit einem alten Server-Schlüssel angemeldet
      const old = e.name === 'InvalidStateError' && await pm.getSubscription();
      if (!old) throw e;
      await old.unsubscribe();
      sub = await pm.subscribe(opts);
    }
    await post('subscribe', sub.toJSON());
  }

  return {
    on: () => !!read().on && pushSupported() && Notification.permission === 'granted',
    /** Muss direkt beim Tippen aufgerufen werden (Erlaubnis-Frage). false = nicht erlaubt. */
    async enable() {
      if (await Notification.requestPermission() !== 'granted') return false;
      await register();
      write({ on: true });
      return true;
    },
    async disable() {
      write({ on: false });
      const sub = await existing();
      if (!sub) return;
      await post('unsubscribe', { endpoint: sub.endpoint }).catch(() => { /* Server merkt es an der toten Adresse */ });
      await sub.unsubscribe();
    },
    /** Nach dem Öffnen/Anmelden: Anmeldung auffrischen (neuer Login-Code, neue Geräteadresse). */
    async refresh() { if (this.on()) await register(); },
    async test(title, body) {
      const sub = await existing();
      await post('test', { endpoint: sub?.endpoint, title, body });
    },
    /** Haben sich die Termine seit dem letzten Hochladen geändert? */
    changed: (events) => read().sig !== JSON.stringify([sync.auth()?.widget, events]),
    /** v = Zeitstempel der neuesten Eingabe; der Server ignoriert ältere Stände. */
    async upload(events, v) {
      await post('events', { events, v });
      write({ sig: JSON.stringify([sync.auth()?.widget, events]) });
    },
  };
}
