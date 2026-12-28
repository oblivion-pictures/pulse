/**
 * Fernsteuerung — die Zustimmung liegt beim HAUPTPROZESS (Sicherheits-Scan
 * 2026-12-28, `desktop/electron/remoteZustimmung.ts`): die native Abfrage an
 * die Person bzw. der Dauerschalter am Standplatz-Gerät. Der Renderer wirkt
 * nur noch mit — er reicht Kennung und Namen der Gegenstelle hindurch und
 * hält den Spiegel des Schalters. Die zwei Entscheidungen dabei stehen hier.
 *
 * Importfrei, damit Nodes Testläufer sie prüfen kann (`pnpm test:unit`-Falle:
 * keine Runen, keine erweiterungslosen Importe) — die Rune-Hüllen
 * `session.svelte.ts` und `standplatz.svelte.ts` reichen nur ihre Werte herein.
 */

/** Der Grund, mit dem das Gerät eine Anfrage ablehnt, weil sein Dauerschalter
 * „Steuern erlauben“ aus ist (`geraeteanbindung.ts::geraeteEntscheid`). Derselbe
 * Text für die Absage des Hauptprozesses aus demselben Grund — der Grund
 * landet im Einschlaf-Protokoll des Geräts (`abgelehntEingeschlafen`). */
export const ABGELEHNT_NOTAUS = 'Anfrage abgelehnt: Steuern an diesem Rechner aus';

/** Wie der Renderer eine ABGESAGTE Zustimmung des Hauptprozesses dem Gerät
 *  meldet. `notaus` ist die eine Absage mit bekannter Ursache; alles andere
 *  (die Person lehnte ab, die Abfrage lief schon, kein Fenster) sagt nur:
 *  am Rechner kam kein Ja. */
export function abwehrGrund(fehler: string | undefined): string {
  return fehler === 'notaus' ? ABGELEHNT_NOTAUS : 'Anfrage am Rechner abgelehnt';
}

/** Der Dauerschalter, wie der Hauptprozess ihn sieht. */
export interface OriginalStand {
  aktiv: boolean;
  /** Ende einer befristeten Freigabe (ms seit Epoche), `null` = ohne Ablauf. */
  gueltigBis: number | null;
}

/** Den Spiegel des Schalters aus dem Original ableiten. Das Original kennt
 *  nur „an, bis wann“ — die Geltung des Speichers ergibt sich daraus: ohne
 *  Ende dauerhaft, mit Ende befristet. Aus ist aus, ohne Rest: so wie es
 *  `standplatz.svelte.ts` überall selbst hält (`zuruecknehmen`, Verfall). */
export function spiegelAusOriginal(original: OriginalStand): {
  aktiv: boolean;
  geltung: 'befristet' | 'dauerhaft';
  gueltigBis: number | null;
} {
  if (!original.aktiv) return { aktiv: false, geltung: 'dauerhaft', gueltigBis: null };
  return {
    aktiv: true,
    geltung: original.gueltigBis === null ? 'dauerhaft' : 'befristet',
    gueltigBis: original.gueltigBis,
  };
}
