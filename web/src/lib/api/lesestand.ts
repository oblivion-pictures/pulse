/**
 * Serverseitiger Lesefortschritt (Übergabe P0.2) — für DMs, private Gruppen
 * UND Server-Kanäle (Migration 0111), aus derselben Quelle (`readState.markRead`).
 *
 * `markRead` läuft bei jedem Kanal-Öffnen — ein REST-Aufruf pro Aufruf
 * wäre Geplänkel. Der Reporter entprellt je Kanal (300 ms): Wer einen Kanal
 * öffnet, schickt EINEN Stand, nicht einen je Nachricht. Fire-and-forget:
 * der lokale Stand ist bereits korrekt, der Server-Lauf ist die dauerhafte
 * geräteübergreifende Spiegelung; ein Fehlschlag wird beim nächsten markRead
 * oder Wieder-Öffnen (`lesestandErneutMelden`) nachgeholt.
 *
 * **Die Kanalart entscheidet Adresse und Ziel-Server:**
 *  - Private Gruppen & DMs sind cloud-only (`serversStore.cloudId()`).
 *  - Server-Kanäle gehen an `PUT /channels/{id}/lesestand` auf dem Server,
 *    dem die zugehörige Community gehört (`serverGuilds.serverIdForGuild`),
 *    festgehalten beim Aufruf von `melden()` — ein Server-Wechsel innerhalb
 *    der Entprellzeit schickt den Stand damit nie an den falschen Server.
 *  - Unbekannte Kanal-IDs werden still ignoriert.
 *
 * Die Verkabelung mit `readState` geschieht über `installiereLesestandSync`
 * (einmalig beim App-Start, `routes/app/+layout.svelte`) — der Store selbst
 * importiert bewusst keine API, um den Importkegel schmal zu halten.
 */
import { request } from './client';
import { serversStore } from './servers.svelte';
import { gruppenLesestandSetzen } from './gruppen';
import { readState } from '$lib/stores/readState.svelte';
import { directMessages } from '$lib/stores/directMessages.svelte';
import { privateGruppen } from '$lib/stores/privateGruppen.svelte';
import { guilds } from '$lib/stores/guilds.svelte';
import { serverGuilds } from '$lib/stores/serverGuilds.svelte';
import { aktivitaetsUhr, beobachten } from '$lib/nachrichten/aktivitaet';

const NACHLAUF_MS = 300;

/** Gab es eben eine echte Eingabe? Nur dann darf der Server einen
 *  zurückgehaltenen Handy-Push für das Gelesene verwerfen
 *  (`nachrichten/aktivitaet.ts`). Lesestand, Häkchen und Zähler bleiben davon
 *  unberührt. */
const anwesenheit = aktivitaetsUhr();
if (typeof window !== 'undefined') beobachten(window, anwesenheit);

const schwebend = new Map<string, ReturnType<typeof setTimeout>>();

type KanalZiel =
  | { art: 'gruppe' }
  | { art: 'dm' }
  | { art: 'kanal'; serverId: string | undefined };

function zielFuer(channelId: string): KanalZiel | null {
  if (privateGruppen.istGruppe(channelId)) return { art: 'gruppe' };
  if (directMessages.byId[channelId]) return { art: 'dm' };
  const guildId = guilds.guildIdForChannel(channelId);
  if (guildId) {
    return { art: 'kanal', serverId: serverGuilds.serverIdForGuild(guildId) };
  }
  return null;
}

function senden(
  channelId: string,
  messageId: string,
  aktiv: boolean,
  ziel: KanalZiel
): Promise<void> {
  if (ziel.art === 'gruppe') {
    return gruppenLesestandSetzen(channelId, messageId, aktiv);
  }
  if (ziel.art === 'dm') {
    // `aktiv` als Abfrage-Parameter, nicht im Rumpf: ein älterer Server
    // übergeht ihn still, statt die Meldung abzuweisen.
    return request<void>(
      `/dm-channels/${encodeURIComponent(channelId)}/lesestand${aktiv ? '?aktiv=1' : ''}`,
      // Bewusst als STRING: 19-stellige lokale E2EE-IDs sprengen den
      // sicheren Number-Bereich, Number() würde still runden (P0.2-Bug).
      { method: 'PUT', body: { last_read_message_id: messageId } },
      // DMs sind cloud-only (Muster wie gruppen.ts) — der Aufruf muss
      // an den Cloud-Server geroutet werden, nicht an den aktiven.
      { serverId: serversStore.cloudId() }
    );
  }
  // Server-/Community-Kanäle: dauerhaft speichern + live an eigene Geräte.
  return request<void>(
    `/channels/${encodeURIComponent(channelId)}/lesestand`,
    { method: 'PUT', body: { last_read_message_id: messageId } },
    ziel.serverId ? { serverId: ziel.serverId } : undefined
  );
}

function melden(channelId: string, messageId: string): void {
  const ziel = zielFuer(channelId);
  if (!ziel) return;
  // Beim Lesen gefragt, nicht erst nach dem Nachlauf.
  const aktiv = anwesenheit.istAktiv();
  const bestehend = schwebend.get(channelId);
  if (bestehend) clearTimeout(bestehend);
  schwebend.set(
    channelId,
    setTimeout(() => {
      schwebend.delete(channelId);
      void senden(channelId, messageId, aktiv, ziel).catch(() => {
        // Netz-/Auth-Fehler oder älterer Self-Host ohne Migration 0111: still
        // verwerfen — der nächste markRead bzw. das nächste Öffnen
        // (`lesestandErneutMelden`) versucht es erneut; der lokale Stand bleibt
        // unangetastet korrekt.
      });
    }, NACHLAUF_MS)
  );
}

/** Den geltenden eigenen Stand erneut melden, auch ohne Fortschritt — beim
 *  Öffnen eines Gesprächs. `markRead` meldet nur, wenn er vorrückt; eine
 *  zuvor verlorene Meldung käme sonst erst mit der nächsten Nachricht. */
export function lesestandErneutMelden(channelId: string): void {
  const stand = readState.lastReadByChannel[channelId];
  if (stand) melden(channelId, stand);
}

/** Verbindet `readState.markRead` mit dem Server-PUT (einmalig aufrufen). */
export function installiereLesestandSync(): void {
  readState.setServerSync(melden);
}
