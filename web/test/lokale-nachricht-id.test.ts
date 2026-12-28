import { test } from 'node:test';
import assert from 'node:assert/strict';

import { lokaleNachrichtId } from '../src/lib/krypto/lokaleNachrichtId.ts';

test('lokale ID: 19 Ziffern, vorne der Zeitpunkt, hinten sechs Zufallsstellen', () => {
  const vor = Date.now();
  const id = lokaleNachrichtId();
  assert.match(id, /^\d{19}$/);
  const zeit = Number(id.slice(0, 13));
  assert.ok(zeit >= vor && zeit <= Date.now(), `Zeitstempel ${zeit} außerhalb des Aufrufs`);
});

test('lokale ID: der Zufallsteil streut auch innerhalb einer Millisekunde', () => {
  // 300 Aufrufe dauern wenige Millisekunden. Ohne Streuung blieben hoechstens
  // einstellige viele verschiedene Zeitstempel - und damit IDs - uebrig.
  const ids = new Set(Array.from({ length: 300 }, () => lokaleNachrichtId()));
  assert.ok(ids.size >= 250, `nur ${ids.size} verschiedene IDs`);
});

test('lokale ID: die Ziffern kommen aus der Zufallsquelle des Systems, nicht aus Math.random', async (t) => {
  // Sicherheits-Scan 2026-12-28. Die Quelle gibt hier eine feste Folge aus: jedes
  // Byte unter der Verwerfungsgrenze (250) wird Ziffer; 7 -> "7". Ausserdem muss
  // die Verwerfung greifen - 253 etwa liegt ueber der Grenze und darf keine
  // Ziffer "3" beisteuern.
  const cryptoObj = globalThis.crypto;
  const original = cryptoObj.getRandomValues;
  let naechster = 0;
  const folge = [253, 254, 255, 7, 7, 7, 7, 7, 7, 7, 7, 7];
  cryptoObj.getRandomValues = ((bytes: Uint8Array) => {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = folge[naechster % folge.length];
      naechster += 1;
    }
    return bytes;
  }) as typeof original;
  t.after(() => {
    cryptoObj.getRandomValues = original;
  });

  const id = lokaleNachrichtId();
  assert.equal(id.slice(13), '777777');
});
