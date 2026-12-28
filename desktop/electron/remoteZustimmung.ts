/**
 * Fernsteuerung — WEM der Hauptprozess Maus und Tastatur dieses Rechners
 * überlässt, entscheidet der Hauptprozess (Sicherheits-Scan 2026-12-28).
 *
 * Bis dahin war die Zustimmung reine Renderer-Sache: der Dialog (Person) und
 * der Schalter „Steuern erlauben“ (Standplatz-Gerät) lebten im Renderer bzw.
 * in einem Speicher, den der Renderer selbst beschreibt (`remote.standplatz`
 * steht in der `store:set`-Allowlist). Der Hauptprozess spielte jede Sitzung
 * ein, die der Renderer ihm nannte — ein kompromittierter Renderer (XSS in der
 * geladenen Web-App, manipulierter Server) hätte damit Tastatur und Maus des
 * Rechners übernommen, ohne dass jemand zustimmte.
 *
 * Seitdem gibt es zwei Wege zur Zustimmung, und beide führt der HAUPTPROZESS:
 *
 *  - **Person:** die native Systemabfrage (`dialog.showMessageBox` in
 *    `remoteZustimmungVerdrahtung.ts`). Der Renderer reicht nur den bereinigten
 *    Namen der Gegenstelle durch; Text und Knöpfe stehen hier, im nicht
 *    manipulierbaren Prozess.
 *  - **Standplatz-Gerät** (unbeaufsichtigt, kein Dialog): der Dauerschalter
 *    „Steuern erlauben“, einmal bestätigt durch die native Frage, unter
 *    `pulse.remote.steuerErlaubt` — ein Schlüssel, den der Renderer weder
 *    lesen noch schreiben kann (`storeSchluessel.ts`).
 *
 * `RemoteEingabe` (`remoteInputHost.ts`) spielt nur noch Frames einer Sitzung
 * ein, der auf einem der beiden Wege zugestimmt wurde.
 *
 * Hier steht nur die Regel, ohne Electron; die native Abfrage, der Speicher und
 * die IPC-Kanäle sind in `remoteZustimmungVerdrahtung.ts` verdrahtet.
 *
 * Ohne Electron-Abhängigkeit, damit es ohne laufende App prüfbar ist
 * (`desktop/test/remoteZustimmung.test.ts`).
 */

// Mit `.ts`-Endung wie in `localBackend/`: die Node-Unit-Tests laufen ohne
// Bundler direkt auf den Quellen und brauchen den vollen Dateinamen.

/** Schlüssel des Dauerschalters im Geräte-Speicher. Das Präfix
 *  `pulse.remote.` gehört dem Hauptprozess (`istRendererGesperrt`). */
export const STEUER_ERLAUBT_SCHLUESSEL = 'pulse.remote.steuerErlaubt';

export interface SteuerErlaubtStand {
  aktiv: boolean;
  /** Ende einer befristeten Freigabe (ms seit Epoche), `null` = ohne Ablauf. */
  gueltigBis: number | null;
}

/** Den gespeicherten Stand lesen — fail-closed bei jeder falschen Form, und
 *  eine abgelaufene Freigabe wird AUS gemeldet, nicht nur so behandelt
 *  (derselbe Maßstab wie `notausRegel.ts` im Renderer). Ein Ende, das nicht
 *  lesbar ist, macht die Freigabe aus: ob es überschritten wäre, weiß dann
 *  niemand — „unbefristet“ wäre die Richtung, die den Rechner öffnet. */
export function steuerErlaubtStand(wert: unknown, jetzt: number): SteuerErlaubtStand {
  const o = wert && typeof wert === 'object' ? (wert as Record<string, unknown>) : {};
  const bis = o.gueltigBis;
  const gueltigBis = typeof bis === 'number' && Number.isFinite(bis) ? bis : null;
  const unlesbar = bis !== undefined && bis !== null && gueltigBis === null;
  if (o.aktiv !== true || unlesbar || (gueltigBis !== null && gueltigBis <= jetzt)) {
    return { aktiv: false, gueltigBis: null };
  }
  return { aktiv: true, gueltigBis };
}

export type ZustimmungsWeg = 'schalter' | 'dialog' | 'ablehnen';

/** Ein IPC-Ereignis, soweit die Fernsteuer-Kanäle davon brauchen. */
export interface IpcAufrufer {
  sender?: unknown;
  senderFrame?: { parent?: unknown } | null;
}

/** Ein Fenster, soweit die Prüfung seines Aufrufers braucht (`BrowserWindow`
 *  passt strukturell hinein). */
export interface Fenster {
  webContents: { isDestroyed(): boolean };
}

/**
 * Ruft der HAUPTRAHMEN DES HAUPTFENSTERS? Das ist das einzige Fenster, das die
 * Brücke trägt — Popups kommen ohne Preload heraus (`main.ts::createWindow`) —,
 * und an den Kanälen, an denen Maus und Tastatur hängen, hört niemand sonst.
 *
 * Über `parent` statt über Identität mit `webContents.mainFrame`: der
 * Hauptrahmen ist der ohne Eltern, egal welches Objekt ihn gerade vertritt.
 */
export function istHauptfenster(fenster: Fenster | null, e: IpcAufrufer): boolean {
  const wc = fenster?.webContents;
  if (!wc || wc.isDestroyed() || e.sender !== wc) return false;
  return e.senderFrame != null && e.senderFrame.parent === null;
}

