import { test } from 'node:test';
import assert from 'node:assert/strict';

import { RemoteEingabe } from '../electron/remoteInputHost.ts';
import { MAX_FRAMES_PRO_NACHRICHT } from '../electron/remoteInput.ts';

const MAX_SLOTS = 99;

/** Mitschreibender Sidecar-Ersatz: haelt jeden Ruf fest und antwortet wie der
 *  echte (`{ok:true}` filtert `SidecarManager.call` bereits heraus). */
function stubRuf(antwort: Record<string, unknown> = { state: 'live', processed: 1 }) {
  const rufe: { slot: number; op: string; params?: unknown }[] = [];
  const ruf = async (slot: number, op: string, params?: unknown) => {
    rufe.push({ slot, op, params });
    return antwort;
  };
  return { rufe, ruf };
}

/**
 * Host mit Sidecar-Ersatz. Seit dem Sicherheits-Scan 2026-12-28 nimmt `frames`
 * nur noch die Sitzung an, der der Hauptprozess zugestimmt hat — die Tests,
 * die das Einspielen selbst pruefen, stimmen vorher zu; die, die die
 * Zustimmung pruefen, stehen unten und tun es nicht.
 */
function host(belegt?: (slot: number) => boolean) {
  const { rufe, ruf } = stubRuf();
  return { r: new RemoteEingabe(ruf, MAX_SLOTS, belegt), rufe };
}

test('Frames gehen an den Sidecar des gemeinten Platzes, Huelle unveraendert', async () => {
  const { r, rufe } = host();
  r.zustimmen('sit-a');
  const res = await r.frames(1, 'sit-a', ['AAI=', 'AwAB']);
  assert.equal(res.ok, true);
  assert.equal(res.state, 'live');
  assert.deepEqual(rufe, [
    {
      slot: 1,
      op: 'remote_input',
      params: { slot: 1, session_id: 'sit-a', host_active: false, frames: ['AAI=', 'AwAB'] },
    },
  ]);
});

test('der fremde Vorrang wird an den Sidecar durchgereicht', async () => {
  // Die Wache des Vorrangs sitzt je Sidecar-PROZESS, und ein Prozess sieht die
  // anderen nicht. Nur der Renderer kennt alle Plaetze — ginge das Flag hier
  // verloren, koennte ein Steuernder auf einen Platz ausweichen, dessen Wache
  // noch gar nicht steht (Bughunt 2026-08-14).
  const { r, rufe } = host();
  r.zustimmen('sit-a');
  await r.frames(1, 'sit-a', ['AAI='], true);
  assert.deepEqual(rufe, [
    {
      slot: 1,
      op: 'remote_input',
      params: { slot: 1, session_id: 'sit-a', host_active: true, frames: ['AAI='] },
    },
  ]);
});

test('ein Platz ausserhalb der Schranke verwirft still und beendet die Sitzung NICHT', async () => {
  // Wire-Spec v2: „Unbekannt" schliesst ausserhalb des Bereichs ein. Bei
  // ok:false liesse der Renderer die Sitzung fallen — ein `slot: 999` genuegte
  // dann, um eine laufende Fernsteuerung abzuwuergen.
  const { r, rufe } = host();
  r.zustimmen('sit-a');
  for (const draussen of [-1, MAX_SLOTS, 999]) {
    const res = await r.frames(draussen, 'sit-a', ['AAI=']);
    assert.equal(res.ok, true, `Platz ${draussen} darf die Sitzung nicht beenden`);
    assert.equal(res.state, 'unknown_slot');
  }
  assert.deepEqual(rufe, [], 'kein einziger Sidecar wurde angefasst');
  assert.deepEqual(r.offen(), [], 'und keiner wurde gemerkt — auch nicht Platz 0');
});

test('ein Platz, der keine ganze Zahl ist, bleibt ein Protokollfehler', async () => {
  // Der kann aus keinem Rennen stammen, nur aus einer missgeformten Nachricht.
  const { r, rufe } = host();
  r.zustimmen('sit-a');
  for (const kaputt of [1.5, '0', null, undefined, NaN]) {
    const res = await r.frames(kaputt, 'sit-a', ['AAI=']);
    assert.equal(res.ok, false, `Platz ${String(kaputt)} haette abgewiesen werden muessen`);
    assert.equal(res.error, 'slot ungueltig');
  }
  assert.deepEqual(rufe, []);
});

