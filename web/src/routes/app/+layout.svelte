<script lang="ts">
  import { afterNavigate, goto } from '$app/navigation';
  import { zuruecksetzen } from '$lib/navigation/richtung';
  import { dev } from '$app/environment';
  import { onMount, onDestroy } from 'svelte';
  import { istInAppZiel } from '$lib/notifications/pushZiel';
  import { vonAussenOeffnen } from '$lib/navigation/navigationsHerkunft';
  import { auth } from '$lib/stores/auth.svelte';
  import { guilds } from '$lib/stores/guilds.svelte';
  import { serverGuilds } from '$lib/stores/serverGuilds.svelte';
  import { appHostAnwesenheit } from '$lib/stores/appHostAnwesenheit.svelte';
  import { serverCapabilities } from '$lib/stores/serverCapabilities.svelte';
  import { serversStore } from '$lib/api/servers.svelte';
  import { sweepDeletedServers } from '$lib/api/deleted-instance-sweep';
  import { activeServer } from '$lib/stores/active-server.svelte';
  import { directMessages } from '$lib/stores/directMessages.svelte';
  import { userCache } from '$lib/stores/users.svelte';
  import { readState } from '$lib/stores/readState.svelte';
  import { capabilities } from '$lib/stores/capabilities.svelte';
  import { gateway } from '$lib/ws/connection';
  import { serverState } from '$lib/ws/server-state.svelte';
  import { watchFehlerWacht } from '$lib/watch/fehlerwacht.svelte';
  import { gatewayPool } from '$lib/ws/gateway-pool.svelte';
  import { initActivityHeartbeat, disposeActivityHeartbeat } from '$lib/ws/activity';
  import { pendingComplaints } from '$lib/stores/pendingComplaints.svelte';
  import { viewport } from '$lib/stores/viewport.svelte';
  import { mode } from 'mode-watcher';
  import { statusLeisteFolgtTheme } from '$lib/platform/statusLeiste';
  import { installiereExterneLinks } from '$lib/platform/externeLinks';
  import { installiereUniversalLinks } from '$lib/platform/universalLinks';
  import { badgeNachziehen } from '$lib/platform/badge';
  import { badgeMelden } from '$lib/platform/badgeMelden';
  import { ungeleseneNachrichten } from '$lib/navigation/abzeichen.svelte';
  import { voice } from '$lib/voice/livekit.svelte';
  import { startBeitritteAusfuehren } from '$lib/voice/startBeitritte';
  import { spracheRaumVorhalten } from '$lib/platform/spracheVorhalt';
  import {
    netzwacheStarten,
    hintergrundTrennSperre,
    trennSperrenNachpruefen,
    beiHintergrund,
    beiVordergrund
  } from '$lib/ws/netzwache';
  import { voiceState } from '$lib/voice/state.svelte';
  import { anrufe } from '$lib/anrufe/anruf.svelte';
  import { hintergrundZyklusStarten, hintergrundZyklusStoppen } from '$lib/krypto/hintergrundTakt';
  import { postfachAbholenAusDerApp, postfachImHintergrundAbholen } from '$lib/ws/handlers/chat';
  import { schriftGroesseVerfolgen } from '$lib/platform/schriftGroesse';
  import { voipTokenVerfolgen } from '$lib/platform/voipToken';
  import { schnellwahlSetzen, schnellwahlVerfolgen } from '$lib/platform/schnellwahl';
  import { funkHqSetzen } from '$lib/platform/iosFunkHq';
  import { bluetoothHqEinmalUebernehmen } from '$lib/platform/iosBluetoothHqUebernahme';
  import { systemanrufSetzen } from '$lib/platform/iosSystemanruf';
  import { settings } from '$lib/stores/settings.svelte';
  import { schnellwahlEintraege } from '$lib/platform/schnellwahlAuswahl';
  import VerbindungsHinweis from '$lib/components/VerbindungsHinweis.svelte';
  import AppSperre from '$lib/components/AppSperre.svelte';
  import BerechtigungVorerklaerung from '$lib/components/BerechtigungVorerklaerung.svelte';
  import VoiceControlBar from '$lib/components/VoiceControlBar.svelte';
  import VoiceHalbkreisDock from '$lib/components/mobile/VoiceHalbkreisDock.svelte';
  import WatchPartyPickerDialog from '$lib/components/WatchPartyPickerDialog.svelte';
  import StreamPickerDialog from '$lib/components/StreamPickerDialog.svelte';
  import RemoteConsentDialog from '$lib/remote/components/RemoteConsentDialog.svelte';
  import RecordHintDialog from '$lib/player/RecordHintDialog.svelte';
  import RemoteHostBanner from '$lib/remote/components/RemoteHostBanner.svelte';
  import RemoteErrorToast from '$lib/remote/components/RemoteErrorToast.svelte';
  import RemoteControllerInput from '$lib/remote/components/RemoteControllerInput.svelte';
  import RemoteStandplatzBanner from '$lib/remote/components/RemoteStandplatzBanner.svelte';
  import DeviceSichtschutz from '$lib/devices/components/DeviceSichtschutz.svelte';
  import DeviceKiosk from '$lib/devices/components/DeviceKiosk.svelte';
  import { standplatz } from '$lib/remote/standplatz.svelte';
  import { remoteProtokoll } from '$lib/remote/protokoll.svelte';
  import { geraeteAnmeldung } from '$lib/devices/anmeldung.svelte';
  import { rechnerName } from '$lib/devices/rechnerName.svelte';
  import { standplatzProfil } from '$lib/devices/profil.svelte';
  import { loadAll } from '$lib/stream/persistence';
  import { starteHintergrundFestigung } from '$lib/ablage/hintergrundFestigung';
  import { ABLAGE_KANAL_ENABLED } from '$lib/featureFlags';
  import HqStreamKeepAlive from '$lib/stream/components/HqStreamKeepAlive.svelte';
  import HqStreamBackgroundHost from '$lib/stream/components/HqStreamBackgroundHost.svelte';
  import LiveKitBackgroundHost from '$lib/stream/components/LiveKitBackgroundHost.svelte';
  import WatchBackgroundHost from '$lib/watch/WatchBackgroundHost.svelte';
  import MobileTabBar from '$lib/components/mobile/MobileTabBar.svelte';
  import TabletNavRail from '$lib/components/mobile/TabletNavRail.svelte';
  import { layoutLage } from '$lib/navigation/layoutLage.svelte';
  import { isCapacitorIOS } from '$lib/platform/runtime';
  import LoadingState from '$lib/components/feedback/LoadingState.svelte';
  import { m } from '$lib/paraglide/messages.js';
  import { registriereZurueckTaste } from '$lib/platform/zurueckTaste';
  import { registriereZurueckWischen } from '$lib/platform/zurueckWischen';
  import { istRaumBereich, merkeRaumPfad, raumPfadNachAuflegen } from '$lib/navigation/letzterRaumBereich.svelte';
  import { untrack } from 'svelte';
  import { installiereLesestandSync } from '$lib/api/lesestand';
  import { installiereShareEmpfang } from '$lib/platform/shareEmpfang';
  import { installiereFcmPush } from '$lib/platform/fcm';
  import { isCapacitorAndroid } from '$lib/platform/runtime';
  import AnrufOverlay from '$lib/components/anrufe/AnrufOverlay.svelte';
  import { page } from '$app/state';
  import UpdateBanner from '$lib/components/server/UpdateBanner.svelte';
  import VerlaufNeuLadenBanner from '$lib/components/feedback/VerlaufNeuLadenBanner.svelte';
  import SelfHostDisclaimer from '$lib/components/server/SelfHostDisclaimer.svelte';
  import EinladungDialog from '$lib/einladung/EinladungDialog.svelte';
  import ServerRenameDialog from '$lib/components/server/ServerRenameDialog.svelte';
  import EigenerServerDialog from '$lib/components/selfhost/EigenerServerDialog.svelte';

  let { children } = $props();
  let hydrated = $state(false);

  // Sidebar-Variante B: aktiver Server bekommt seine Communitys vom WS-Ready-
  // Frame über ``guilds.list``. Wir spiegeln das in den ``serverGuilds``-
  // Multi-Server-Cache, damit die Sidebar-Sektion des aktiven Servers
  // dieselbe autoritative Quelle nutzt wie ChannelList / ChatView und WS-
  // Lifecycle-Events (guild_created/updated/deleted) automatisch
  // durchschlagen. ``$derived`` statt ``$effect`` — ein Derived darf
  // Side-Effects in seinem Body NICHT haben, aber wir nutzen es nur als
  // Tracking-Trigger und schreiben dann **in einem Microtask** über
  // ``queueMicrotask``, damit Svelte's Effect-Depth-Guard nicht greift.
  $effect(() => {
    const id = activeServer.serverId;
    if (!id) return;
    const list = guilds.list;
    queueMicrotask(() => {
      serverGuilds.setSnapshot(id, list);
    });
  });

  // Schnellwahl am App-Symbol: die drei letzten Gespräche (Punkt 44).
  // Als Effekt, weil sich BEIDES bewegt — die Liste der Gespräche und die
  // Namen aus dem Nutzer-Cache, der beim Start noch leer ist. Die Auswahl
  // selbst steht geprüft in `platform/schnellwahlAuswahl.ts`; ohne Namen
  // fällt ein Gespräch dort heraus, statt mit einer Zahl am Symbol zu landen.
  $effect(() => {
    const namen: Record<string, string | undefined> = {};
    for (const dm of directMessages.list) {
      namen[dm.other_user_id] = userCache.byId[dm.other_user_id]?.username;
    }
    void schnellwahlSetzen(schnellwahlEintraege(directMessages.list, namen));
  });

  // Server-Snapshot-Loader. Läuft bei jeder Änderung von
  // serversStore.servers — neue Server (Add via AddServerDialog,
  // Anmeldung mit Einladung, etc.) bekommen ihre Community-Liste sofort
  // geladen. ensureLoaded ist intern idempotent (cached Eintrag wird nicht
  // refetched), daher kein Update-Loop. queueMicrotask vermeidet den
  // Svelte-Effect-Depth-Guard, falls ensureLoaded synchron etwas
  // reaktives schreibt.
  $effect(() => {
    if (!hydrated) return;
    const serverIds = serversStore.servers.map((s) => s.id);
    const activeId = activeServer.serverId;
    queueMicrotask(() => {
      for (const id of serverIds) {
        // Capabilities für JEDEN Server (auch den aktiven) — die GuildRail
        // gatet das per-Server-„+" (Community erstellen) anhand
        // ``allow_guild_creation`` dieses Servers.
        void serverCapabilities.ensureLoaded(id);
        if (id === activeId) continue;
        void serverGuilds.ensureLoaded(id);
      }
    });
  });

  // Richtet den aktiven Server auf die Community der aktuellen Route aus —
  // einmalig je BETRETEN einer Community (Mitteilungs-Klick, Deep-Link,
  // Reload, Mitgliederliste), nicht dauerhaft: Ein absichtlicher Server-
  // Wechsel per Server-Kopf-Klick (``activeServer.set`` OHNE Navigation,
  // s. GuildRail) soll auf derselben Seite Bestand haben und darf nicht
  // sofort wieder zurückgerungen werden. Der GuildRail-Klick auf eine
  // Community macht dasselbe schon selbst (``selectGuildFromServer``);
  // jeder direkte Sprung umgeht ihn aber — und Gilden-API-Aufrufe routen
  // defaultmäßig auf ``activeServer``: 403 „not a member" / 404, leere
  // Kanäle (Käfer-Log 2026-09-23, beide Richtungen). Ist die Community
  // beim Boot noch keinem Server zugeordnet (Multi-Server-Cache füllt
  // sich erst), bleibt die Route unversiegelt und der Effect feuert mit
  // dem gefüllten Cache erneut — ``byServer`` wird hier gelesen.
  let ausgerichteteGilde = $state('');
  $effect(() => {
    const gid = page.params.guildId;
    if (!gid || !hydrated) return;
    if (gid === ausgerichteteGilde) return;
    const serverId = serverGuilds.serverIdForGuild(gid);
    if (!serverId) return;
    ausgerichteteGilde = gid;
    if (serverId !== activeServer.serverId) {
      activeServer.set(serverId);
    }
  });

  /** Single source of truth for notification-click navigation: SW postMessage
   *  → `navigateTo` event, and Electron `pulse.notify.onClick` → same path.
   *  Kept inline (instead of in `$lib/notifications/`) because it owns the
   *  `goto` import which lives on the page side. */
  function navigateToFromNotification(
    channelId: string,
    guildId: string | null | undefined,
    targetUrl?: string | null
  ): void {
    // Friend events carry an explicit in-app target (/app/friends); chat
    // events build the channel URL from the ids. target_url comes from the
    // push payload — validated as a same-origin in-app path before goto()
    // (Security-Scan 2026-09-18, s. $lib/notifications/pushZiel.ts).
    // `vonAussenOeffnen`: eine Mitteilung ist kein Tipp in der App — landet
    // sie auf einem Sprachkanal, tritt die Route nicht bei (Bughunt 2, D1).
    if (targetUrl && istInAppZiel(targetUrl)) {
      void vonAussenOeffnen(targetUrl);
      return;
    }
    if (!channelId) return;
    const url = guildId
      ? `/app/guilds/${guildId}/channels/${channelId}`
      : `/app/@me/${channelId}`;
    void vonAussenOeffnen(url);
  }

  /** Listener cleanup handles for the click bridges. Both are registered in
   *  onMount; both are torn down in onDestroy so navigation back to /login
   *  doesn't keep redirecting back into /app. */
  let _swMessageHandler: ((ev: MessageEvent) => void) | null = null;
  let _notifyUnsubscribe: (() => void) | null = null;
  // Ablage-Festigung: läuft für die gesamte App-Sitzung und geht in
  // Abständen Rundgang, s. `hintergrundFestigung.ts`-Modulkopf.
  let _stoppeKanalFestigung: (() => void) | null = null;
  // Externe-Links-Fang der Hülle (No-op außerhalb; s. externeLinks.ts).
  let externeLinksAbriss: () => void = () => undefined;
  // Universal Links: Chat-Adressen öffnen die App (No-op außerhalb der Hülle).
  let tiefenlinkAbriss: () => void = () => undefined;

  // Die Richtung (zurück/vor) gilt nur für DIESE Navigation, s. `navigation/richtung.ts`.
  afterNavigate(zuruecksetzen);

  onMount(async () => {
    viewport.init();
    // Android-Hülle: Zurück-Taste navigiert in der App hoch statt zu schließen.
    registriereZurueckTaste();
    // iOS-Hülle: Zurück per Wischen vom linken Rand, dieselbe Eltern-Tabelle.
    registriereZurueckWischen();
    // Externe Links (_blank) in der Hülle ins System-Browser-Blatt lenken.
    externeLinksAbriss = installiereExterneLinks();
    tiefenlinkAbriss = installiereUniversalLinks();
    // iOS: ein Sprachraum, der das Neuladen überlebt hat, ist ab jetzt
    // geschützt, nicht erst ab seiner Übernahme (B4, `spracheVorhalt.ts`).
    void spracheRaumVorhalten();
    await auth.hydrate();
    if (!auth.isAuthenticated) {
      await goto('/login', { replaceState: true });
      return;
    }
    // Hard email-verification gate: an unverified account on an SMTP-enabled
    // deployment cannot enter /app at all — chat-gateway/voice would 403 it
    // anyway. Bounce to the lock screen before connecting anything.
    if (auth.user?.email_verification_pending) {
      await goto('/verify-email-required', { replaceState: true });
      return;
    }
    // Nutzungsbedingungen: ohne Zustimmung zur aktuellen Fassung kein Zutritt
    // (dcc_auth/agb.py). Gleiche Mechanik wie die E-Mail-Sperre darüber.
    if (auth.user?.agb_zustimmung_noetig) {
      await goto('/agb-zustimmung', { replaceState: true });
      return;
    }
    // No `guilds.hydrate()` here: the WS Ready frame is authoritative for
    // the guild list (includes icon_url + created_at since Phase 4 perf
    // pass) and `gateway.connect()` already runs in parallel below. Calling
    // `GET /guilds` here used to double-fetch the same data and burn an
    // extra round-trip on the cold-boot path. We additionally await
    // `gateway.waitForReady()` so the layout doesn't paint with an empty
    // GuildRail between WS-open and Ready-arrival.
    // Dauerfreigabe + Protokoll des Standplatz-Geräts lesen, BEVOR die
    // Verbindung steht: eine Fernsteuer-Anfrage kann sofort nach dem Ready
    // hereinkommen, und `standplatz.darfOhneRueckfrage()` antwortet vor dem
    // Laden fail-closed mit „nein" (`$lib/remote/standplatz.svelte.ts`). Hier
    // gewartet statt nebenherlaufen gelassen: es ist ein Griff in einen schon
    // geladenen Speicher und kostet nichts, und die Reihenfolge ist der ganze
    // Zweck. Zugleich verfällt hier „bis Neustart" — dieser Aufruf IST der
    // Neustart.
    // EIN Griff in den Geräte-Speicher für alle drei: unter Electron ist jeder
    // ein IPC-Umlauf über die ganze Datei.
    const geraeteSpeicher = await loadAll();
    await Promise.all([
      standplatz.laden(geraeteSpeicher),
      remoteProtokoll.laden(geraeteSpeicher),
      geraeteAnmeldung.laden(geraeteSpeicher),
      rechnerName.laden(geraeteSpeicher),
      standplatzProfil.laden(geraeteSpeicher),
    ]);
    // Eintragungen von Servern raeumen, die es hier nicht mehr gibt. Ein
    // entfernter Self-Host baut nie wieder eine Verbindung auf, seine
    // Eintragung wuerde also von keinem `ready` mehr beruehrt — sie haelt aber
    // weiter den Standplatz-Betrieb am Leben (`DeviceKiosk` fragt nur, OB es
    // Eintragungen gibt) und damit den Bildschirm dieses Rechners wach.
    // Nach dem Laden, weil erst dann beide Listen vorliegen.
    void geraeteAnmeldung.abgleichenMitServern(serversStore.servers.map((s) => s.id));
    // Server-State-Spiegel App-weit (vorher in der GuildRail — die lebt nur
    // auf Seiten, die sie rendern): Die „Verbinde mit …“-Anzeige der
    // Startseite braucht ihn zuverlässig. start() ist idempotent.
    serverState.start();
    void gateway.connect().catch((e) => console.error('gateway connect', e));
    // Global-Friends Stufe 1: die Cloud-Connection ist die globale Social-Quelle
    // (Freunde/DMs/Requests/Blocks/Freund-Presence) und muss dauerhaft connected
    // sein — auch wenn der restaurierte aktive Server ein Self-Host ist. connect()
    // ist idempotent: ist Cloud==aktiv, no-op (die obige connect() läuft schon).
    const cloudId = serversStore.cloudId();
    let cloudConn: { waitForReady: () => Promise<void> } | null = null;
    if (cloudId && cloudId !== activeServer.serverId) {
      try {
        const c = gatewayPool.for(cloudId);
        cloudConn = c;
        void c.connect().catch((e) => console.error('cloud gateway connect', e));
      } catch (e) {
        console.error('cloud gateway pool', e);
      }
    }
    await Promise.all([
      directMessages.hydrate().catch((e) => console.error('directMessages.hydrate failed', e)),
      capabilities.hydrate().catch((e) => console.error('capabilities.hydrate failed', e)),
      // Start-Entkopplung (2026-10-03): Das erste Bild wartet NUR noch auf die
      // Cloud (Social-Stores vor dem Paint, real <1 s). Ein Nicht-Cloud-Server
      // als letzter aktiver wird nicht mehr awaited — seine Verbindung baut
      // sich im Hintergrund auf, die Startseite zeigt „Verbinde mit …“, und
      // die Stores füllen sich über den Ready-Frame, sobald er steht.
      // Ist die Cloud selbst aktiv, deckt `gateway.waitForReady()` es ab
      // (derselbe Socket wie cloudConn — dann existiert cloudConn nicht).
      cloudConn
        ? cloudConn.waitForReady().catch((e) => console.error('cloud gateway ready', e))
        : gateway.waitForReady().catch((e) => console.error('gateway ready', e))
    ]);
    hydrated = true;
    // Bestehendes Browser-Push-Abo neu melden (`aboAuffrischen`, Grund dort).
    void import('$lib/notifications/pushSubscribe').then((m) => m.aboAuffrischen());

    // Voice-Resume, danach Auto-Connect — erst nach der App-Sperre und mit
    // dem Abgleich der Hülle vorneweg; bis dahin wartet auch der Auto-Beitritt
    // der Kanal-Route. Reihenfolge und Gründe: `voice/startBeitritte.ts`.
    void startBeitritteAusfuehren();
    // Netz zurück / App wieder vorn → Verbindungen sofort prüfen, statt auf
    // die nächste Backoff-Stufe zu warten (bis 300 s). Begründung und die
    // drei Anlässe: `ws/netzwache.ts`.
    netzwacheStarten();
    // Gegenstück: App im Hintergrund ⇒ Verbindungen lösen, damit der Server
    // DM-Push per FCM zustellt (sonst hält die WebView die Leitung offen und
    // Nachrichten bleiben laut). Sprachkanal und Anruf sperren die Trennung —
    // deren Signalisierung hängt an derselben Leitung.
    hintergrundTrennSperre(trennGesperrt);
    // Im Hintergrund läuft der Postfach-Zyklus im 60-s-Takt weiter, solange
    // das System die WebView lässt (`krypto/hintergrundTakt.ts`): jede Runde
    // verbucht und quittiert Zugestelltes, stumm. Vordergrund: der normale
    // Antrieb (WS-Ereignisse) übernimmt, der Takt ruht.
    beiHintergrund(() => hintergrundZyklusStarten(postfachImHintergrundAbholen));
    beiVordergrund(() => {
      hintergrundZyklusStoppen();
      // Und einmal nachholen: unter iOS bleibt die Leitung im Hintergrund
      // offen, beim Zurückkommen gibt es kein `ready` — weder Postfach noch
      // Kanäle wurden sonst abgeholt. Doppelt mit einem `ready` ist harmlos
      // (Postfach: ein Zyklus samt Nachlauf, `krypto/postfachNachlauf.ts`;
      // Kanäle: Abgleich über die ID, `gapFill.ts`).
      postfachAbholenAusDerApp();
      gatewayPool.alleNachholen();
    });
    // Systemschriftgröße anwenden, falls die Hülle sie meldet (Punkt 38).
    schriftGroesseVerfolgen();
    // PushKit-Token anmelden, damit ein Anruf das Telefon erreicht, auch wenn
    // keine WebSocket offen ist (Punkt 40).
    voipTokenVerfolgen();
    // Schnellwahl am App-Symbol: auf einen Tipp aus dem Symbol reagieren
    // (Punkt 44). Die EINTRÄGE setzt der Effekt weiter oben.
    schnellwahlVerfolgen();
    // Hochqualitäts-Route über Bluetooth im nativen Sprachkanal aus der
    // Einstellung übernehmen — nicht erst beim Umlegen des Schalters, sonst
    // gilt sie nach einem Neustart nicht. Zuvor: ein früher gespeichertes „an"
    // des alten Web-Schalters einmal übernehmen (`platform/iosBluetoothHq.ts`).
    bluetoothHqEinmalUebernehmen();
    funkHqSetzen(settings.audio.iosFunkHq);
    // Dasselbe für den Sprachkanal als Systemanruf: Die Hülle kennt den
    // Schalter nach einem Prozess-Neustart nicht, und ein Kanal, den sie nach
    // einem Neuladen der Oberfläche noch hält, soll ihn ebenfalls tragen.
    systemanrufSetzen(settings.audio.iosSystemanruf);

    // Vom Betreiber gelöschte Self-Host-Server aus der lokalen Liste räumen
    // (öffentliche Suspend-Liste der Cloud, anonymer Abgleich). Fire-and-forget.
    void sweepDeletedServers();

    // Etappe 4: presence activity heartbeat. Throttled (≤1/60s) fire-and-
    // forget op that keeps the user off the idle sweeper. Wired up here
    // so it lives exactly as long as the /app session.
    initActivityHeartbeat();

    // App-Hosting-Anwesenheit: hält den „schläft der Server?"-Stand frisch,
    // damit Klicks auf ausgeschaltete App-Hosts sofort beantwortet werden.
    appHostAnwesenheit.start();
    // Dasselbe für offene Betreiber-Beschwerden (gelbe Badge im UserFooter).
    pendingComplaints.start();
    // Ablage: Festigung für jedes Laufwerk, das DIESES Gerät besitzt —
    // Kanäle wie Communities, und in Abständen neu nachgesehen, damit ein
    // während der Sitzung verbundenes Laufwerk nicht bis zum nächsten
    // App-Start wartet (s. `hintergrundFestigung.ts`-Modulkopf).
    if (ABLAGE_KANAL_ENABLED) {
      _stoppeKanalFestigung = starteHintergrundFestigung();
    }

    // Channel-prefetch: now that Ready has populated guilds.byId, kick off
    // a `listChannels` for every guild in the background. Fire-and-forget
    // — the user can navigate the moment the layout paints, and whichever
    // guild they click hits a warm cache. `ensureChannels` dedupes against
    // a concurrent click-driven load, so we don't double-fetch if the user
    // is faster than the prefetch.
    for (const g of guilds.list) {
      void guilds.ensureChannels(g.id).catch(() => undefined);
    }

    // Service-worker registration is best-effort: SvelteKit emits
    // `/service-worker.js` from `web/src/service-worker.ts` at build time
    // (see Vite-Plugin output). We register it ourselves rather than relying
    // on auto-register so the browser-push toggle has something to call
    // `pushManager.subscribe()` on. Skipped in dev unless Vite produced one.
    //
    // `type` matters: in dev SvelteKit/Vite serves the worker as an ES module
    // (it does `import { build, files, version } from '$service-worker'`), so
    // it MUST be registered as `module` — a classic registration throws
    // "Cannot use import statement outside a module". The prod build bundles
    // it into a single classic script, so `classic` is correct there.
    if ('serviceWorker' in navigator) {
      if (isCapacitorAndroid()) {
        // APK: KEIN Service-Worker — er cached vite-dev-Module und serviert
        // der WebView sonst STALE Bundles über jeden Reload hinweg (der
        // ganztägige „Popup kommt nicht“-Befund vom 2026-10-09). Push läuft
        // im APK über FCM (@capacitor-firebase/messaging), nicht über den
        // Web-Push-Worker. Best-effort-Heilung: alte Registration + Caches
        // dieses Geräts entfernen.
        try {
          const alte = await navigator.serviceWorker.getRegistrations();
          for (const r of alte) await r.unregister();
          const cacheKeys = await caches.keys();
          for (const k of cacheKeys) await caches.delete(k);
        } catch {
          // best-effort — ohne SW ist der Zustand ohnehin sauber
        }
      } else {
        try {
          await navigator.serviceWorker.register('/service-worker.js', {
            scope: '/',
            type: dev ? 'module' : 'classic'
          });
        } catch {
          // Dev sessions / Electron without SW — fine, push falls back to no-op.
        }
        _swMessageHandler = (ev: MessageEvent) => {
          // Security-Audit 2026-09-16: nur Botschaften vom EIGENEN Origin
          // befolgen (Defense in depth — ein fremder Frame/Worker soll über
          // diesen Kanal keine Navigation anstoßen können).
          if (ev.origin !== location.origin) return;
          const data = ev.data as {
            type?: string;
            channel_id?: string;
            guild_id?: string | null;
            url?: string | null;
          };
          // Bughunt 2026-09-20: auch das reine `url`-Ziel durchreichen —
          // Freund-Events tragen keine channel_id, nur target_url. Vorher
          // fokussierte der Klick nur den Tab, ohne zu /app/friends zu gehen.
          if (data?.type === 'navigateTo') {
            navigateToFromNotification(
              data.channel_id ?? '',
              data.guild_id ?? null,
              data.url ?? null
            );
          }
        };
        navigator.serviceWorker.addEventListener('message', _swMessageHandler);
      }
    }

    // Electron path: bridge `pulse.notify.onClick` to the same router. Safe
    // to call even on bundles where `notify` is missing (optional-chained).
    const notifyApi = typeof window !== 'undefined' ? window.pulse?.notify : undefined;
    if (notifyApi) {
      _notifyUnsubscribe = notifyApi.onClick((data) => {
        navigateToFromNotification(data.channel_id, data.guild_id ?? null, data.target_url ?? null);
      });
    }
  });

  onDestroy(() => {
    disposeActivityHeartbeat();
    serverState.stop();
    appHostAnwesenheit.stop();
    pendingComplaints.stop();
    _stoppeKanalFestigung?.();
    _stoppeKanalFestigung = null;
    externeLinksAbriss();
    tiefenlinkAbriss();
    gateway.disconnect();
    voice.disconnect();
    if (typeof document !== 'undefined') document.title = 'Pulse';
    if (_swMessageHandler && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.removeEventListener('message', _swMessageHandler);
      _swMessageHandler = null;
    }
    if (_notifyUnsubscribe) {
      _notifyUnsubscribe();
      _notifyUnsubscribe = null;
    }
  });

  // Prefix the tab title with a dot when any DM or guild text channel has
  // unread activity. Visible in the browser tab bar even when Pulse is in
  // the background — cheap "you have new stuff" indicator that doesn't
  // need notification permission. Reactive: flips back when read.
  $effect(() => {
    if (typeof document === 'undefined') return;
    // Titel-Punkt: „irgendwo wartet etwas" — hier zaehlen Community-Kanaele
    // bewusst MIT, es ist eine Ja/Nein-Aussage ohne Zahl.
    const irgendwasUngelesen =
      directMessages.list.some((dm) => readState.isUnread(dm.id)) ||
      Object.values(guilds.channelsByGuild)
        .flat()
        .some((c) => c.type === 0 && readState.isUnread(c.id));
    document.title = irgendwasUngelesen ? '● Pulse' : 'Pulse';

    // Icon-Badge: eine ZAHL, und zwar ungelesene NACHRICHTEN der privaten
    // Gespraeche — dasselbe, was der Server im Push fortschreibt (Begruendung
    // in `navigation/abzeichen.svelte.ts::ungeleseneNachrichten`). Zwei
    // Empfaenger, beide nur aus der iOS-Huelle: das Geraet selbst und der
    // Server, der die Zahl in den naechsten Push legt — ohne ihn stuende sie
    // still, solange die App zu ist (eingefrorene JS-Engine). Ausserhalb der
    // Huelle ein No-op (`badgeMelden.ts`).
    // Ans Icon legt `badgeMelden` die Zahl erst, wenn sie etwas bedeutet —
    // vorher räumte die ungeladene 0 die Plakette des letzten Pushs ab
    // (iOS-Bughunt 2, C7, Begründung dort).
    badgeMelden(ungeleseneNachrichten());
  });

  // Icon-Badge bei Resume auffrischen: die Mitteilungserlaubnis kann
  // nachträglich erteilt worden sein (Simulator-Befund 2026-10-06 —
  // setBadgeCount scheitert stumm ohne Erlaubnis). Eigener Effect, weil der
  // Hörer die Zahl nicht braucht — `badgeNachziehen` kennt die zuletzt gewünschte.
  $effect(() => {
    if (typeof document === 'undefined') return;
    const badgeBeiSichtbar = () => {
      if (document.visibilityState === 'visible') badgeNachziehen();
    };
    document.addEventListener('visibilitychange', badgeBeiSichtbar);
    return () => document.removeEventListener('visibilitychange', badgeBeiSichtbar);
  });

  // Native Leisten (StatusBar, iOS-Tastatur) tragen dieselbe Theme-Farbe wie
  // die App — im Browser/Electron ein No-op (s. statusLeiste.ts). Feuert auch
  // beim Systemwechsel unter theme=auto, weil `mode` reaktiv gelesen wird.
  $effect(() => {
    statusLeisteFolgtTheme(mode.current === 'dark');
  });

  // Welche Leisten stehen (Bereichs-Leiste, Voice-Dock, Spalte links) und die
  // Hüllen-Lage (Querformat mit Stream, Orientierungs-Sperre): die Regeln samt
  // Begründungen stehen in `navigation/layoutLage.svelte.ts`.
  const lage = layoutLage({
    hydrated: () => hydrated,
    handy: () => viewport.isMobile,
    tablet: () => viewport.isTablet
  });

  // Räume-Bereich-Gedächtnis: jede Navigation, die im Räume-Bereich landet
  // (Räume, Raum-Ansicht, Kanal, Entdecken), wird als letzter Stand gemerkt
  // — der Räume-Tab der Navigationsleiste kehrt genau dorthin zurück.
  $effect(() => {
    const pfad = page.url.pathname;
    if (istRaumBereich(pfad)) merkeRaumPfad(pfad);
  });

  // Die Sperre gegen die Hintergrund-Trennung (`ws/netzwache.ts`): Sprachkanal
  // oder Anruf. `inAnruf` heisst „es gibt einen Anruf" — auch einen, der hier
  // erst klingelt (`anrufe.aktiv` steht ab `eingehend`), nicht erst einen
  // verbundenen.
  const trennGesperrt = (): boolean => voiceState.connected || anrufe.inAnruf;
  // Fällt die Sperre weg, während die App hinten ist, trennt netzwache jetzt
  // nachträglich — sonst bliebe die Leitung nach dem Auflegen im Hintergrund
  // offen und der Server schickte keine Pushes.
  $effect(() => {
    if (!trennGesperrt()) untrack(trennSperrenNachpruefen);
  });

  // Serverseitiger Lesefortschritt (P0.2): markRead-Meldungen spiegeln in die
  // Cloud (entprellt, fire-and-forget) — einmalig beim App-Start verkabelt.
  installiereLesestandSync();
  // Share-Target (P1.8): geteilte Texte/Bilder aus anderen Apps einsammeln.
  installiereShareEmpfang();
  // FCM-Push (P0.1): Token holen + melden, Push-Tap → Deep-Link. Nur in der
  // Capacitor-App aktiv, sonst ein No-op.
  installiereFcmPush();

  // Auflegen außerhalb der Kanal-Seite (z. B. vom Ich-Tab): ohne diese
  // Rückstufung bliebe der gemerkte Räume-Pfad auf dem SPRACHKANAL stehen,
  // und der Räume-Tab würde dorthin werfen — wo der Auto-Rejoin sofort
  // wieder beitreten würde. Nach dem Verbinden→Getrennt-Übergang zeigt der
  // Tab daher auf die Raum-Übersicht der Community, in der man war.
  // `!voice.channelId` ist der eigentliche „wirklich aufgelegt"-Beweis:
  // `connected` fällt auch bei einem Media-Reconnecting (Netzwechsel im Call)
  // auf false ab, ohne dass der Kanal verlassen wird — `channelId` bleibt
  // dabei gesetzt und wird erst im Teardown beim echten Disconnect genullt.
  let voiceWarVerbunden = $state(false);
  let letzteVoiceGuildId = $state('');
  $effect(() => {
    if (voice.connected && voice.channelId) {
      letzteVoiceGuildId = guilds.guildIdForChannel(voice.channelId) ?? '';
    }
    const verbunden = voice.connected;
    if (
      voiceWarVerbunden &&
      !verbunden &&
      !voice.channelId &&
      !voice.connecting &&
      letzteVoiceGuildId
    ) {
      untrack(() => raumPfadNachAuflegen(letzteVoiceGuildId));
    }
    voiceWarVerbunden = verbunden;
  });

  // Ablehnungen des Servers zur Watch-Party sichtbar machen. Einmal je
  // Fenster — Begruendung in `watch/fehlerwacht.svelte.ts`.
  watchFehlerWacht();
