/**
 * Fernsteuerung, HOST-Seite — Renderer zum Sidecar.
 *
 * Der Host empfaengt `remote_input` auf der App-WebSocket, und die lebt hier im
 * Renderer. Der Injektor sitzt im Sidecar, und der haengt am
 * Electron-Hauptprozess. Diese Datei ist die Renderer-Haelfte der Bruecke
 * dazwischen; die andere Haelfte ist `desktop/electron/remoteInputHost.ts`.
 *
 * Wie `$lib/player/client.ts` gebaut: im Browser und in aelteren Shells liefert
 * jede Funktion still ein Ergebnis statt zu werfen. Der Unterschied ist die
 * BEDEUTUNG dieses Ergebnisses — `false` heisst hier „diese Eingabe kam nicht
 * an", und der Aufrufer laesst die Sitzung daraufhin fallen. Eine
 * Fernsteuerung, die nur die Haelfte der Tastendruecke zustellt, ist
 * gefaehrlicher als gar keine.
 */

import type { OriginalStand } from './zustimmungRegel';

/** Die Bruecke, oder `undefined` im Browser / in einer Shell ohne sie. */
function sidecar() {
  return typeof window !== 'undefined' ? window.pulse?.sidecar : undefined;
}

/**
 * Ereignisse des Sidecars abonnieren (`remote_state`, `remote_pointer` …).
 * Liefert den Abmelder, oder `null`, wenn es die Bruecke nicht gibt — im
 * Browser und in einer aelteren Shell bleibt es dann still, wie ueberall in
 * dieser Datei.
 *
 * Zwei Module hoeren mit, beide nur in der Host-Rolle: `vorrang.ts` und
 * `zeigerform.ts`. Die Weiche nach Rolle steht dort, die Bruecken-Pruefung
 * hier — sie ist an beiden Stellen dieselbe.
 */
export function aufSidecarEreignisse(cb: (ev: unknown) => void): (() => void) | null {
  const bruecke = sidecar();
  if (typeof bruecke?.onEvent !== 'function') return null;
  return bruecke.onEvent(cb);
}

/** Kann dieser Rechner ueberhaupt ferngesteuert werden? Nur eine Pruefung der
 *  Bruecke — ob ein Stream laeuft und der Sidecar den Platz kennt, entscheidet
 *  der Sidecar zur Injektionszeit. */
export function eingabeMoeglich(): boolean {
  return typeof sidecar()?.remoteInput === 'function';
}

/** Antwort des Hauptprozesses auf die Zustimmungs-Kanaele: `{ok:true}` oder
 *  `{ok:false, error}`; das Setzen des Schalters traegt zusaetzlich
 *  `aktiv`/`gueltigBis` (`desktop/electron/remoteZustimmung.ts`). Das Lesen
 *  antwortet ohne Umschlag, nur mit dem Stand
 *  (`steuerErlaubnisVomHauptprozess`). */
export interface HauptprozessAntwort {
  ok: boolean;
  error?: string;
  aktiv?: boolean;
  gueltigBis?: number | null;
}

/** Kann der Hauptprozess selbst zustimmen — native Abfrage an die Person,
 *  Dauerschalter am Geraet (seit 2026-12-28)? Fehlt in aelteren Shells: dann
 *  bleibt es beim Renderer-Dialog, und jene Shell spielt Frames ohne diese
 *  Zustimmung ein. */
export function nativeZustimmungVerfuegbar(): boolean {
  return typeof sidecar()?.remoteConsent === 'function';
}

/** Die Zustimmung des Hauptprozesses zu EINER Sitzung holen. `ok:false` immer
 *  mit Grund: `'notaus'` (Geraet ohne Dauerschalter) oder `'abgelehnt'`. Wirft
 *  nie — auch ein Bruch der Bruecke ist keine Zustimmung. */
export async function zustimmungHolen(
  sessionId: string,
  name: string,
  automatisch: boolean,
): Promise<HauptprozessAntwort> {
  const bruecke = sidecar();
  if (typeof bruecke?.remoteConsent !== 'function') return { ok: false, error: 'keine bruecke' };
  try {
    const res = (await bruecke.remoteConsent(sessionId, name, automatisch)) as
      | HauptprozessAntwort
      | undefined;
    if (res?.ok === true) return { ok: true };
    return { ok: false, error: typeof res?.error === 'string' ? res.error : 'abgelehnt' };
  } catch (e) {
    console.warn('[remote] Zustimmung warf:', e);
    return { ok: false, error: 'bruch' };
  }
}

/** Den Dauerschalter „Steuern erlauben" im HAUPTPROZESS setzen — das Original;
 *  was der Renderer speichert, ist nur der Spiegel (`standplatz.svelte.ts`).
 *  `null` ohne Bruecke: dann gilt der Spiegel allein (aeltere Shell). */
