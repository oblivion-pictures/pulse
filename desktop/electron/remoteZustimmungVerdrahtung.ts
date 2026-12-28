/**
 * Fernsteuerung — die IPC-Kanäle der Zustimmung (Sicherheits-Scan 2026-12-28).
 *
 * Die Regel und die Texte stehen ohne Electron in `remoteZustimmung.ts`; hier
 * wird sie nur an Electron verdrahtet — die native Abfrage, der Speicher und
 * die drei Kanäle. Aus `main.ts` herausgelöst, weil die nicht weiter wachsen
 * soll (Code-Größen-Policy); das Muster ist `wireNotify`/`wireGlobalShortcuts`.
 *
 * Angerufen aus `wireSidecar()` in `main.ts`, zusammen mit den beiden
 * Eingabe-Kanälen, die seither ebenfalls nur den Hauptrahmen hören.
 */

import { app, dialog, ipcMain } from 'electron';
import type { BrowserWindow } from 'electron';
import {
  STEUER_ERLAUBT_SCHLUESSEL,
  dauerFreigabeFrage,
  fernsteuerFrage,
  frageErlaubt,
  istHauptfenster,
  nameFuerFrage,
  steuerErlaubtStand,
  zustimmungsWeg,
  type FrageTexte,
  type IpcAufrufer,
} from './remoteZustimmung';
import { storeGet, storeSet } from './store';
import type { RemoteEingabe } from './remoteInputHost';

/** Läuft gerade eine native Abfrage? Zwei zugleich ergäben zwei modale
 *  Dialoge übereinander; die zweite gilt dann als abgelehnt. */
let frageLaufend = false;

/** Zeitpunkte der letzten Abfragen — die Bremse gegen den Dialog-Regen
 *  (`frageErlaubt`, Begründung dort). */
const frageZeiten: number[] = [];

/**
 * Die native Abfrage an die Person am Rechner. `'erlauben'` nur bei Klick auf
 * „Erlauben“ — ohne Fenster, bei einem Fehler, bei einer schon laufenden Frage,
 *  über der Bremse und bei „Ablehnen“ ist die Antwort `'ablehnen'`: keine
 *  Zustimmung.
 */
export async function nativeFrage(
  fenster: BrowserWindow | null,
  texte: FrageTexte,
): Promise<'erlauben' | 'ablehnen'> {
  if (!fenster || fenster.isDestroyed() || fenster.webContents.isDestroyed()) return 'ablehnen';
  if (frageLaufend || !frageErlaubt(frageZeiten, Date.now())) return 'ablehnen';
  frageLaufend = true;
  try {
    // Im Tray verborgen zeigt Windows die Frage nicht an — sie käme nie beim
    // Menschen an, und die Anfrage liefe ins Leere. Also das Fenster zeigen,
    // wie beim Chat-Knopf im Player (`wirePlayer` in `main.ts`).
    if (!fenster.isVisible()) fenster.show();
    frageZeiten.push(Date.now());
    const { response } = await dialog.showMessageBox(fenster, {
      type: 'warning',
      message: texte.message,
      detail: texte.detail,
      buttons: [texte.ablehnen, texte.erlauben],
      // „Ablehnen“ ist Vorgabe und Escape: Zustimmung ist eine bewusste Handlung.
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return response === 1 ? 'erlauben' : 'ablehnen';
  } catch {
    return 'ablehnen';
  } finally {
    frageLaufend = false;
  }
}

export interface ZustimmungsDeps {
  /** Das Hauptfenster — das einzige, das die Brücke trägt. */
  fenster: () => BrowserWindow | null;
  remoteEingabe: RemoteEingabe;
}

export function wireRemoteZustimmung(deps: ZustimmungsDeps): void {
  const deutsch = (): boolean => app.getLocale().toLowerCase().startsWith('de');
  // Fail-closed in jedem Zweig: jeder Kanal hört nur auf den Hauptrahmen des
  // Hauptfensters.
  const nurHauptfenster = (e: IpcAufrufer): boolean => istHauptfenster(deps.fenster(), e);

  // Die Zustimmung zu EINER Sitzung. Der Renderer reicht Kennung und
  // bereinigten Namen der Gegenstelle; gefragt, entschieden und gemerkt wird hier.
  ipcMain.handle(
    'sidecar:remoteConsent',
    async (e, sessionId: unknown, name: unknown, automatisch: unknown) => {
      if (!nurHauptfenster(e)) return { ok: false, error: 'forbidden' };
      if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 128) {
        return { ok: false, error: 'session_id ungueltig' };
      }
      const schalter = steuerErlaubtStand(storeGet(STEUER_ERLAUBT_SCHLUESSEL), Date.now());
      const weg = zustimmungsWeg(automatisch === true, schalter);
      // Gerät ohne Dauerschalter: keine Abfrage, weil dort niemand sitzt.
      if (weg === 'ablehnen') return { ok: false, error: 'notaus' };
      if (weg === 'dialog') {
        const wahl = await nativeFrage(deps.fenster(), fernsteuerFrage(nameFuerFrage(name), deutsch()));
        if (wahl !== 'erlauben') return { ok: false, error: 'abgelehnt' };
      }
      deps.remoteEingabe.zustimmen(sessionId);
      return { ok: true };
    },
  );

  // Der Dauerschalter „Steuern erlauben“ am Standplatz-Gerät: das Original,
  // für den Renderer gesperrt (`storeSchluessel.ts`). Einschalten verlangt die
  // native Abfrage; ausschalten geht immer, das ist die sichere Richtung. Was
  // der Renderer unter `remote.standplatz` speichert, ist nur noch der Spiegel.
  ipcMain.handle(
    'sidecar:remoteSteuerErlaubnis',
    async (e, aktiv: unknown, gueltigBis: unknown) => {
      if (!nurHauptfenster(e)) return { ok: false, error: 'forbidden' };
      try {
        if (aktiv !== true) {
          storeSet(STEUER_ERLAUBT_SCHLUESSEL, { aktiv: false, gueltigBis: null });
          return { ok: true, aktiv: false, gueltigBis: null };
        }
        if ((await nativeFrage(deps.fenster(), dauerFreigabeFrage(deutsch()))) !== 'erlauben') {
          return { ok: false, error: 'abgelehnt' };
        }
        const bis =
          typeof gueltigBis === 'number' && Number.isFinite(gueltigBis) && gueltigBis > Date.now()
            ? gueltigBis
            : null;
        storeSet(STEUER_ERLAUBT_SCHLUESSEL, { aktiv: true, gueltigBis: bis });
        return { ok: true, aktiv: true, gueltigBis: bis };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  );
  ipcMain.handle('sidecar:remoteSteuerStatus', (e) => {
    if (!nurHauptfenster(e)) return null;
    return steuerErlaubtStand(storeGet(STEUER_ERLAUBT_SCHLUESSEL), Date.now());
  });
}
