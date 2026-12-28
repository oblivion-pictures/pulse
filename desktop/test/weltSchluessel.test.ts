// Welt-Kennungen (Multi-Account der Server-App) — Sicherheits-Scan 2026-12-28:
// Die Cloud-Konto-ID steht wörtlich in Container-, Volume- und Verzeichnisnamen.
// Beide Setter nehmen nur `u` + Ziffern (bis 20 Stellen) oder `null` (Legacy-Welt).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { setzeContainerWelt, containerName, datenVolume, istKontoId } from '../electron/localBackend/containerWelt.ts';

const UNERLAUBT = ['', 'u', 'u0x2f', 'u../x', 'u1-u2', 'u 1', 'u1 ', 'u' + '1'.repeat(21), '1', 'n1', 'uａ'];

test('istKontoId: nur Ziffern, 1 bis 20 Stellen', () => {
  for (const gut of ['1', '42', '9'.repeat(20)]) assert.ok(istKontoId(gut), gut);
  for (const schlecht of ['', '1a', '../1', ' 1', '1 1', '١٢٣']) {
    assert.ok(!istKontoId(schlecht), schlecht);
  }
});

test('setzeContainerWelt: Legacy-Welt und geprüfte Kennung, sonst Fehler', () => {
  setzeContainerWelt(null);
  assert.equal(containerName(), 'pulse-host');
  assert.equal(datenVolume(), 'pulse-host-data');
  setzeContainerWelt('u123');
  assert.equal(containerName(), 'pulse-host-u123');
  assert.equal(datenVolume(), 'pulse-host-data-u123');
  for (const wert of UNERLAUBT) {
    assert.throws(() => setzeContainerWelt(wert), /unerlaubte Welt-Kennung/, JSON.stringify(wert));
    assert.equal(containerName(), 'pulse-host-u123', 'Stand bleibt beim letzten gültigen');
  }
  setzeContainerWelt(null);
});

test('setzeNativeWelt: dieselbe Prüfung wie der Container-Weg', async () => {
  const { setzeNativeWelt } = await import('../electron/localBackend/nativeBackend/nativeBackendManager.ts');
  setzeNativeWelt(null);
  setzeNativeWelt('u7');
  for (const wert of UNERLAUBT) {
    assert.throws(() => setzeNativeWelt(wert), /unerlaubte Welt-Kennung/, JSON.stringify(wert));
  }
  setzeNativeWelt(null);
});