/** Auf welchem Weg der Hauptprozess zur Zustimmung kommt. Eine Person wird
 *  immer gefragt — der Dauerschalter gilt nur Geräten, an denen niemand
 *  sitzt; und ein Gerät ohne Schalter ist abgelehnt, denn eine Frage
 *  beantwortet dort niemand. */
export function zustimmungsWeg(automatisch: boolean, schalter: SteuerErlaubtStand): ZustimmungsWeg {
  if (!automatisch) return 'dialog';
  return schalter.aktiv ? 'schalter' : 'ablehnen';
}

/** Längster Name in der Frage; darüber ist kein Anzeigename mehr. */
const NAME_GRENZE = 64;

/** Den Namen der Gegenstelle für die native Frage herrichten. Die Frage ist
 *  ein vertrauenswürdiger Text, der Name ist es nicht: Steuerzeichen,
 *  Zeilenumbrüche und Unsichtbares (bidi-Override, Zero-Width) raus,
 *  Leerraum zusammengefasst, begrenzt. Auch Anführungszeichen: der Name
 *  steht selbst in welchen, und wer sie selbst mitbringt, könnte den Rand
 *  seiner Nennung verschieben („Anna“ hat nichts gesagt“ möchte …).
 *  `''` = nichts Brauchbares, und die Frage sagt dann „jemand“. */
export function nameFuerFrage(wert: unknown): string {
  if (typeof wert !== 'string') return '';
  return (
    wert
      // Unsichtbares fällt ganz weg, ohne Leerraum: „A\u200Bb“ ist „Ab“.
      .replace(/\p{Cf}+/gu, '')
      .replace(/["'`„“”‚‘’«»‹›]+/g, '')
      .replace(/[\p{C}\p{Z}]+/gu, ' ')
      .trim()
      .slice(0, NAME_GRENZE)
      .trim()
  );
}

export interface FrageTexte {
  message: string;
  detail: string;
  ablehnen: string;
  erlauben: string;
}

/** Die Frage an die Person am Rechner, in der Systemsprache. `name` leer
 *  heißt: die Nutzerdaten waren nicht da, ehe die Frage aufging. */
export function fernsteuerFrage(name: string, deutsch: boolean): FrageTexte {
  if (deutsch) {
    const wer = name ? `„${name}“` : 'Jemand';
    return {
      message: 'Fernsteuerung erlauben?',
      detail: `${wer} möchte Maus und Tastatur auf diesem Rechner übernehmen. Die Zwischenablage wird geteilt. Nur erlauben, wenn du diese Anfrage erwartest. Diese Frage stellt Pulse nur für die Fernsteuerung.`,
      ablehnen: 'Ablehnen',
      erlauben: 'Erlauben',
    };
  }
  const wer = name ? `“${name}”` : 'Someone';
  return {
    message: 'Allow remote control?',
    detail: `${wer} wants to take over mouse and keyboard on this computer. The clipboard will be shared. Only allow this if you are expecting the request. Pulse asks this question only for remote control.`,
    ablehnen: 'Deny',
    erlauben: 'Allow',
  };
}

/** Höchstens so viele native Abfragen je Minute, und nie zwei dichter beieinander. */
export const FRAGEN_PRO_MINUTE = 5;
export const FRAGEN_ABSTAND_MS = 1_000;

/**
 * Darf jetzt wieder eine native Abfrage aufgehen? `zeiten` sind die
 * Zeitpunkte der bisherigen (wird hier auf die letzte Minute aufgeräumt).
 *
 * Der Renderer darf eine Abfrage ANSTOSSEN — der Anlass und der Name kommen
 * von ihm —, nicht aber einen Dialog-Regen: die Abfrage ist modal, und in
 * Schleife gestellt sperrte sie die Person vom eigenen Rechner aus. Eine
 * echte Anfrage kommt vom Gateway, einzeln und nach 30 s Frist; fünf je
 * Minute verliert niemand.
 */
export function frageErlaubt(zeiten: number[], jetzt: number): boolean {
  while (zeiten.length > 0 && zeiten[0] <= jetzt - 60_000) zeiten.shift();
  const letzte = zeiten[zeiten.length - 1];
  if (letzte !== undefined && jetzt - letzte < FRAGEN_ABSTAND_MS) return false;
  return zeiten.length < FRAGEN_PRO_MINUTE;
}

/** Die Frage beim Einschalten des Dauerschalters am Standplatz-Gerät. */
export function dauerFreigabeFrage(deutsch: boolean): FrageTexte {
  return deutsch
    ? {
        message: 'Fernsteuerung ohne Rückfrage erlauben?',
        detail:
          'Wer in der Freigabeliste dieses Rechners steht, kann ihn dann wecken und steuern, ohne dass jemand hier zustimmt. Nur einschalten, wenn das gewollt ist. Ausschalten geht jederzeit in den Einstellungen.',
        ablehnen: 'Abbrechen',
        erlauben: 'Erlauben',
      }
    : {
        message: 'Allow remote control without asking?',
        detail:
          'Anyone on this computer’s allow list can then wake and control it without anyone confirming here. Only turn this on if that is what you want. It can be turned off again in the settings at any time.',
        ablehnen: 'Cancel',
        erlauben: 'Allow',
      };
}