test('ein Platz ohne laufenden Sidecar startet keinen — er gilt als unbekannt', async () => {
  // Sonst waeren 99 Nachrichten mit verschiedenen Plaetzen 99 Prozesse: `ruf`
  // spawnt lazy, und der frische Sidecar antwortete nur `unknown_slot`.
  const { r, rufe } = host((slot) => slot === 1);
  r.zustimmen('sit-a');
  const res = await r.frames(3, 'sit-a', ['AAI=']);
  assert.equal(res.ok, true);
  assert.equal(res.state, 'unknown_slot');
  assert.deepEqual(rufe, []);
  assert.equal((await r.frames(1, 'sit-a', ['AAI='])).ok, true, 'der belegte Platz geht durch');
  assert.equal(rufe.length, 1);
});

test('auch beim Verwerfen wird die vorige Sitzung freigegeben', async () => {
  // Sonst bliebe beim vorigen Gegenueber eine Taste gedrueckt, nur weil die
  // erste Nachricht der neuen Sitzung einen Platz nannte, den es nicht gibt.
  const { r, rufe } = host();
  r.zustimmen('sit-a');
  await r.frames(0, 'sit-a', ['x']);
  rufe.length = 0;
  r.zustimmen('sit-b');
  const res = await r.frames(MAX_SLOTS + 5, 'sit-b', ['y']);
  assert.equal(res.state, 'unknown_slot');
  assert.deepEqual(
    rufe.map((c) => ({ slot: c.slot, op: c.op })),
    [{ slot: 0, op: 'remote_input_end' }],
  );
  assert.deepEqual(r.offen(), [], 'die neue Sitzung hat noch keinen Platz');
  assert.equal(r.sitzung, 'sit-b');
});

test('ohne session_id oder brauchbare Frames geht nichts hinaus', async () => {
  const { r, rufe } = host();
  r.zustimmen('sit-a');
  assert.equal((await r.frames(0, '', ['AAI='])).ok, false, 'leere session_id');
  assert.equal((await r.frames(0, 7, ['AAI='])).ok, false, 'session_id als Zahl');
  assert.equal((await r.frames(0, 'sit-a', [])).ok, false, 'leere Liste');
  assert.equal((await r.frames(0, 'sit-a', 'AAI=')).ok, false, 'Frames als Text');
  assert.equal((await r.frames(0, 'sit-a', ['AAI=', 42])).ok, false, 'Zahl in der Liste');
  assert.equal(
    (await r.frames(0, 'sit-a', Array.from({ length: MAX_FRAMES_PRO_NACHRICHT + 1 }, () => 'x')))
      .ok,
    false,
    'ueber der Wire-Grenze',
  );
  assert.deepEqual(rufe, []);
});

test('genau 32 Frames gehen noch durch — die Grenze ist einschliesslich', async () => {
  const { r, rufe } = host();
  r.zustimmen('sit-a');
  const frames = Array.from({ length: MAX_FRAMES_PRO_NACHRICHT }, (_, i) => `f${i}`);
  assert.equal((await r.frames(0, 'sit-a', frames)).ok, true);
  assert.equal(rufe.length, 1);
});

test('beenden ohne vorherige Frames fasst keinen Sidecar an — sonst startete es einen', async () => {
  const { r, rufe } = host();
  const res = await r.beenden();
  assert.equal(res.ok, true);
  assert.deepEqual(rufe, []);
});

test('beenden startet keinen Sidecar fuer einen Platz, dessen Prozess weg ist', async () => {
  // Windows-Respawn-Modell: der Stream endet, der Sidecar-Prozess stirbt —
  // beendet der Host DANACH die Fernsteuerung, darf das Beenden keinen
  // frischen Prozess starten, nur um ihm `released: 0` zu entlocken
  // (Bughunt R2). Dieselbe Zurueckhaltung, die `frames` laengst uebt.
  const laufend = new Set([0, 2]);
  const { r, rufe } = host((slot) => laufend.has(slot));
  r.zustimmen('sit-a');
  await r.frames(0, 'sit-a', ['x']);
  await r.frames(2, 'sit-a', ['y']);
  laufend.delete(0); // Platz 0: Stream (und Prozess) sind inzwischen weg
  rufe.length = 0;
  const res = await r.beenden();
  assert.equal(res.ok, true);
  assert.deepEqual(
    rufe.map((c) => ({ slot: c.slot, op: c.op })),
    [{ slot: 2, op: 'remote_input_end' }],
    'nur der noch laufende Platz wird angefasst',
  );
  assert.deepEqual(r.offen(), [], 'aufgeraeumt ist trotzdem alles');
});

