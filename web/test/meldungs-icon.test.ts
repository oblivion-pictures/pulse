import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { MELDUNGS_ICON, meldungsIcon } from '../src/lib/notifications/meldungsIcon.ts';

const ORIGIN = 'https://app.example';

test('Meldungs-Icon: ohne Angabe das Pulse-Zeichen', () => {
  assert.equal(meldungsIcon(undefined, ORIGIN), MELDUNGS_ICON);
  assert.equal(meldungsIcon(null, ORIGIN), MELDUNGS_ICON);
  assert.equal(meldungsIcon('', ORIGIN), MELDUNGS_ICON);
});

test('Meldungs-Icon: vom eigenen Ursprung bleibt es stehen', () => {
  assert.equal(meldungsIcon('/pulse-mark.svg', ORIGIN), '/pulse-mark.svg');
  assert.equal(meldungsIcon('/icons/gruppe.webp?v=2', ORIGIN), '/icons/gruppe.webp?v=2');
  assert.equal(meldungsIcon(`${ORIGIN}/icons/gruppe.webp`, ORIGIN), `${ORIGIN}/icons/gruppe.webp`);
});

test('Meldungs-Icon: von anderswo faellt es auf das Pulse-Zeichen zurueck', () => {
  // Sicherheits-Scan 2026-12-28: der Browser laedt `icon` als Bild - eine
  // Adresse aus einer Server-Antwort waere ein Auftruf an einen Dritten.
  for (const fremd of [
    'https://cdn.example/spur.png',
    '//cdn.example/protocol-relativ.png',
    'http://app.example/anderes-schema.png',
    'data:image/png;base64,iVBORw0KGgo=',
    'javascript:alert(1)',
    'https:///kein-host'
  ]) {
    assert.equal(meldungsIcon(fremd, ORIGIN), MELDUNGS_ICON, fremd);
  }
});

test('Meldungs-Icon: der Service Worker trägt dieselbe Regel (Push-Payload)', () => {
  // Der Worker importiert bewusst nur $service-worker; seine Fassung ist eine
  // Inline-Kopie. Der Test hält fest, dass der Push-Pfad sie wirklich nutzt.
  const quelle = readFileSync(new URL('../src/service-worker.ts', import.meta.url), 'utf8');
  assert.match(quelle, /icon: meldungsIcon\(payload\.icon\)/);
  assert.match(quelle, /new URL\(wert, sw\.location\.origin\)\.origin === sw\.location\.origin/);
});
