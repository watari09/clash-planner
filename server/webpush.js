// Web Push ohne Bibliothek: Nachricht verschlüsseln (RFC 8291, aes128gcm) und mit VAPID (RFC 8292) senden.

const enc = new TextEncoder();
export const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const ECDH = { name: 'ECDH', namedCurve: 'P-256' };

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** `fixed` = { salt, keys } nur für den Test mit dem Beispiel aus der RFC. */
export async function encrypt(text, { p256dh, auth }, fixed = {}) {
  const uaPublic = unb64(p256dh);
  const keys = fixed.keys || await crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
  const salt = fixed.salt || crypto.getRandomValues(new Uint8Array(16));
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
  const ua = await crypto.subtle.importKey('raw', uaPublic, ECDH, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: ua }, keys.privateKey, 256));
  const ikm = await hkdf(unb64(auth), secret, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(enc.encode(text), new Uint8Array([2]))));
  return concat(salt, new Uint8Array([0, 0, 16, 0, asPublic.length]), asPublic, body); // Blockgröße 4096
}

/** Öffentlicher VAPID-Schlüssel (für pushManager.subscribe) aus dem geheimen JWK. */
export const publicKey = (jwk) => b64(concat(new Uint8Array([4]), unb64(jwk.x), unb64(jwk.y)));

export async function vapid(endpoint, jwk, subject, now = Date.now()) {
  const part = (o) => b64(enc.encode(JSON.stringify(o)));
  const head = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  const { kty, crv, x, y, d } = jwk;
  const key = await crypto.subtle.importKey('jwk', { kty, crv, x, y, d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head));
  return `vapid t=${head}.${b64(sig)}, k=${publicKey(jwk)}`;
}

/** Nur echte Push-Dienste – sonst könnte ein Konto den Server beliebige Adressen aufrufen lassen. */
export function allowedEndpoint(endpoint) {
  let u;
  try { u = new URL(endpoint); } catch { return false; }
  return u.protocol === 'https:' && !u.port && !u.username
    && (u.hostname === 'fcm.googleapis.com' || /\.(push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/.test(u.hostname));
}

/** Sendet eine Nachricht; gibt den HTTP-Status zurück (0 = keine Verbindung). */
export async function send(sub, message, jwk, subject, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(sub.endpoint, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        Authorization: await vapid(sub.endpoint, jwk, subject),
        'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '14400', Urgency: 'high',
      },
      body: await encrypt(JSON.stringify(message), sub.keys),
    });
    return res.status;
  } catch { return 0; }
}