test('beenden trifft JEDEN Platz, der Frames gesehen hat', async () => {
  const { r, rufe } = host();
  r.zustimmen('sit-a');
  await r.frames(0, 'sit-a', ['x']);
  await r.frames(2, 'sit-a', ['y']);
  await r.frames(0, 'sit-a', ['z']);
  assert.deepEqual(r.offen(), [0, 2]);
  rufe.length = 0;
  await r.beenden();
  assert.deepEqual(
    rufe.map((c) => ({ slot: c.slot, op: c.op })),
    [
      { slot: 0, op: 'remote_input_end' },
      { slot: 2, op: 'remote_input_end' },
    ],
  );
  assert.deepEqual(r.offen(), [], 'danach ist nichts mehr offen');
  assert.equal(r.sitzung, null);
});

test('beenden ist idempotent', async () => {
  const { r, rufe } = host();
  r.zustimmen('sit-a');
  await r.frames(0, 'sit-a', ['x']);
  rufe.length = 0;
  await r.beenden();
  await r.beenden();
  assert.equal(rufe.length, 1, 'der zweite Ruf ist folgenlos');
});

test('ein Platz, der beim Freigeben zickt, haelt die anderen nicht auf', async () => {
  const rufe: { slot: number; op: string }[] = [];
  const ruf = async (slot: number, op: string) => {
    rufe.push({ slot, op });
    if (op === 'remote_input_end' && slot === 0) throw new Error('sidecar tot');
    return {};
  };
  const r = new RemoteEingabe(ruf, MAX_SLOTS);
  r.zustimmen('sit-a');
  await r.frames(0, 'sit-a', ['x']);
  await r.frames(1, 'sit-a', ['y']);
  rufe.length = 0;
  const res = await r.beenden();
  assert.equal(res.ok, false, 'der Fehlschlag wird gemeldet');
  assert.deepEqual(
    rufe.map((c) => c.slot),
    [0, 1],
    'Platz 1 wurde trotzdem freigegeben',
  );
});

test('Sitzungswechsel gibt die Plaetze der alten Sitzung vorher frei', async () => {
  const { r, rufe } = host();
  r.zustimmen('sit-a');
  await r.frames(0, 'sit-a', ['x']);
  await r.frames(2, 'sit-a', ['y']);
  rufe.length = 0;
  r.zustimmen('sit-b');
  await r.frames(2, 'sit-b', ['z']);
  assert.deepEqual(rufe, [
    { slot: 0, op: 'remote_input_end', params: undefined },
    { slot: 2, op: 'remote_input_end', params: undefined },
    {
      slot: 2,
      op: 'remote_input',
      params: { slot: 2, session_id: 'sit-b', host_active: false, frames: ['z'] },
    },
  ]);
  assert.deepEqual(r.offen(), [2], 'die neue Sitzung faengt bei ihrem Platz an');
  assert.equal(r.sitzung, 'sit-b');
});

test('dieselbe Sitzung loest keine Freigabe aus', async () => {
  const { r, rufe } = host();
  r.zustimmen('sit-a');
  await r.frames(0, 'sit-a', ['x']);
  await r.frames(0, 'sit-a', ['y']);
  assert.equal(
    rufe.filter((c) => c.op === 'remote_input_end').length,
    0,
  );
});

test('ein toter Sidecar wird als {ok:false} gemeldet, nicht geworfen', async () => {
  const r = new RemoteEingabe(async () => {
    throw new Error('sidecar exited (code 1)');
  }, MAX_SLOTS);
  r.zustimmen('sit-a');
  const res = await r.frames(0, 'sit-a', ['x']);
  assert.equal(res.ok, false);
  assert.match(String(res.error), /exited/);
  // Der Platz bleibt gemerkt: der Sidecar KANN Frames gesehen haben, bevor er
  // starb — beim Ende trotzdem freigeben zu wollen ist die sichere Seite.
  assert.deepEqual(r.offen(), [0]);
});

