import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { neueUuid, zufaelligeHex } from '../src/lib/utils/uuid.ts';

test('neueUuid liefert gültige, eindeutige UUIDs v4', () => {
  const a = neueUuid();
  const b = neueUuid();
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.match(b, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(a, b);
});

test('Fallback greift, wenn crypto.randomUUID fehlt (z. B. http://10.0.2.2 in der Dev-WebView)', () => {
  const nativ = crypto.randomUUID;
  // @ts-expect-error — simuliert fehlende Funktion in Non-Secure-Contexts
  crypto.randomUUID = undefined;
  try {
    assert.equal(typeof neueUuid(), 'string');
    assert.match(neueUuid(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  } finally {
    crypto.randomUUID = nativ;
  }
});

test('zufaelligeHex: geforderte Länge, nur Hex-Ziffern, und sie streut', () => {
  assert.match(zufaelligeHex(4), /^[0-9a-f]{4}$/);
  assert.match(zufaelligeHex(1), /^[0-9a-f]$/);
  assert.match(zufaelligeHex(32), /^[0-9a-f]{32}$/);
  assert.ok(new Set(Array.from({ length: 200 }, () => zufaelligeHex(4))).size > 150);
});

test('Die Nonce der optimistischen Kopie bleibt n-<Millisekunden>-<4 Hexstellen>', () => {
  // `snowflakeZeit.ts::zeitOderNull` liest die Millisekunden aus der ersten
  // Gruppe hinter `n-`. Eine UUID an dieser Stelle (Sicherheits-Scan 2026-12-28,
  // erster Versuch) begann in (10/16)^8 ≈ 2,3 % der Fälle mit acht Ziffern — ein
  // 1970-Zeitstempel, und die Kopie sortierte ganz nach oben.
  for (const name of ['kanalNachrichtenAktionen.ts', 'vorlaeufigVerschluesselt.ts']) {
    const quelle = readFileSync(
      new URL(`../src/lib/components/chat/${name}`, import.meta.url),
      'utf8'
    );
    assert.match(quelle, /`n-\$\{Date\.now\(\)\}-\$\{zufaelligeHex\(4\)\}`/, name);
  }
});
