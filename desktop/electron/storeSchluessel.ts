/**
 * Welche Store-Schlüssel verschlüsselt liegen und welche der Renderer nie
 * lesen darf — als Regel über die Schlüsselform, nicht als Liste fester Namen.
 *
 * Warum Regel statt Liste (Scan 2026-10-08): Seit den Benutzer-Welten
 * (2026-10-01) liegen die Server-Zugangsdaten je Konto unter
 * `pulse.host.creds.<userId>`. Sperrliste und Verschlüsselungsliste kannten
 * nur den suffixlosen Namen — `client_secret` + `relay_tunnel_token` lagen
 * dadurch im Klartext auf der Platte und waren über `store:get` für jede im
 * Server-Fenster geladene Seite lesbar. Eine Liste exakter Namen veraltet
 * still, sobald ein Schlüssel ein Suffix bekommt; ein Präfix nicht.
 *
 * Importfrei — der Node-Testläufer prüft die Regeln ohne Electron.
 */

/** Schlüssel, die über safeStorage verschlüsselt abgelegt werden.
 *
 * * `pulse.host.creds` und `pulse.host.creds.<userId>` — Pairing des
 *   Server-Modus (`client_secret`, `relay_tunnel_token`).
 * * `pulse.host.auth` — dauerhafter Cloud-Login der Server-App (Access- und
 *   Refresh-Token, 30 Tage Kontozugang).
 * * `custom_servers` — LEGACY, kann auf Alt-Installationen Stream-Keys tragen.
 */
export function istGeheimerSchluessel(key: string): boolean {
  return (
    key === 'pulse.host.creds' ||
    key.startsWith('pulse.host.creds.') ||
    key === 'pulse.host.auth' ||
    key === 'custom_servers'
  );
}

/** Schlüssel, die der Renderer über keinen `store:*`-Lesekanal bekommt.
 *
 * Der ganze Namensraum `pulse.host.*` gehört dem Main-Prozess (Zugangsdaten,
 * Login, aktive Welt, Backup-Zeitpunkt); der Renderer liest keinen davon —
 * er bekommt den bereinigten Zustand über die `host:*`-Kanäle.
 *
 * `pulse.remote.*` ebenso (Sicherheits-Scan 2026-12-28): dort liegt der
 * Dauerschalter „Steuern erlauben“ der Fernsteuerung (`remoteZustimmung.ts`).
 * Steht er auf „aus“, kann der Renderer ihn nicht selbst einschalten — das
 * geht nur über die native Frage; gelesen wird der Stand über
 * `sidecar:remoteSteuerStatus`.
 *
 * `custom_servers` (LEGACY-Stream-Keys, s. oben) ist verschlüsselt, blieb
 * aber über `store:get` lesbar, solange hier nur das Präfix stand
 * (Sicherheits-Scan 2026-12-28). Kein Leser im Web und keiner im
 * Hauptprozess mehr; schreiben darf der Renderer ihn weiter, um ihn beim
 * Kontowechsel zu leeren (`clearLegacyStreamCredentials`). */

export function istRendererGesperrt(key: string): boolean {
  return (
    key.startsWith('pulse.host.') ||
    key.startsWith('pulse.remote.') ||
    key === 'custom_servers'
  );
}