// ── Die Zustimmung des Hauptprozesses (Sicherheits-Scan 2026-12-28) ─────────

test('ohne Zustimmung erreicht kein Frame den Sidecar', async () => {
  // Der Renderer nennt eine Sitzung — die Zustimmung beschafft er nicht mehr.
  // Sonst uebernahm ein kompromittierter Renderer Maus und Tastatur, ohne dass
  // jemand ja sagte.
  const { r, rufe } = host();
  const res = await r.frames(0, 'sit-a', ['AAI=']);
  assert.equal(res.ok, false);
  assert.equal(res.error, 'keine zustimmung');
  assert.deepEqual(rufe, [], 'kein Sidecar wurde angefasst');
  assert.deepEqual(r.offen(), [], 'kein Platz gemerkt');
  assert.equal(r.sitzung, null, 'die Sitzung wurde nicht einmal uebernommen');
});

test('die Zustimmung gilt fuer genau EINE Sitzung', async () => {
  const { r, rufe } = host();
  r.zustimmen('sit-a');
  assert.equal((await r.frames(0, 'sit-a', ['x'])).ok, true);
  assert.equal((await r.frames(0, 'sit-a-anders', ['y'])).ok, false, 'fast dieselbe Kennung');
  assert.equal((await r.frames(0, 'sit-b', ['y'])).ok, false, 'eine andere');
  assert.equal(rufe.length, 1, 'nur der erste Frame ging hinaus');
});

test('eine unzustimmte Sitzung wuergt die laufende nicht ab', async () => {
  // Das Anbieten einer fremden Sitzung darf weder die genehmigte beenden (ein
  // `remote_input_end` mitten im Spiel) noch als ihre Nachfolgerin gemerkt
  // werden — beides waere selbst ein Angriff auf eine genehmigte Sitzung.
  const { r, rufe } = host();
  r.zustimmen('sit-a');
  await r.frames(0, 'sit-a', ['x']);
  rufe.length = 0;
  assert.equal((await r.frames(1, 'sit-b', ['y'])).ok, false);
  assert.equal((await r.frames(MAX_SLOTS + 5, 'sit-b', ['y'])).ok, false);
  assert.deepEqual(rufe, [], 'kein Ende, kein Start');
  assert.deepEqual(r.offen(), [0], 'die alte Sitzung haelt ihren Platz');
  assert.equal(r.sitzung, 'sit-a');
  assert.equal((await r.frames(0, 'sit-a', ['z'])).ok, true, 'und nimmt weiter Frames');
});

test('eine neue Zustimmung ersetzt die alte', async () => {
  // Hoechstens eine laufende Host-Sitzung (Gateway-Gate 4054) — keine Zustimmung
  // darf ueber die naechste hinaus weitergelten.
  const { r } = host();
  r.zustimmen('sit-a');
  r.zustimmen('sit-b');
  assert.equal((await r.frames(0, 'sit-a', ['x'])).ok, false);
  assert.equal((await r.frames(0, 'sit-b', ['x'])).ok, true);
});

test('beenden vergisst die Zustimmung', async () => {
  // `beenden` sitzt an JEDEM Sitzungsende und am Neuladen des Renderers —
  // bliebe die Zustimmung stehen, spaete sie ueber die Sitzung hinaus.
  const { r } = host();
  r.zustimmen('sit-a');
  await r.frames(0, 'sit-a', ['x']);
  await r.beenden();
  assert.equal(r.zustimmungOffen(), false);
  assert.equal((await r.frames(0, 'sit-a', ['y'])).ok, false);
});

test('eine Zustimmung ohne Frames zaehlt als offen', async () => {
  // Fuer das Aufraeumen: die Platz-Buchfuehrung ist noch leer, die Zustimmung
  // muesste beim Neuladen des Renderers trotzdem weg.
  const { r } = host();
  assert.equal(r.zustimmungOffen(), false);
  r.zustimmen('sit-a');
  assert.equal(r.zustimmungOffen(), true, 'noch ohne Frame');
  await r.frames(0, 'sit-a', ['x']);
  assert.equal(r.zustimmungOffen(), true, 'mit Frame ist sie es weiterhin');
  await r.beenden();
  assert.equal(r.zustimmungOffen(), false);
});
