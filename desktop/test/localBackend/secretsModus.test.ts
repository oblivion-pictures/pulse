// Dateimodi der Geheimnisse des nativen Backends (Sicherheits-Scan 2026-12-28) —
// wie das Image: Ordner 0700, Geheimnisse 0600. Nur auf Systemen mit Dateimodi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ensureNativeSecrets } from '../../electron/localBackend/nativeBackend/secrets.ts';

const OHNE_MODI = process.platform === 'win32';
const TMP = mkdtempSync(join(tmpdir(), 'pulse-secrets-'));
process.on('exit', () => { try { rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } });

function modus(pfad: string): number {
  return statSync(pfad).mode & 0o777;
}

const GEHEIMNISSE = [
  'postgres.password', 'garnet.password', 'mediamtx_api.password', 'internal_service.token',
  'cert_challenge.secret', 'minio.user', 'minio.password', 'livekit.key', 'livekit.secret',
  'jwt_private.pem', 'session-token-signing.pem',
];

test('Geheimnisse entstehen nur für den Besitzer lesbar', { skip: OHNE_MODI }, () => {
  const dir = join(TMP, 'frisch');
  ensureNativeSecrets(dir);
  assert.equal(modus(dir), 0o700, 'Ordner');
  for (const name of GEHEIMNISSE) {
    assert.equal(modus(join(dir, name)), 0o600, name);
  }
  // Öffentliche Schlüssel dürfen lesbar bleiben — im Image 0644.
  assert.equal(modus(join(dir, 'jwt_public.pem')), 0o644);
});

test('Bestand mit altem Standardmodus wird nachgezogen, der Inhalt bleibt', { skip: OHNE_MODI }, () => {
  const dir = join(TMP, 'alt');
  mkdirSync(dir, { mode: 0o755 });
  const alt = join(dir, 'postgres.password');
  writeFileSync(alt, 'bestehend', { mode: 0o644 });
  const s = ensureNativeSecrets(dir);
  assert.equal(s.postgresPassword, 'bestehend');
  assert.equal(readFileSync(alt, 'utf8'), 'bestehend');
  assert.equal(modus(alt), 0o600);
  assert.equal(modus(dir), 0o700);
});