</script>

<!-- `w-full` statt `w-screen`: 100vw ist auf iOS Safari breiter als der
     sichtbare Bereich (Safe-Areas/Rundungen) — Inhalte wirkten abgeschnitten.
     100% des Bodys bleibt exakt in der Viewport-Breite. -->
<!-- iOS-Hülle am Handy: die Aussparung gehört genau EINMAL der Shell — oben
     (`--safe-top`) und im Querformat seitlich. Bis hierher saß `--safe-top` erst
     an der Panel-Zeile, und die Banner darüber (Update, Self-Host, Neu laden)
     lagen unter der Dynamic Island; trug ein Banner sein eigenes `--safe-top`,
     stand der Abstand doppelt. Android/Browser/Tablet behalten ihre Zeile. -->
<div
  class="text-text-base flex h-dvh w-full flex-col overflow-hidden ios:handy:pt-[var(--safe-top)] ios:handy:pr-[var(--safe-right)] ios:handy:pl-[var(--safe-left)]"
  data-testid="app-shell"
>
  <!-- KEIN eigener Hintergrund hier: Die App trägt den Standard-Seitengrund
       aus app.css (Body-Verlauf + zarte Blobs + Korn) — derselbe Grund wie in
       der Desktop-App. Die Login-Marine-Ebenen (Verlauf + Glows) waren hier
       zwischenzeitlich für md+ eingebaut, fielen auf dem Tablet aber aus dem
       Rahmen; sie leben nur noch auf der Login-Seite selbst. -->

  <!-- Phase 4.3: UpdateBanner + SelfHostDisclaimer sitzen ÜBER der Panel-
       Zeile damit sie nicht von der Voice-ControlBar verdeckt werden. -->
  {#if hydrated}
    <UpdateBanner />
    <SelfHostDisclaimer />
  {/if}
  <!-- Bitte neu laden (Riegel aus `verlauf/verbindung.ts`, R3/R4): auf jedem
       Bildschirm, solange er steht, auch vor dem Hydrieren. -->
  <VerlaufNeuLadenBanner />
  <!-- pt-[var(--safe-top)]: clears the iOS notch / status bar in the installed
       PWA and the Android APK (no-op as a browser tab). md restores the
       regular padding. -->
  <!-- `--safe-bottom: 0` IN der Zeile, wenn unter ihr Dock oder Leiste steht:
       die tragen den Home-Balken, ein Composer darüber (`MessageInput`) hätte
       ihn sonst ein zweites Mal als Leerraum. Nur iOS-Hülle am Handy. -->
  <!-- `data-seitenflaeche`: die Fläche, die das Zurückwischen der iOS-Hülle mit
       dem Finger mitzieht (`platform/zurueckWischen.ts`) — der Inhaltsbereich
       ohne Tab-Leiste und Voice-Dock. Auf dem Tablet steht die Spalte links
       IN dieser Zeile und würde mitwandern; dort bleibt die Geste ohne
       Mitziehen. -->
  <div
    data-seitenflaeche={lage.zeigeSpalteLinks ? undefined : ''}
    class="flex flex-1 gap-0 p-0 pt-[var(--safe-top)] ios:handy:pt-0 nicht-handy:gap-3 nicht-handy:p-3 nicht-handy:pt-3 min-h-0 {lage.zeigeUntereVoiceLeiste || lage.zeigeLeisteUnten ? 'ios:handy:[--safe-bottom:0px]' : ''}"
  >
    {#if lage.zeigeSpalteLinks}
      <TabletNavRail />
    {/if}
    {#if !hydrated}
      <!-- Neuer Platzhalter nur in der iOS-Hülle; Desktop/Browser/Android
           zeigen unverändert den alten. -->
      {#if isCapacitorIOS()}
        <LoadingState density="page" label={m.feedback_loading()} class="flex-1" />
      {:else}
        <div class="text-text-muted flex flex-1 items-center justify-center text-sm">loading…</div>
      {/if}
    {:else}
      <!-- Server-Picker ist in die GuildRail unten integriert (s. dort). -->
      {@render children?.()}
    {/if}
  </div>
  <!-- Mobil: Im offenen Sprachkanal die gewohnte untere Leiste, überall sonst
       der verschiebbare Voice-Kreis (alle Handys: Android + iOS). Desktop:
       Controls leben im Sidebar-Footer (s. SidebarFooter). -->
  {#if lage.zeigeUntereVoiceLeiste}
    <!-- `mb-2`, wenn die Bereichs-Leiste darunter steht: Abstand statt
         Kleben — das Dock sitzt damit spürbar über der Navigation. -->
    <div class="shrink-0 {lage.zeigeLeisteUnten ? 'mb-2' : 'pb-[var(--safe-bottom)]'}">
      <VoiceControlBar handy={true} />
    </div>
  {:else if lage.zeigeVoiceKreis}
    <VoiceHalbkreisDock />
  {/if}
  <!-- Anruf-Overlay (Anrufe-Epic C): global über allem, weil ein Anruf
       Navigation überdauert — Klingeln/Annahme/Auflegen sind überall
       erreichbar. -->
  <AnrufOverlay />
  <EinladungDialog />
  <!-- Server umbenennen: EIN Mount für alle Eingänge (Rechtsklick in der
       Leiste, Tipp auf die Server-Zeile in den Räumen, „Umbenennen“ auf
       „Meine Server“) — Zustand in `stores/serverRename`. -->
  <ServerRenameDialog />
  <!-- „Eigenen Server einrichten“: EIN Mount für beide Einstiege (Server-Knopf
       unten in der Leiste am Rechner, Menü der Räume auf Handy und Tablet). Die Geräteklasse wählt hier die Hülle (`blatt`:
       nur das Handy) und den Finger-Zuschnitt (`finger`: Handy und Tablet) —
       Geräte-Trennung, die Komponente fragt nicht selbst. -->
  <EigenerServerDialog blatt={viewport.isMobile} finger={!viewport.isDesktop} />
  <!-- Die Bereichs-Leiste sitzt UNTER dem Voice-Dock (Canvas 3a): das Dock ist
       der laufende Zustand, die Leiste die Navigation. `--safe-bottom` traegt
       jetzt sie, sonst laege der Home-Balken des Telefons darauf. -->
  {#if lage.zeigeLeisteUnten}
    <div class="shrink-0 pb-[var(--safe-bottom)]">
      <MobileTabBar />
    </div>
  {/if}
</div>

<!-- Verbindungs-Hinweis: oben, nicht blockierend. Begründung samt der
     Abweichung von „Deckblatt" in der Komponente. -->
<!-- App-Sperre: deckend, liegt über allem. Rendert nichts, wenn die Sperre
     aus ist oder sie schon aufgehoben wurde. -->
<AppSperre />

<VerbindungsHinweis />

<!-- Vorerklärung vor einem System-Berechtigungs-Dialog. Store-getrieben,
     rendert nichts, solange kein Blatt offen ist. -->
<BerechtigungVorerklaerung />

<!-- Globaler Watch-Party-Auswahl-Dialog (wenn ein User mehrere Partys hostet) -->
<WatchPartyPickerDialog />

<!-- Globaler Stream-Auswahl-Dialog (wenn ein User mehrere HQ-Streams hat und ein
     Viewer aufs LIVE-Badge klickt). Ein Stream → öffnet direkt. -->
<StreamPickerDialog />

<!-- Fernsteuerung: Consent-Dialog + Host-Banner + Fehler-Toast. Alle
     store-getrieben (remoteSession), rendern nichts, wenn keine Session.
     RemoteControllerInput ist der Antrieb der steuernden Seite (Erfassung im
     Player-Fenster an/aus, Frames auf die WebSocket) — ebenfalls ohne Markup. -->
<RemoteConsentDialog />
  <RecordHintDialog />
<RemoteHostBanner />
<RemoteStandplatzBanner />
<DeviceSichtschutz />
<DeviceKiosk />
<RemoteErrorToast />
<RemoteControllerInput />

<!-- Keeps HQ stream connections alive across navigation (audio keeps
     playing, video is back instantly on return). Renders nothing. -->
<HqStreamKeepAlive />

<!-- Renders the WhepPlayer per open HQ stream on top of its StreamGrid
     anchor (docked) or as a floating corner window (navigation away).
     The inline tile was removed from StreamGrid; this is the only mount
     point. -->
<HqStreamBackgroundHost handy={viewport.isMobile} />

<!-- Renders CameraTile + ScreenShareTile per open LiveKit video on top
     of its StreamGrid anchor (docked) or as a corner window (navigation
     away). Same mechanism as HqStreamBackgroundHost. -->
<LiveKitBackgroundHost handy={viewport.isMobile} />

<!-- Hält den Watch-Party-Player über Navigation hinweg am Leben: angedockt im
     Voice-Grid, beim Weg-Navigieren als festes Eck-Fenster (Ton+Bild laufen
     weiter, kein Neuladen). -->
<WatchBackgroundHost handy={viewport.isMobile} />