export async function steuerErlaubnisSetzen(
  aktiv: boolean,
  gueltigBis: number | null,
): Promise<HauptprozessAntwort | null> {
  const bruecke = sidecar();
  if (typeof bruecke?.remoteSteuerErlaubnis !== 'function') return null;
  try {
    const res = (await bruecke.remoteSteuerErlaubnis(aktiv, gueltigBis)) as
      | HauptprozessAntwort
      | undefined;
    return res ?? { ok: false, error: 'keine antwort' };
  } catch (e) {
    console.warn('[remote] Schalter warf:', e);
    return { ok: false, error: 'bruch' };
  }
}

/** Den Dauerschalter lesen, wie der Hauptprozess ihn sieht (abgelaufen heisst
 *  aus). `null` ohne Bruecke. Eine unverstaendliche Antwort ist AUS — der
 *  Spiegel darf nie grosser sein als das Original. */
export async function steuerErlaubnisVomHauptprozess(): Promise<OriginalStand | null> {
  const bruecke = sidecar();
  if (typeof bruecke?.remoteSteuerStatus !== 'function') return null;
  try {
    // Der Lese-Kanal antwortet ohne `ok`-Umschlag, nur mit dem Stand.
    const o = (await bruecke.remoteSteuerStatus()) as
      | { aktiv?: unknown; gueltigBis?: unknown }
      | undefined;
    if (o?.aktiv !== true) return { aktiv: false, gueltigBis: null };
    return {
      aktiv: true,
      gueltigBis: typeof o.gueltigBis === 'number' && Number.isFinite(o.gueltigBis) ? o.gueltigBis : null,
    };
  } catch (e) {
    console.warn('[remote] Schalter-Stand warf:', e);
    return { aktiv: false, gueltigBis: null };
  }
}

/**
 * Frames einspielen. `true` = angekommen, `false` = **fail-closed**: der
 * Sidecar hat die Eingabe-Sitzung stillgelegt (Protokollfehler), oder es gibt
 * gar keine Bruecke. Der Aufrufer beendet die Fernsteuerungs-Sitzung.
 *
 * `hostAktiv` sagt, dass ein ANDERER Stream-Platz gerade Vorrang des Hosts
 * meldet — die Wache sitzt je Sidecar-Prozess, und nur der Renderer kennt alle
 * Plaetze (Begruendung in `vorrang.ts`). Die Frames werden dann auch auf dem
 * angesprochenen Platz verworfen, aber ueber den regulaeren Verwerf-Pfad: der
 * Handschlag ueberlebt, alles Gedrueckte geht hoch.
 *
 * Ein unbekannter Platz oder ein aktiver Sichtschutz sind ausdruecklich KEIN
 * Fehlschlag: die Frames werden dann still verworfen und die Sitzung bleibt
 * stehen (Spezifikation, „Unbekannter Slot"). „Unbekannt" schliesst einen Platz
 * ausserhalb der Schranke ein — den beantwortet schon die Bruecke so
 * (`remoteInputHost.ts`), ohne dafuer einen Sidecar zu starten.
 */
export async function eingabeEinspielen(
  slot: number,
  sessionId: string,
  frames: string[],
  hostAktiv = false,
  t?: number,
): Promise<boolean> {
  const bruecke = sidecar();
  if (typeof bruecke?.remoteInput !== 'function') return false;
  try {
    const res = (await bruecke.remoteInput(slot, sessionId, frames, hostAktiv, t)) as
      | { ok?: unknown; error?: unknown }
      | undefined;
    if (res?.ok === false) {
      console.warn('[remote] Eingabe abgewiesen:', res.error);
      return false;
    }
    return true;
  } catch (e) {
    console.warn('[remote] Eingabe warf:', e);
    return false;
  }
}

/**
 * Sitzungsende — der Sidecar gibt alles Gedrueckte frei.
 *
 * **Der wichtigste Ruf dieser Datei.** Ohne ihn laeuft nach einem Abbruch die
 * W-Taste im Spiel weiter. Er gehoert deshalb an JEDES Ende: regulaeres
 * Beenden, Ablehnung, Gegenueber weg, Verbindungsverlust. Idempotent und ohne
 * vorherige Frames folgenlos — man darf ihn lieber einmal zu oft rufen.
 */
export async function eingabeFreigeben(): Promise<void> {
  const bruecke = sidecar();
  if (typeof bruecke?.remoteInputEnd !== 'function') return;
  try {
    await bruecke.remoteInputEnd();
  } catch (e) {
    console.warn('[remote] Freigabe warf:', e);
  }
}
