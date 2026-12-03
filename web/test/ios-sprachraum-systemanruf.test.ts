import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Der Sprachkanal als Systemanruf (CallKit) auf iOS — Schalter, Vorgabe aus
 * (`SpracheSystemanruf.swift`, `SpracheSystemanrufSession.swift`).
 *
 * Quelltext-Tests nach dem Muster von `sprachraum-carplay-mikro.test.ts`: Für
 * Swift gibt es auf dieser Maschine keinen Compiler, und die Runen-Dateien
 * des Web lädt der Läufer nicht. Festgeschrieben sind die Vereinbarungen, an
 * denen der Weg hängt: Die 1:1-Anrufe bleiben unberührt, der Kanal weicht,
 * der Wächter sieht den eigenen Anruf nicht als Telefonat.
 */
const lies = (pfad: string) => readFileSync(new URL(`../src/${pfad}`, import.meta.url), 'utf8');
const huelle = (pfad: string) =>
  readFileSync(new URL(`../../mobile/ios/App/App/${pfad}`, import.meta.url), 'utf8');
const SYSTEMANRUF_DATEIEN = ['SpracheSystemanruf.swift', 'SpracheSystemanrufSession.swift'];

/** Der Code ohne Kommentare und Zeichenketten — für die Klammerzählung. */
function code(text: string): string {
  let aus = '';
  for (let i = 0; i < text.length; ) {
    if (text.startsWith('//', i)) {
      const ende = text.indexOf('\n', i);
      i = ende < 0 ? text.length : ende;
    } else if (text.startsWith('/*', i)) {
      let tiefe = 1;
      i += 2;
      while (i < text.length && tiefe > 0) {
        if (text.startsWith('/*', i)) {
          tiefe += 1;
          i += 2;
        } else if (text.startsWith('*/', i)) {
          tiefe -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      aus += ' ';
    } else if (text[i] === '"') {
      i += 1;
      while (i < text.length && text[i] !== '"' && text[i] !== '\n') {
        i += text[i] === '\\' ? 2 : 1;
      }
      // Sauber geschlossen: zwei Anführungszeichen. Von Zeilenende oder
      // Dateiende abgeschnitten: eins — die Zählung wird dann ungerade.
      aus += i < text.length && text[i] === '"' ? '""' : '"';
      i += 1;
    } else {
      aus += text[i];
      i += 1;
    }
  }
  return aus;
}

test('beide Dateien sind im Xcode-Projekt eingetragen', () => {
  const projekt = readFileSync(
    new URL('../../mobile/ios/App/App.xcodeproj/project.pbxproj', import.meta.url),
    'utf8'
  );
  for (const datei of SYSTEMANRUF_DATEIEN) {
    // Eintrag in den Quellen des App-Targets …
    assert.match(projekt, new RegExp(`${datei} in Sources \\*/,$`, 'm'));
    // … und die Datei, auf die er zeigt.
    assert.match(projekt, new RegExp(`path = ${datei}; sourceTree = "<group>";`));
  }
});

test('in beiden Dateien schließt jede Klammer', () => {
  for (const datei of SYSTEMANRUF_DATEIEN) {
    const c = code(huelle(datei));
    assert.equal((c.match(/\(/g) ?? []).length, (c.match(/\)/g) ?? []).length, datei);
    assert.equal((c.match(/\[/g) ?? []).length, (c.match(/\]/g) ?? []).length, datei);
    assert.equal((c.match(/\{/g) ?? []).length, (c.match(/\}/g) ?? []).length, datei);
    assert.equal((c.match(/"/g) ?? []).length % 2, 0, `${datei}: Zeichenkette offen`);
  }
});

test('die Klammerzählung der Prüfung findet einen offenen Fehler', () => {
  // Gegenprobe: sonst wiese eine grüne Prüfung nichts nach. Klammern in
  // Zeichenketten und Kommentaren zählen nicht …
  assert.equal(code('let a = "("').includes('('), false);
  assert.equal((code('a( // )(\n').match(/\)/g) ?? []).length, 0);
  assert.equal((code('a( /* } */ {').match(/\}/g) ?? []).length, 0);
  assert.equal((code('f("x") {').match(/\(/g) ?? []).length, 1);
  // … eine abgeschnittene Zeichenkette macht die Zählung ungerade.
  assert.equal((code('f("x').match(/"/g) ?? []).length % 2, 1);
});

test('beide Dateien halten die Größen-Policy (höchstens 350 Zeilen)', () => {
  for (const datei of SYSTEMANRUF_DATEIEN) {
    const zeilen = huelle(datei).trimEnd().split('\n').length;
    assert.ok(zeilen <= 350, `${datei}: ${zeilen} Zeilen`);
  }
});

test('der Schalter ist sein eigenes Kennzeichen, kein Teil des nativen Wegs', () => {
  const typen = lies('lib/platform/iosSpracheTypen.ts');
  assert.match(typen, /export const SPRACHE_SYSTEMANRUF_METHODEN: readonly string\[\] = \['systemanruf'\];/);
  assert.match(typen, /systemanruf\(o: \{ an: boolean \}\): Promise<void>;/);
  // Sonst gälte jeder Bau vor dem Systemanruf als veraltet.
  const nativerWeg = typen.slice(typen.indexOf('export const SPRACHE_METHODEN'));
  assert.ok(!nativerWeg.includes('systemanruf'));
  const weiche = lies('lib/platform/iosSpracheWeiche.ts');
  assert.match(weiche, /export function nativeSystemanrufDa\(\): boolean \{/);
});

test('Web und Hülle sprechen dieselbe Methode', () => {
  const plugin = huelle('SprachePlugin.swift');
  assert.match(plugin, /CAPPluginMethod\(name: "systemanruf", returnType: CAPPluginReturnPromise\)/);
  assert.match(plugin, /@objc func systemanruf\(_ call: CAPPluginCall\)/);
  assert.match(plugin, /wunschSetzen\(call\.getBool\("an"\) \?\? false, grund: "wunsch"\)/);
  const web = lies('lib/platform/iosSystemanruf.ts');
  assert.match(web, /\?\.systemanruf\(\{ an \}\)/);
  assert.match(web, /if \(!nativeSystemanrufDa\(\)\) return;/);
});

test('der Schalter geht über den Setter: beim Umlegen und beim Start', () => {
  const ui = lies('lib/components/settings/IosTonEinstellungen.svelte');
  assert.match(ui, /const systemanrufAnbieten = ios && nativeSystemanrufDa\(\);/);
  assert.match(ui, /\{#if systemanrufAnbieten\}/);
  assert.match(ui, /settings\.setIosSystemanruf\(v\);\s*systemanrufSetzen\(v\);/);
  const layout = lies('routes/app/+layout.svelte');
  assert.match(layout, /systemanrufSetzen\(settings\.audio\.iosSystemanruf\);/);
});

test('die Texte stehen in beiden Sprachen', () => {
  for (const sprache of ['de', 'en']) {
    const meldungen = readFileSync(
      new URL(`../messages/${sprache}.json`, import.meta.url),
      'utf8'
    );
    assert.match(meldungen, /"settings_audio_ios_systemanruf_label": ".+"/);
    assert.match(meldungen, /"settings_audio_ios_systemanruf_hint": ".+"/);
  }
});

test('die neuen Dateien setzen den CallKit-Schalter der 1:1-Anrufe nie', () => {
  // `callkitAktiv` heißt dort „ein 1:1-Anruf läuft"; Lesen dürfen die neuen
  // Dateien ihn, setzen nicht.
  for (const datei of SYSTEMANRUF_DATEIEN) {
    assert.doesNotMatch(huelle(datei), /callkitAktiv\s*=[^=]/, datei);
  }
});

test('der Kanal weicht, bevor ein 1:1-Anruf CallKit bekommt', () => {
  // Eingehend: der einzige Weg zu `reportNewIncomingCall`.
  const push = huelle('AnrufPush.swift');
  const weichen = push.indexOf('SpracheSystemanruf.geteilt.weichen(grund: "melden")');
  const melden = push.indexOf('anbieter.reportNewIncomingCall(');
  assert.ok(weichen > 0, 'weichen fehlt in AnrufPush.swift');
  assert.ok(weichen < melden, 'weichen muss vor dem Melden stehen');
  // Gehend und in der App angenommen: der einzige Weg zum Start eines
  // 1:1-Anrufs.
  const callKit = huelle('AnrufCallKit.swift');
  const beginn = callKit.indexOf('SpracheSystemanruf.geteilt.weichen(grund: "beginnen")');
  const uuid = callKit.lastIndexOf('let uuid = UUID()');
  assert.ok(beginn > 0, 'weichen fehlt in AnrufCallKit.swift');
  assert.ok(beginn < uuid, 'weichen muss vor dem Start des Gesprächs stehen');
});

test('die Delegat-Aktionen verteilen nach UUID', () => {
  const callKit = huelle('AnrufCallKit.swift');
  for (const aufruf of [
    'SpracheSystemanruf.geteilt.startAusgefuehrt(provider, action)',
    'SpracheSystemanruf.geteilt.vomSystemBeendet(action)',
    'SpracheSystemanruf.geteilt.stumm(action)',
    'if SpracheSystemanruf.geteilt.aktiviert() { return }',
    'if SpracheSystemanruf.geteilt.deaktiviert() { return }',
    'SpracheSystemanruf.geteilt.zurueckgesetzt()'
  ]) {
    assert.ok(callKit.includes(aufruf), `fehlt: ${aufruf}`);
  }
});

test('der Beitritt geht über den Vorlauf; das Vorwärmen nur ohne Systemanruf', () => {
  const raum = huelle('SpracheRaum.swift');
  assert.match(raum, /let vorlauf = await SpracheSystemanruf\.geteilt\.beitrittVorlauf\(/);
  assert.match(raum, /"systemanruf": vorlauf\.systemanruf/);
  assert.doesNotMatch(raum, /let vorgewaermt = await carPlayVorwaermen\(\)/);
  const system = huelle('SpracheSystemanruf.swift');
  assert.match(system, /return \(false, await SpracheRaum\.geteilt\.carPlayVorwaermen\(\)\)/);
  assert.match(system, /return \(true, false\)/);
});

test('der Kanal tritt zurück, und ein Beitritt beendet erst den vorigen Anruf', () => {
  const system = huelle('SpracheSystemanruf.swift');
  // Kein Systemanruf neben einem 1:1-Anruf — auch keinem klingelnden.
  assert.match(system, /return !v\.callkitAktiv && !v\.ohneCallKit && v\.kennungen\.isEmpty/);
  assert.match(system, /if fuehrt \{ await MainActor\.run \{ self\.weichen\(grund: "beitritt"\) \} \}/);
  const sitzung = huelle('SpracheSystemanrufSession.swift');
  assert.match(sitzung, /func weichen\(grund: String\) \{ beenden\(grund: "weichen_" \+ grund\) \}/);
});

test('scheitert der Start, läuft der Kanal ohne Systemanruf weiter', () => {
  const system = huelle('SpracheSystemanruf.swift');
  assert.match(system, /static let aktivierungsFrist: TimeInterval = 3/);
  const fehlgeschlagen = system.slice(
    system.indexOf('private func fehlgeschlagen('),
    system.indexOf('// MARK: - Was das System meldet')
  );
  assert.match(fehlgeschlagen, /Self\.zurueckgeben\(\)/);
  assert.match(fehlgeschlagen, /fort\.resume\(returning: false\)/);
});

test('der Wächter hält den eigenen Anruf nicht für ein Telefonat', () => {
  const wache = huelle('SpracheMikroWache.swift');
  assert.match(wache, /anrufe\.calls\.contains \{ !\$0\.hasEnded && \$0\.uuid != eigen \}/);
  assert.match(wache, /guard !v\.callkitAktiv, !v\.ohneCallKit, !SpracheSystemanruf\.geteilt\.fuehrt,/);
});

test('die Heilwege fassen die Session nicht an, solange der Systemanruf führt', () => {
  const neustart = huelle('SpracheRaumNeustart.swift');
  const wache = /guard !v\.callkitAktiv, !v\.ohneCallKit, !SpracheSystemanruf\.geteilt\.fuehrt else \{ return nil \}/g;
  assert.equal([...neustart.matchAll(wache)].length, 2, 'maschineNeu und maschineFreigeben');
  // Die Wartezeit auf die Rückgabe steht einmal, beim Systemanruf.
  assert.match(neustart, /await SpracheSystemanruf\.geteilt\.rueckgabeAbwarten\(\)/);
});

test('Kategorie und Maschine stellt die Anruf-Verwaltung, für beide Wege', () => {
  // Keine zweite Abschrift: `private` gilt in Swift je Datei, deshalb sind
  // die zwei Helfer dort intern statt privat.
  const anruf = huelle('AnrufSitzung.swift');
  assert.match(anruf, /\n {4}func kategorieSetzen\(\) \{/);
  assert.match(anruf, /\n {4}func maschineStellen\(_ stand: AudioEngineAvailability, _ was: String\) \{/);
  const sitzung = huelle('SpracheSystemanrufSession.swift');
  assert.match(sitzung, /Anrufverwaltung\.geteilt\.maschineStellen\(ziel, "freigeben"\)/);
  assert.match(sitzung, /Anrufverwaltung\.geteilt\.maschineStellen\(\.none, "anhalten"\)/);
  for (const datei of SYSTEMANRUF_DATEIEN) {
    assert.doesNotMatch(huelle(datei), /func kategorieSetzen\(\)|func maschineStellen\(/, datei);
  }
});

test('nach der Rückgabe an das SDK gleicht der Bluetooth-Weg neu ab', () => {
  // Die Übernahme hatte ihn losgelassen; ohne den Anstoß bliebe er weg, wenn
  // der Systemanruf endet und der Kanal weiterläuft.
  const sitzung = huelle('SpracheSystemanrufSession.swift');
  const zurueck = sitzung.slice(sitzung.indexOf('static func zurueckgeben() {'));
  assert.match(zurueck, /SpracheRaum\.geteilt\.funkHqAnstossen\("systemanruf"\)/);
});

test('„Beenden" im System-Bildschirm nimmt den Weg des Live-Activity-Knopfes', () => {
  // Die Reihenfolge der Meldungen ist tragend (dort begründet) — eine Fassung.
  assert.match(
    huelle('SpracheSystemanruf.swift'),
    /Task \{ await SpracheRaum\.geteilt\.auflegenVonAussen\(\) \}/
  );
  const knoepfe = huelle('SpracheLiveAktivitaetKnoepfe.swift');
  assert.match(knoepfe, /\n {4}func auflegenVonAussen\(\) async \{/);
  assert.ok(!knoepfe.includes('private func verlassenAusAktivitaet'));
});

test('das Aufräumen darf die Raum-Felder setzen, obwohl es in eigener Datei steht', () => {
  // `private(set)` gilt in Swift je Datei — mit ihm wäre der Bau rot.
  const raum = huelle('SpracheRaum.swift');
  assert.match(raum, /\n {4}var raum: Room\?/);
  assert.match(raum, /\n {4}var kanalId: String\?/);
  assert.match(raum, /\n {4}var kanalName: String = ""/);
  assert.doesNotMatch(raum, /private\(set\) var (raum|kanalId|kanalName)\b/);
});

test('das Aufräumen des Raums beendet den Systemanruf', () => {
  const sitzung = huelle('SpracheRaumSession.swift');
  const loesen = sitzung.slice(sitzung.indexOf('func raumLoesen(_ r: Room) {'));
  assert.match(loesen, /SpracheSystemanruf\.geteilt\.beenden\(grund: "raum_weg"\)/);
  // Die Funktion steht nur noch einmal — wo sie hingezogen ist.
  assert.ok(!huelle('SpracheRaum.swift').includes('func raumLoesen('));
});

test('der Lautsprecher-Zwang des Systemanrufs geht nur durch die Regel', () => {
  // Befund 03.12.2026, am Gerät: Mit AirPods kam der Kanal über den
  // Lautsprecher; „Hörmuschel" wählen ließ den Ton in die AirPods springen.
  // Die Übernahme setzte `isSpeakerOutputPreferred` (Vorgabe des SDK: true)
  // als Zwang — aus „Lautsprecher statt Hörmuschel" wurde „Lautsprecher,
  // egal was", und das schlägt jeden Kopfhörer.
  const sitzung = huelle('SpracheSystemanrufSession.swift');
  // Die Regel steht einmal, ohne Seiteneffekt …
  assert.match(
    sitzung,
    /static func sollZwingen\(\s*lautsprecher: Bool, ausgaenge: \[AVAudioSession\.Port\],\s*eingaenge: \[AVAudioSession\.Port\]\) -> Bool \{/
  );
  // … zwingt nie bei „Hörmuschel" oder ohne bekannten Ausgang …
  assert.match(sitzung, /guard lautsprecher, !ausgaenge\.isEmpty else \{ return false \}/);
  // … und nicht neben einem externen Ausgang oder einem verbundenen Headset.
  assert.match(
    sitzung,
    /return !ausgaenge\.contains \{ auswaerts\(\$0\) \} && !eingaenge\.contains \{ headset\(\$0\) \}/
  );
  assert.match(sitzung, /port != \.builtInSpeaker && port != \.builtInReceiver/);
  assert.match(sitzung, /port\.rawValue\.hasPrefix\("Bluetooth"\)/);
  // Die Übersteuerung kommt nur noch aus der Regel — und nur, wenn sie die
  // Route wirklich ändert (`uebersteuerung`: sonst stießen Stellen und
  // Routenwechsel einander an) …
  const anwenden = sitzung.slice(
    sitzung.indexOf('static func ausgabeAnwenden('),
    sitzung.indexOf('static func sollZwingen(')
  );
  assert.match(anwenden, /guard let wert = uebersteuerung\(/);
  assert.match(anwenden, /else \{ return \}/);
  assert.match(anwenden, /try s\.overrideOutputAudioPort\(wert\)/);
  assert.match(
    sitzung,
    /static func uebersteuerung\(lautsprecher: Bool, ausgaenge: \[AVAudioSession\.Port\],\s*eingaenge: \[AVAudioSession\.Port\]\) -> AVAudioSession\.PortOverride\? \{/
  );
  assert.match(sitzung, /return aufLautsprecher \? nil : \.speaker/);
  // Das Aufheben AUSGESCHRIEBEN: Ein nacktes `.none` las der Compiler als
  // `Optional.none` („nichts tun"), und der Zwang blieb stehen — so war es in
  // Bau 36.1 (03.12.2026).
  assert.match(sitzung, /return aufLautsprecher \? AVAudioSession\.PortOverride\.none : nil/);
  assert.doesNotMatch(sitzung, /\? \.none : nil/);
  // … nie mehr direkt aus dem Wunsch, in keiner der beiden Dateien.
  assert.doesNotMatch(sitzung, /overrideOutputAudioPort\(\s*lautsprecher \? \.speaker/);
  assert.doesNotMatch(huelle('SpracheSystemanruf.swift'), /overrideOutputAudioPort\(/);
});

test('die Regel des Systemanrufs: die Tabelle, der sie folgen muss', () => {
  // Zwilling der Swift-Regel `sollZwingen`, als Tabelle gelesen. Er ist nicht
  // der Beweis — auf dieser Maschine gibt es keinen Swift-Übersetzer —, er
  // hält fest, was die Regel am Gerät zu tun hat. Die Zeilen oben binden die
  // Fassung im Quelltext.
  const sollZwingen = (lautsprecher: boolean, ausgaenge: string[], eingaenge: string[]): boolean => {
    if (!lautsprecher || ausgaenge.length === 0) return false;
    const extern = (p: string) => p !== 'Speaker' && p !== 'Receiver';
    const headset = (p: string) =>
      p.startsWith('Bluetooth') || ['HeadsetMic', 'USBAudio', 'CarAudio'].includes(p);
    return !ausgaenge.some(extern) && !eingaenge.some(headset);
  };
  const tabelle: [string, boolean, string[], string[], boolean][] = [
    // Ohne Kopfhörer: Lautsprecher, wie im Kanal ohne Systemanruf — und zurück
    // darauf, wenn die AirPods wieder weg sind.
    ['Lautsprecher allein', true, ['Speaker'], ['BuiltInMic'], true],
    ['Hörmuschel allein (AirPods gerade raus)', true, ['Receiver'], ['BuiltInMic'], true],
    // AirPods beim Beitritt — der Befund vom 03.12.2026.
    ['AirPods in der Route', true, ['BluetoothHFP'], ['BuiltInMic', 'BluetoothHFP'], false],
    // AirPods kommen mitten im Kanal: Der Zwang steht noch, die Route zeigt
    // den Lautsprecher — das Headset ist nur an den Eingängen zu sehen.
    ['AirPods nur an den Eingängen', true, ['Speaker'], ['BuiltInMic', 'BluetoothHFP'], false],
    ['Kabel', true, ['Headphones'], ['HeadsetMic'], false],
    ['Auto', true, ['CarAudio'], ['CarAudio'], false],
    // Ein Typ, den es heute nicht gibt — Bluetooth am Namen.
    ['unbekannter Bluetooth-Typ', true, ['BluetoothIrgendwas'], ['BuiltInMic'], false],
    // Mitten in einem Wechsel ist kein Ausgang bekannt: nicht eingreifen.
    ['kein Ausgang bekannt', true, [], ['BuiltInMic'], false],
    // „Hörmuschel" zwingt nie.
    ['Wunsch Hörmuschel', false, ['Speaker'], ['BuiltInMic'], false]
  ];
  for (const [fall, lautsprecher, ausgaenge, eingaenge, erwartet] of tabelle) {
    assert.equal(sollZwingen(lautsprecher, ausgaenge, eingaenge), erwartet, fall);
  }
});

test('die Regel des Systemanrufs stellt nur, was die Route wirklich ändert', () => {
  // Zwilling von `uebersteuerung`. Das Stellen löst einen Routenwechsel aus,
  // und der wertet neu: Was schon stimmt, muss in Ruhe bleiben, sonst treiben
  // sich beide gegenseitig an.
  const sollZwingen = (lautsprecher: boolean, ausgaenge: string[], eingaenge: string[]): boolean => {
    if (!lautsprecher || ausgaenge.length === 0) return false;
    const extern = (p: string) => p !== 'Speaker' && p !== 'Receiver';
    const headset = (p: string) =>
      p.startsWith('Bluetooth') || ['HeadsetMic', 'USBAudio', 'CarAudio'].includes(p);
    return !ausgaenge.some(extern) && !eingaenge.some(headset);
  };
  const uebersteuerung = (
    lautsprecher: boolean,
    ausgaenge: string[],
    eingaenge: string[]
  ): 'speaker' | 'none' | null => {
    const aufLautsprecher = ausgaenge.includes('Speaker');
    if (sollZwingen(lautsprecher, ausgaenge, eingaenge)) return aufLautsprecher ? null : 'speaker';
    return aufLautsprecher ? 'none' : null;
  };
  const tabelle: [string, boolean, string[], string[], 'speaker' | 'none' | null][] = [
    // Der Befund: AirPods verbunden, der Zwang steht noch.
    ['AirPods beim Beitritt, Zwang steht', true, ['Speaker'], ['BuiltInMic', 'BluetoothHFP'], 'none'],
    ['AirPods in der Route: in Ruhe', true, ['BluetoothHFP'], ['BuiltInMic', 'BluetoothHFP'], null],
    // Ohne Kopfhörer: Zwang, sobald die Route die Hörmuschel zeigt — beim
    // Beitritt und wieder, wenn die AirPods raus sind.
    ['Hörmuschel, Wunsch Lautsprecher', true, ['Receiver'], ['BuiltInMic'], 'speaker'],
    ['Lautsprecher, in Ruhe', true, ['Speaker'], ['BuiltInMic'], null],
    // „Hörmuschel" hebt einen stehenden Zwang auf.
    ['Wunsch Hörmuschel, Zwang steht', false, ['Speaker'], ['BuiltInMic'], 'none'],
    ['Wunsch Hörmuschel, in Ruhe', false, ['Receiver'], ['BuiltInMic'], null],
    // Mitten in einem Wechsel ist kein Ausgang bekannt: nicht eingreifen.
    ['kein Ausgang bekannt', true, [], ['BuiltInMic'], null]
  ];
  for (const [fall, lautsprecher, ausgaenge, eingaenge, erwartet] of tabelle) {
    assert.equal(uebersteuerung(lautsprecher, ausgaenge, eingaenge), erwartet, fall);
  }
});

test('der Routen-Beobachter des Kanals lässt den Zwang folgen', () => {
  // Kopfhörer kommen oder gehen, während der Systemanruf führt: ohne den
  // Anstoß bliebe es beim Stand der Aktivierung.
  const sitzung = huelle('SpracheSystemanrufSession.swift');
  assert.match(
    sitzung,
    /func routeGewechselt\(\) \{\s*ausgabe\(lautsprecher: AudioManager\.shared\.isSpeakerOutputPreferred\)\s*\}/
  );
  const raum = huelle('SpracheRaumSession.swift');
  const beobachter = raum.slice(
    raum.indexOf('forName: AVAudioSession.routeChangeNotification'),
    raum.indexOf('if raum != nil {')
  );
  assert.match(beobachter, /SpracheSystemanruf\.geteilt\.routeGewechselt\(\)/);
});
