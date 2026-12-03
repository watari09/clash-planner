#!/usr/bin/env node
// Schlüssel für Push-Benachrichtigungen erzeugen und direkt als Geheimnis beim Worker ablegen.
// Nur einmal nötig: Ein neuer Schlüssel macht alle bestehenden Push-Anmeldungen ungültig.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../server/', import.meta.url));
const wrangler = (args, input) => execFileSync('npx', ['wrangler', ...args], { cwd, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] });
if (wrangler(['secret', 'list']).includes('VAPID_JWK') && !process.argv.includes('--force')) {
  console.log('VAPID_JWK gibt es schon (neu erzeugen nur mit --force).');
  process.exit(0);
}
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
wrangler(['secret', 'put', 'VAPID_JWK'], JSON.stringify({ kty, crv, x, y, d }));
console.log('VAPID_JWK gespeichert.');
