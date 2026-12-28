/**
 * Das Bild der Betriebssystem-Meldung im Browser — nur vom eigenen Ursprung.
 *
 * `icon` laedt der Browser als Bild. Eine Adresse, die aus einer Server-Antwort
 * stammt, waere damit ein Auftruf an einen beliebigen Dritten (Sicherheits-
 * Scan 2026-12-28): er saehe IP-Adresse und Zeitpunkt, und ein Self-Host-Betreiber
 * koennte sein Wappen in eine Meldung setzen, die wie eine der App aussieht.
 * Kein Aufrufer reicht heute eines ein; die Regel hier haelt den Eingang zu,
 * sobald einer es tut. Der Electron-Weg prueft im Hauptprozess selbst
 * (`desktop/electron/notify.ts::sanitiseIcon`).
 *
 * Importfrei (s. CLAUDE.md zur Falle bei `pnpm test:unit`).
 */

export const MELDUNGS_ICON = '/pulse-mark.svg';

/** `wert`, wenn er am `origin` liegt — sonst das Pulse-Zeichen. */
export function meldungsIcon(wert: string | null | undefined, origin: string): string {
  if (!wert) return MELDUNGS_ICON;
  try {
    const adresse = new URL(wert, origin);
    return adresse.origin === origin ? wert : MELDUNGS_ICON;
  } catch {
    return MELDUNGS_ICON;
  }
}
