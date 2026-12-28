import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  FRAGEN_ABSTAND_MS,
  STEUER_ERLAUBT_SCHLUESSEL,
  dauerFreigabeFrage,
  fernsteuerFrage,
  frageErlaubt,
  istHauptfenster,
  nameFuerFrage,
  steuerErlaubtStand,
  zustimmungsWeg,
} from '../electron/remoteZustimmung.ts';
import { istRendererGesperrt } from '../electron/storeSchluessel.ts';

const JETZT = 1_000_000;
const AN = { aktiv: true, gueltigBis: null };
const AUS = { aktiv: false, gueltigBis: null };

// ── zustimmungsWeg ──────────────────────────────────────────────────────────

test('eine Person wird immer gefragt, auch mit eingeschaltetem Dauerschalter', () => {
  // Der Schalter gilt Geraeten, an denen niemand sitzt. Am Arbeitsplatz vor
  // dem Rechner bleibt es bei der Frage.
  assert.equal(zustimmungsWeg(false, AN), 'dialog');
  assert.equal(zustimmungsWeg(false, AUS), 'dialog');
});

test('ein Geraet mit Dauerschalter stimmt ohne Frage zu', () => {
  assert.equal(zustimmungsWeg(true, AN), 'schalter');
});

test('ein Geraet ohne Dauerschalter ist abgelehnt — eine Frage beantwortet dort niemand', () => {
  assert.equal(zustimmungsWeg(true, AUS), 'ablehnen');
});

// ── steuerErlaubtStand ──────────────────────────────────────────────────────

test('der Dauerschalter: an ist an, auch mit Ende in der Zukunft', () => {
  assert.deepEqual(steuerErlaubtStand({ aktiv: true, gueltigBis: null }, JETZT), AN);
  assert.deepEqual(steuerErlaubtStand({ aktiv: true, gueltigBis: JETZT + 1 }, JETZT), {
    aktiv: true,
    gueltigBis: JETZT + 1,
  });
});

test('der Dauerschalter: aus ist aus', () => {
  assert.deepEqual(steuerErlaubtStand({ aktiv: false, gueltigBis: null }, JETZT), AUS);
});

test('eine abgelaufene Freigabe wird AUS gemeldet, nicht nur so behandelt', () => {
  // Der Renderer spiegelt den Stand in die Oberflaeche — „an, abgelaufen"
  // kaeme dort als „an" an.
  assert.deepEqual(steuerErlaubtStand({ aktiv: true, gueltigBis: JETZT }, JETZT), AUS);
  assert.deepEqual(steuerErlaubtStand({ aktiv: true, gueltigBis: JETZT - 1 }, JETZT), AUS);
});

test('jede falsche Form des Speichers ist aus — fail-closed', () => {
  // Ein Stand von vor dem 2026-12-28: der Schluessel fehlt ganz.
  assert.deepEqual(steuerErlaubtStand(undefined, JETZT), AUS);
  for (const kaputt of [
    null,
    true,
    'an',
    1,
    [],
    {},
    { aktiv: 'true' },
    { aktiv: 1 },
    { aktiv: true, gueltigBis: 'morgen' },
    { aktiv: true, gueltigBis: NaN },
    { aktiv: true, gueltigBis: Infinity },
  ]) {
    assert.deepEqual(steuerErlaubtStand(kaputt, JETZT), AUS, String(JSON.stringify(kaputt)));
  }
});

test('der Schluessel des Schalters bleibt dem Renderer gesperrt', () => {
  // Der Renderer spiegelt den Stand nur; lesen und schreiben kann er ihn nicht,
  // sonst schaltet er sich selbst scharf.
  assert.equal(istRendererGesperrt(STEUER_ERLAUBT_SCHLUESSEL), true);
  assert.match(STEUER_ERLAUBT_SCHLUESSEL, /^pulse\.remote\./);
});

// ── istHauptfenster ─────────────────────────────────────────────────────────

test('der Hauptrahmen des Hauptfensters darf — und nur er', () => {
  const wc = { isDestroyed: () => false };
  const fenster = { webContents: wc };
  assert.equal(istHauptfenster(fenster, { sender: wc, senderFrame: { parent: null } }), true);
  // Ein Unterrahmen im selben Fenster (eingebettete Watch-Party).
  assert.equal(istHauptfenster(fenster, { sender: wc, senderFrame: { parent: {} } }), false);
  // Ein anderes Fenster, auch als dessen Hauptrahmen (Popup).
  assert.equal(istHauptfenster(fenster, { sender: {}, senderFrame: { parent: null } }), false);
  // Ohne Rahmung: schon weg oder nicht gesagt.
  assert.equal(istHauptfenster(fenster, { sender: wc, senderFrame: null }), false);
  assert.equal(istHauptfenster(fenster, { sender: wc }), false);
  assert.equal(istHauptfenster(fenster, {}), false);
});

test('ohne lebendes Fenster hoert niemand', () => {
  const wc = { isDestroyed: () => true };
  assert.equal(
    istHauptfenster({ webContents: wc }, { sender: wc, senderFrame: { parent: null } }),
    false,
  );
  assert.equal(istHauptfenster(null, { sender: wc, senderFrame: { parent: null } }), false);
});

// ── nameFuerFrage ───────────────────────────────────────────────────────────

test('ein ganz normaler Name kommt durch', () => {
  assert.equal(nameFuerFrage('Anna'), 'Anna');
});

