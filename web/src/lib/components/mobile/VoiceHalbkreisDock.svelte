<!--
  VoiceHalbkreisDock — schwebender, frei verschiebbarer Sprachkanal-Kreis für
  alle Handys (Android + iOS), solange man außerhalb des offenen Sprachkanals
  unterwegs ist. Im offenen Sprachkanal bleibt die gewohnte untere Leiste
  (`VoiceControlBar`). Desktop rendert diese Komponente nie (`layoutLage`).

  Ausklapp-Menü (4 Knöpfe): Mikrofon, Taub, Zurück zum Kanal (Server-Icon) und
  Auflegen. Öffnet automatisch nach oben, wenn der Kreis nahe am unteren
  Bildschirmrand liegt, damit kein Knopf hinter dem Home-Balken verschwindet.
-->
<script lang="ts">
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import { m } from '$lib/paraglide/messages.js';
  import MicIcon from '@lucide/svelte/icons/mic';
  import MicOffIcon from '@lucide/svelte/icons/mic-off';
  import ShieldIcon from '@lucide/svelte/icons/shield';
  import HeadphonesIcon from '@lucide/svelte/icons/headphones';
  import HeadphoneOffIcon from '@lucide/svelte/icons/headphone-off';
  import PhoneOffIcon from '@lucide/svelte/icons/phone-off';
  import Volume2Icon from '@lucide/svelte/icons/volume-2';
  import { voice } from '$lib/voice/livekit.svelte';
  import { guilds } from '$lib/stores/guilds.svelte';
  import { serverGuilds } from '$lib/stores/serverGuilds.svelte';
  import { serversStore } from '$lib/api/servers.svelte';
  import { activeServer } from '$lib/stores/active-server.svelte';
  import { voicePresence } from '$lib/stores/voicePresence.svelte';
  import { currentServerUserId } from '$lib/stores/currentServerUser';
  import { guildIconSrc } from '$lib/guildIcon';
  import { haptikTicken } from '$lib/platform/haptik';
  import {
    klemmenKreisPos,
    menueRichtung,
    standardKreisPos,
    type KreisGrenzen
  } from './voiceKreisLage';

  const POS_KEY = 'pulse.voiceKreisPos';
  const MOVE_TOLERANZ = 8;

  let offen = $state(false);
  /** Freie Position in px (linke obere Ecke des Kreises, in Safe-Areas geklemmt). */
  let posX = $state<number | null>(null);
  let posY = $state<number | null>(null);
  let ziehen = $state(false);
  let richtung = $state<'unten' | 'oben'>('unten');

  let drueckt = false;
  let startX = 0;
  let startY = 0;
  let offsetX = 0;
  let offsetY = 0;
  let hatGezogen = false;
  let laufenderMausAbbau: (() => void) | null = null;

  function leseCssPx(prop: string): number {
    if (typeof window === 'undefined') return 0;
    const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(prop));
    return Number.isFinite(v) && v > 0 ? v : 0;
  }

  function aktuelleGrenzen(): KreisGrenzen {
    return {
      breite: window.innerWidth || 360,
      hoehe: window.innerHeight || 720,
      safeTop: leseCssPx('--safe-top'),
      safeBottom: leseCssPx('--safe-bottom'),
      safeLeft: leseCssPx('--safe-left'),
      safeRight: leseCssPx('--safe-right')
    };
  }

  function richtungNachziehen(y: number, g: KreisGrenzen): void {
    richtung = menueRichtung(y, g);
  }

  onMount(() => {
    // iOS-Hygiene (Spiegel zu VoiceNativeAnsichtGriff): der Kreis erscheint
    // genau dann, wenn die Web-Route den aktiven Sprachkanal verlassen hat —
    // eine noch offene native Kanalansicht muss dann weichen (z. B. nach Tipp
    // auf eine Push-Mitteilung).
    if (voice.nativeAnsichtOffen) void voice.ansichtSchliessen();

    const g = aktuelleGrenzen();
    let start = standardKreisPos(g);
    try {
      const raw = localStorage.getItem(POS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
        if (
          typeof parsed.x === 'number' &&
          Number.isFinite(parsed.x) &&
          typeof parsed.y === 'number' &&
          Number.isFinite(parsed.y)
        ) {
          start = klemmenKreisPos(parsed.x, parsed.y, g);
        }
      }
    } catch {
      /* ungültigen Speicher ignorieren */
    }
    posX = start.x;
    posY = start.y;
    richtungNachziehen(start.y, g);

    const beiResize = () => {
      if (posX === null || posY === null) return;
      const neuG = aktuelleGrenzen();
      const geklemmt = klemmenKreisPos(posX, posY, neuG);
      posX = geklemmt.x;
      posY = geklemmt.y;
      richtungNachziehen(geklemmt.y, neuG);
    };
    window.addEventListener('resize', beiResize);
    return () => {
      window.removeEventListener('resize', beiResize);
      laufenderMausAbbau?.();
      laufenderMausAbbau = null;
    };
  });

  function posSpeichern() {
    if (posX === null || posY === null) return;
    try {
      localStorage.setItem(POS_KEY, JSON.stringify({ x: Math.round(posX), y: Math.round(posY) }));
    } catch {
      /* Speicher voll/gesperrt ignorieren */
    }
  }

  function startZiehen(x: number, y: number) {
    drueckt = true;
    startX = x;
    startY = y;
    offsetX = x - (posX ?? 0);
    offsetY = y - (posY ?? 0);
    hatGezogen = false;
  }

  function bewegeZiehen(x: number, y: number): boolean {
    if (!drueckt) return false;
    if (!ziehen) {
      const dx = Math.abs(x - startX);
      const dy = Math.abs(y - startY);
      if (dx <= MOVE_TOLERANZ && dy <= MOVE_TOLERANZ) return false;
      ziehen = true;
      hatGezogen = true;
      offen = false;
    }
    const g = aktuelleGrenzen();
    const geklemmt = klemmenKreisPos(x - offsetX, y - offsetY, g);
    posX = geklemmt.x;
    posY = geklemmt.y;
    richtungNachziehen(geklemmt.y, g);
    return true;
  }

  function endeZiehen() {
    if (!drueckt) return;
    drueckt = false;
    if (ziehen) {
      ziehen = false;
      posSpeichern();
    }
  }

  function onTouchStart(e: TouchEvent) {
    const t = e.touches[0];
    if (!t) return;
    startZiehen(t.clientX, t.clientY);
  }

  function onTouchMove(e: TouchEvent) {
    const t = e.touches[0];
    if (!t) return;
    if (bewegeZiehen(t.clientX, t.clientY)) {
      e.preventDefault();
    }
  }

  function onTouchEnd() {
    endeZiehen();
  }

  function onMouseDown(e: MouseEvent) {
    if (e.button !== 0) return;
    laufenderMausAbbau?.();
    startZiehen(e.clientX, e.clientY);
    const onMove = (ev: MouseEvent) => bewegeZiehen(ev.clientX, ev.clientY);
    const abbau = () => {
      endeZiehen();
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', abbau);
      if (laufenderMausAbbau === abbau) laufenderMausAbbau = null;
    };
    laufenderMausAbbau = abbau;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', abbau);
  }

  function onGriffKlick() {
    if (hatGezogen) {
      hatGezogen = false;
      return;
    }
    haptikTicken();
    if (!offen && posY !== null) richtungNachziehen(posY, aktuelleGrenzen());
    offen = !offen;
  }

  function zumKanal() {
    haptikTicken();
    offen = false;
    const cid = voice.channelId;
    if (!cid) return;
    const gid = guilds.guildIdForChannel(cid);
    if (gid) void goto(`/app/guilds/${gid}/channels/${cid}`);
    // Auf iOS lebt der Kanal-Video-Stream in der nativen Ansicht — beim
    // Zurückkehren aus dem Kreis auch diese wieder öffnen, falls sie zu war.
    if (voice.nativ && !voice.nativeAnsichtOffen) void voice.ansichtOeffnen();
  }

  function auflegen() {
    haptikTicken();
    offen = false;
    void voice.disconnect({ reason: 'user' });
  }

  let aktuellerServer = $derived.by(() => {
    const cid = voice.channelId;
    if (!cid) return null;
    const gid = guilds.guildIdForChannel(cid);
    if (!gid) return null;
    const guild = guilds.byId[gid] ?? serverGuilds.findGuild(gid) ?? null;
    if (!guild) return null;
    const sid = serverGuilds.serverIdForGuild(gid);
    const serverHostname =
      (sid ? serversStore.find(sid)?.hostname : undefined) ??
      activeServer.current?.hostname ??
      null;
    return { guild, serverHostname };
  });

  let serverBildUrl = $derived(
    aktuellerServer?.guild.icon_url
      ? guildIconSrc(aktuellerServer.guild.icon_url, aktuellerServer.serverHostname)
      : null
  );

  const selfContext = $derived.by(() => {
    const cid = voice.channelId;
    const uid = currentServerUserId();
    return cid && uid ? { cid, uid } : null;
  });

  let selfForceMuted = $derived(
    selfContext ? voicePresence.isForceMuted(selfContext.cid, selfContext.uid) : false
  );
  let selfForceDeafened = $derived(
    selfContext ? voicePresence.isForceDeafened(selfContext.cid, selfContext.uid) : false
  );

  let stummOderTaub = $derived(!voice.micEnabled || selfForceMuted || voice.deafened);
  const btnCls = 'size-12 rounded-full shadow-md';
  const iconCls = 'size-5';
