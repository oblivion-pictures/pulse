/**
 * Geometrie des mobilen Voice-Kreises (`VoiceHalbkreisDock.svelte`) — importfrei
 * für den Node-Testlauf (`pnpm test:unit`).
 *
 * Klemmt den verschiebbaren Kreis in den sichtbaren Bereich abzüglich der
 * System-Safe-Areas (Notch/Statusleiste oben, Home-Balken unten, Aussparungen
 * seitlich) und entscheidet, ob das Aktions-Menü nach unten oder nach oben
 * aufklappt, damit kein Knopf hinter dem unteren Bildschirmrand verschwindet.
 */

export const KREIS_GROESSE = 64;
export const KREIS_RAND = 8;
/** Geschätzte Höhe der 4-Knopf-Aktionsliste (4 × 48 px + 3 × 8 px + 16 px Padding + 8 px Abstand). */
export const MENUE_HOEHE = 240;

export interface KreisGrenzen {
  readonly breite: number;
  readonly hoehe: number;
  readonly safeTop?: number;
  readonly safeBottom?: number;
  readonly safeLeft?: number;
  readonly safeRight?: number;
}

export interface KreisPunkt {
  readonly x: number;
  readonly y: number;
}

/** Klemmt (x, y) — linke obere Ecke des Kreises — in die nutzbare Fläche. */
export function klemmenKreisPos(x: number, y: number, g: KreisGrenzen): KreisPunkt {
  const minX = (g.safeLeft ?? 0) + KREIS_RAND;
  const maxX = Math.max(minX, g.breite - (g.safeRight ?? 0) - KREIS_GROESSE - KREIS_RAND);
  const minY = (g.safeTop ?? 0) + KREIS_RAND;
  const maxY = Math.max(minY, g.hoehe - (g.safeBottom ?? 0) - KREIS_GROESSE - KREIS_RAND);
  return {
    x: Math.min(maxX, Math.max(minX, x)),
    y: Math.min(maxY, Math.max(minY, y))
  };
}

/** Standard-Startlage rechts mittig-unten, in die Safe-Areas geklemmt. */
export function standardKreisPos(g: KreisGrenzen): KreisPunkt {
  const x = g.breite - (g.safeRight ?? 0) - KREIS_GROESSE - 12;
  const y = Math.round(g.hoehe * 0.58);
  return klemmenKreisPos(x, y, g);
}

/** Klappt die Aktions-Liste nach oben oder nach unten auf?
 *  Reicht der Platz unter dem Kreis bis zum unteren sicheren Rand nicht aus
 *  und ist darüber mehr Platz, öffnet die Liste nach oben. */
export function menueRichtung(
  posY: number,
  g: KreisGrenzen,
  menueHoehe = MENUE_HOEHE
): 'unten' | 'oben' {
  const platzUnten = g.hoehe - (g.safeBottom ?? 0) - KREIS_RAND - (posY + KREIS_GROESSE);
  const platzOben = posY - (g.safeTop ?? 0) - KREIS_RAND;
  if (platzUnten >= menueHoehe) return 'unten';
  return platzOben > platzUnten ? 'oben' : 'unten';
}