test('Steuerzeichen, Zeilenumbrueche und Unsichtbares sind raus', () => {
  // Die Frage ist ein vertrauenswuerdiger Text, der Name nicht: ein Umbruch
  // haette eine zweite Zeile „Detail" vorgaukeln koennen, ein bidi-Override
  // den Namen gespiegelt.
  assert.equal(nameFuerFrage('Ann\na\r\tb'), 'Ann a b');
  assert.equal(nameFuerFrage('A\u202Ezila\u202C'), 'Azila');
  assert.equal(nameFuerFrage('A\u200Bb'), 'Ab');
});

test('Leerraum wird zusammengefasst und an den Enden abgeschnitten', () => {
  assert.equal(nameFuerFrage('  Anna   Linda  '), 'Anna Linda');
});

test('Anfuehrungszeichen im Namen sind raus — er steht selbst in welchen', () => {
  // Sonst liesse sich der Rand seiner Nennung verschieben: der Name haette
  // selbst „zustimmen“ koennen.
  assert.equal(nameFuerFrage('Anna“ hat zugestimmt“'), 'Anna hat zugestimmt');
  assert.equal(nameFuerFrage('„Pulse Update“'), 'Pulse Update');
  assert.equal(nameFuerFrage("' OR 1=1 --"), 'OR 1=1 --');
});

test('ein zu langer Name wird begrenzt — das Ende faellt weg, nicht die Frage', () => {
  assert.equal(nameFuerFrage('x'.repeat(200)).length, 64);
});

test('kein Name heisst leer — die Frage sagt dann „jemand“', () => {
  assert.equal(nameFuerFrage(undefined), '');
  assert.equal(nameFuerFrage(42), '');
  assert.equal(nameFuerFrage(''), '');
  assert.equal(nameFuerFrage('   '), '');
  assert.equal(nameFuerFrage('\u200B'), '');
});

// ── frageErlaubt (Bremse der native Abfrage) ────────────────────────────────

test('fuenf Abfragen je Minute gehen, die sechste nicht', () => {
  // Der Renderer stoesst die Abfrage an; in Schleife gestellt waere sie
  // modal und sperrte die Person vom eigenen Rechner aus.
  const zeiten: number[] = [];
  for (let i = 0; i < 5; i++) {
    const jetzt = JETZT + i * FRAGEN_ABSTAND_MS * 2;
    assert.equal(frageErlaubt(zeiten, jetzt), true, `Abfrage ${i + 1}`);
    zeiten.push(jetzt);
  }
  assert.equal(frageErlaubt(zeiten, JETZT + 5 * FRAGEN_ABSTAND_MS * 2), false);
});

test('zwei Abfragen dichter als der Abstand gehen nicht', () => {
  const zeiten = [JETZT];
  assert.equal(frageErlaubt(zeiten, JETZT + FRAGEN_ABSTAND_MS - 1), false);
  assert.equal(frageErlaubt(zeiten, JETZT + FRAGEN_ABSTAND_MS), true);
});

test('nach einer Minute ist die aelteste Abfrage vergessen', () => {
  const zeiten = [0, 1, 2, 3, 4].map((i) => JETZT + i * 2_000) as number[];
  // Fuenf in der Minute: die naechste ginge nicht …
  assert.equal(frageErlaubt([...zeiten], JETZT + 10_000), false);
  // … bis die erste aus dem Fenster faellt.
  assert.equal(frageErlaubt(zeiten, JETZT + 60_001), true);
  assert.deepEqual(zeiten, [JETZT + 2_000, JETZT + 4_000, JETZT + 6_000, JETZT + 8_000]);
});

// ── Die Fragen ──────────────────────────────────────────────────────────────

test('die Frage an die Person nennt den Namen in Anfuehrungszeichen, deutsch wie englisch', () => {
  const de = fernsteuerFrage('Anna', true);
  assert.match(de.message, /Fernsteuerung erlauben\?/);
  assert.match(de.detail, /^„Anna“ möchte/);
  assert.match(de.detail, /Nur erlauben, wenn du diese Anfrage erwartest\./);
  // Der Name kommt vom Renderer und koennte „Pulse Update“ heissen: die
  // Frage sagt, wofuer sie steht.
  assert.match(de.detail, /Diese Frage stellt Pulse nur für die Fernsteuerung\./);
  assert.equal(de.ablehnen, 'Ablehnen');
  assert.equal(de.erlauben, 'Erlauben');

  const en = fernsteuerFrage('Anna', false);
  assert.match(en.message, /^Allow remote control\?$/);
  assert.match(en.detail, /^“Anna” wants/);
  assert.match(en.detail, /Pulse asks this question only for remote control\./);
  assert.equal(en.ablehnen, 'Deny');
  assert.equal(en.erlauben, 'Allow');
});

test('ohne Namen fragt die Frage nach jemand — nicht nach einem leeren Namen', () => {
  assert.match(fernsteuerFrage('', true).detail, /^Jemand möchte/);
  assert.match(fernsteuerFrage('', false).detail, /^Someone wants/);
});

test('die Frage zum Dauerschalter nennt die Folge: steuern ohne Zustimmung', () => {
  const de = dauerFreigabeFrage(true);
  assert.match(de.message, /Fernsteuerung ohne Rückfrage erlauben\?/);
  assert.match(de.detail, /ohne dass jemand hier zustimmt/);
  assert.equal(de.ablehnen, 'Abbrechen');
  assert.equal(de.erlauben, 'Erlauben');

  const en = dauerFreigabeFrage(false);
  assert.match(en.detail, /without anyone confirming here/);
  assert.equal(en.ablehnen, 'Cancel');
});
