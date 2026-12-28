/**
 * Die Zustimmung zur Fernsteuerung liegt beim Hauptprozess
 * (`remote/zustimmungRegel.ts`, Sicherheits-Scan 2026-12-28): was der Renderer
 * daraus macht — der Grund einer Absage und der Spiegel des Dauerschalters.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ABGELEHNT_NOTAUS, abwehrGrund, spiegelAusOriginal } from '../src/lib/remote/zustimmungRegel.ts';

test('Notaus ist die eine Absage mit bekannter Ursache — derselbe Text wie am Gerät', () => {
  // `geraeteanbindung.ts::geraeteEntscheid` lehnt mit diesem Grund ab, wenn der
  // Schalter aus ist; der Hauptprozess sagt mit `notaus` dasselbe.
  assert.equal(abwehrGrund('notaus'), ABGELEHNT_NOTAUS);
});

test('jede andere Absage sagt nur: am Rechner kam kein Ja', () => {
  // Die Person lehnte ab, die Abfrage lief schon, kein Fenster, die Brücke
  // brach — für das Einschlaf-Protokoll des Geräts ist das ein Vorgang.
  for (const fehler of ['abgelehnt', 'bruch', 'forbidden', 'session_id ungueltig', '']) {
    assert.equal(abwehrGrund(fehler), 'Anfrage am Rechner abgelehnt', fehler);
  }
  assert.equal(abwehrGrund(undefined), 'Anfrage am Rechner abgelehnt');
});

test('der Spiegel des Schalters folgt dem Original: an ohne Ende ist dauerhaft', () => {
  assert.deepEqual(spiegelAusOriginal({ aktiv: true, gueltigBis: null }), {
    aktiv: true,
    geltung: 'dauerhaft',
    gueltigBis: null,
  });
});

test('der Spiegel des Schalters folgt dem Original: an mit Ende ist befristet', () => {
  assert.deepEqual(spiegelAusOriginal({ aktiv: true, gueltigBis: 1_900_000_000_000 }), {
    aktiv: true,
    geltung: 'befristet',
    gueltigBis: 1_900_000_000_000,
  });
});

test('aus ist aus, ohne Rest — der Spiegel wird nie größer als das Original', () => {
  // Der Hauptprozess meldet eine abgelaufene Freigabe bereits ohne Ende; käme
  // trotzdem ein Ende mit, gehört es nicht in den Spiegel einer ausgeschalteten
  // Freigabe (das Original sagt aus, und das Original hat recht).
  const aus = { aktiv: false, geltung: 'dauerhaft', gueltigBis: null };
  assert.deepEqual(spiegelAusOriginal({ aktiv: false, gueltigBis: null }), aus);
  assert.deepEqual(spiegelAusOriginal({ aktiv: false, gueltigBis: 1_900_000_000_000 }), aus);
});