</script>

{#if offen}
  <button
    type="button"
    class="fixed inset-0 z-[35] bg-black/20"
    aria-label={m.voice_bar_label()}
    onclick={() => (offen = false)}
  ></button>
{/if}

<div
  class="fixed z-[36] flex flex-col items-center"
  style={posX !== null && posY !== null
    ? `left: ${posX}px; top: ${posY}px;`
    : 'right: 12px; top: 58%;'}
  data-testid="voice-control-bar"
>
  <!-- Verschiebbarer runder Sprachkanal-Kreis -->
  <button
    type="button"
    class="border-border relative flex size-16 touch-none select-none items-center justify-center rounded-full border shadow-xl backdrop-blur-md transition-transform {stummOderTaub
      ? 'bg-destructive/95 text-destructive-foreground'
      : 'bg-bg-input/95 text-text-bright'} {ziehen ? 'scale-110 ring-2 ring-primary' : 'active:scale-95'}"
    ontouchstart={onTouchStart}
    ontouchmove={onTouchMove}
    ontouchend={onTouchEnd}
    ontouchcancel={onTouchEnd}
    onmousedown={onMouseDown}
    oncontextmenu={(e) => e.preventDefault()}
    onclick={onGriffKlick}
    aria-label={voice.channelName ?? m.voice_bar_label()}
    data-testid="voice-halbkreis-griff"
  >
    <span
      class="border-bg-input absolute right-1 top-1 size-3.5 rounded-full border-2 {voice.connecting
        ? 'bg-warning'
        : 'bg-success'}"
      aria-hidden="true"
    ></span>
    {#if voice.deafened}
      <HeadphoneOffIcon class="size-7" />
    {:else if !voice.micEnabled || selfForceMuted}
      <MicOffIcon class="size-7" />
    {:else}
      <Volume2Icon class="size-7" />
    {/if}
  </button>

  <!-- Aktions-Liste: öffnet je nach Lage des Kreises nach unten oder oben,
       ohne dass der Kreis selbst springt. -->
  {#if offen}
    <div
      class="border-border bg-bg-input/95 absolute left-1/2 flex -translate-x-1/2 flex-col gap-2 rounded-2xl border p-2 shadow-2xl backdrop-blur-md {richtung ===
      'oben'
        ? 'bottom-full mb-2'
        : 'top-full mt-2'}"
      data-testid="voice-halbkreis-liste"
      data-richtung={richtung}
    >
      <Button
        variant={voice.micEnabled && !selfForceMuted ? 'secondary' : 'destructive'}
        size="icon-sm"
        class="{btnCls} relative"
        onclick={() => {
          haptikTicken();
          voice.toggleMic();
        }}
        disabled={selfForceMuted}
        data-testid="voice-mic-toggle"
        aria-label={selfForceMuted
          ? m.voice_bar_force_muted()
          : voice.micEnabled
            ? m.voice_bar_mic_mute()
            : m.voice_bar_mic_unmute()}
      >
        {#if voice.micEnabled && !selfForceMuted}
          <MicIcon class={iconCls} />
        {:else}
          <MicOffIcon class={iconCls} />
        {/if}
        {#if selfForceMuted}
          <ShieldIcon
            class="stroke-bg-input absolute right-0.5 bottom-0.5 size-3 fill-amber-400 stroke-[2.5]"
            aria-hidden="true"
          />
        {/if}
      </Button>

      <Button
        variant={voice.deafened ? 'destructive' : 'secondary'}
        size="icon-sm"
        class="{btnCls} relative"
        onclick={() => {
          haptikTicken();
          voice.toggleDeafen();
        }}
        disabled={selfForceDeafened}
        data-testid="voice-deafen-toggle"
        aria-label={selfForceDeafened
          ? m.voice_bar_force_deafened()
          : voice.deafened
            ? m.voice_bar_undeafen()
            : m.voice_bar_deafen()}
      >
        {#if voice.deafened}
          <HeadphoneOffIcon class={iconCls} />
        {:else}
          <HeadphonesIcon class={iconCls} />
        {/if}
        {#if selfForceDeafened}
          <ShieldIcon
            class="stroke-bg-input absolute right-0.5 bottom-0.5 size-3 fill-amber-400 stroke-[2.5]"
            aria-hidden="true"
          />
        {/if}
      </Button>

      <Button
        variant="secondary"
        size="icon-sm"
        class="{btnCls} overflow-hidden p-0"
        onclick={zumKanal}
        data-testid="voice-back-to-channel"
        aria-label={aktuellerServer?.guild.name ?? voice.channelName ?? m.voice_bar_label()}
      >
        {#if serverBildUrl}
          <img src={serverBildUrl} alt="" class="size-full rounded-full object-cover" />
        {:else if aktuellerServer?.guild.name}
          <span class="text-base font-bold uppercase">
            {aktuellerServer.guild.name.slice(0, 1)}
          </span>
        {:else}
          <Volume2Icon class={iconCls} />
        {/if}
      </Button>

      <Button
        variant="destructive"
        size="icon-sm"
        class={btnCls}
        onclick={auflegen}
        data-testid="voice-disconnect"
        aria-label={m.voice_bar_leave()}
      >
        <PhoneOffIcon class={iconCls} />
      </Button>
    </div>
  {/if}
</div>
