import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  KREIS_GROESSE,
  KREIS_RAND,
  klemmenKreisPos,
  menueRichtung,
  standardKreisPos
} from '../src/lib/components/mobile/voiceKreisLage.ts';

const iphone = {
  breite: 390,
  hoehe: 844,
  safeTop: 59,
  safeBottom: 34,
  safeLeft: 0,
  safeRight: 0
};

test('klemmenKreisPos respektiert Safe-Areas oben, unten und seitlich', () => {
  const oben = klemmenKreisPos(-100, -50, iphone);
  assert.equal(oben.x, KREIS_RAND);
  assert.equal(oben.y, iphone.safeTop + KREIS_RAND);

  const unten = klemmenKreisPos(9999, 9999, iphone);
  assert.equal(unten.x, iphone.breite - KREIS_GROESSE - KREIS_RAND);
  assert.equal(unten.y, iphone.hoehe - iphone.safeBottom - KREIS_GROESSE - KREIS_RAND);

  const quer = { breite: 844, hoehe: 390, safeTop: 0, safeBottom: 21, safeLeft: 59, safeRight: 59 };
  const links = klemmenKreisPos(0, 100, quer);
  assert.equal(links.x, 59 + KREIS_RAND);
  const rechts = klemmenKreisPos(900, 100, quer);
  assert.equal(rechts.x, 844 - 59 - KREIS_GROESSE - KREIS_RAND);
});

test('standardKreisPos landet immer innerhalb der nutzbaren Fläche', () => {
  const p = standardKreisPos(iphone);
  assert.ok(p.x >= KREIS_RAND && p.x <= iphone.breite - KREIS_GROESSE - KREIS_RAND);
  assert.ok(p.y >= iphone.safeTop + KREIS_RAND);
  assert.ok(p.y <= iphone.hoehe - iphone.safeBottom - KREIS_GROESSE - KREIS_RAND);
});

test('menueRichtung öffnet nach unten bei genug Platz und nach oben am unteren Rand', () => {
  assert.equal(menueRichtung(120, iphone), 'unten');
  // Nahe am unteren Rand (Home-Balken) — nach unten reicht der Platz nicht,
  // also klappt das Menü nach oben auf, statt abgeschnitten zu werden.
  const ganzUnten = iphone.hoehe - iphone.safeBottom - KREIS_GROESSE - KREIS_RAND;
  assert.equal(menueRichtung(ganzUnten, iphone), 'oben');
  // Startposition (~58 % von 844 = 490): unten sind ~248 px frei → passt noch nach unten
  const start = standardKreisPos(iphone);
  assert.equal(menueRichtung(start.y, iphone), 'unten');
});
