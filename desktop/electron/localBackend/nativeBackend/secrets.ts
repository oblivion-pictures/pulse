/**
 * Idempotente Secret-Generierung für das native Backend.
 * Portiert 1:1 von infra/self-host/s6/etc/s6-overlay/scripts/03-init-secrets.sh
 * (mit Garage-GK-Schlüsselformat — weed übernimmt die S3-Creds unverändert).
 *
 * Abweichung zum Image: openssl gibt es auf Windows nicht verlässlich →
 * RSA/Ed25519-Keypairs via node:crypto. gleiche PEM-Formate.
 * Regel: jede Datei wird nur geschrieben, wenn sie noch nicht existiert.
 * Niemals Secret-Werte loggen.
 */

import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import type { NativeSecrets } from './types.ts';

/** Wie das Image (03-init-secrets.sh): Ordner 0700, Geheimnisse 0600 — hier
 *  liegen JWT-Privatkey, LiveKit- und S3-Secrets. Wird auch am Bestand gesetzt,
 *  der vor dem 2026-12-28 mit dem Standardmodus entstand (Sicherheits-Scan).
 *  Öffentliche Schlüssel sind kein Geheimnis: 0644.
 *  Windows kennt keine Dateimodi; dort wirkt es nicht, schadet aber nicht. */
const ORDNER_MODUS = 0o700;
const GEHEIMNIS_MODUS = 0o600;
const OEFFENTLICHER_SCHLUESSEL_MODUS = 0o644;

function setzeModus(pfad: string, modus: number): void {
  try {
    chmodSync(pfad, modus);
  } catch {
    /* best-effort: frisch Geschriebenes trägt den Modus schon (einzig der
     * öffentliche Schlüssel bliebe unter umask 077 ohne chmod bei 0600), und
     * an altem Bestand darf der Start nicht scheitern */
  }
}

/** 32 Bytes → 64 Hex-Zeichen (entspricht Python secrets.token_hex(32)). */
function genHex(): string {
  return randomBytes(32).toString('hex');
}

/** 32 Bytes → URL-safe Base64 ohne Padding (entspricht token_urlsafe(32)). */
function genUrlSafe(): string {
  return randomBytes(32).toString('base64url');
}

function writeIfMissing(filePath: string, value: string): void {
  if (!existsSync(filePath)) {
    writeFileSync(filePath, value, { encoding: 'utf8', mode: GEHEIMNIS_MODUS });
  }
  setzeModus(filePath, GEHEIMNIS_MODUS);
}

function readOrCreate(filePath: string, generate: () => string): string {
  writeIfMissing(filePath, generate());
  return readFileSync(filePath, 'utf8');
}

function ensureKeypair(
  secretsDir: string,
  privName: string,
  pubName: string,
  alg: 'rsa' | 'ed25519',
): void {
  const privPath = join(secretsDir, privName);
  if (existsSync(privPath)) {
    setzeModus(privPath, GEHEIMNIS_MODUS);
    return;
  }
  // generateKeyPairSync-Overloads verlangen getrennte Aufrufe je Algorithmus.
  const pair = alg === 'rsa'
    ? generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      })
    : generateKeyPairSync('ed25519', {
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      });
  writeFileSync(privPath, pair.privateKey, { encoding: 'utf8', mode: GEHEIMNIS_MODUS });
  const pubPath = join(secretsDir, pubName);
  writeFileSync(pubPath, pair.publicKey, { encoding: 'utf8' });
  // `mode` beim Schreiben unterliegt der umask — unter 077 wäre der öffentliche
  // Schlüssel sonst 0600 statt 0644.
  setzeModus(pubPath, OEFFENTLICHER_SCHLUESSEL_MODUS);
}

export function ensureNativeSecrets(secretsDir: string): NativeSecrets {
  mkdirSync(secretsDir, { recursive: true, mode: ORDNER_MODUS });
  setzeModus(secretsDir, ORDNER_MODUS);

  const postgresPassword = readOrCreate(join(secretsDir, 'postgres.password'), genHex);
  const garnetPassword = readOrCreate(join(secretsDir, 'garnet.password'), genHex);
  // Wie 03-init-secrets.sh (mediamtx_api.password, token_urlsafe).
  const mediamtxApiPassword = readOrCreate(join(secretsDir, 'mediamtx_api.password'), genUrlSafe);
  const internalServiceToken = readOrCreate(join(secretsDir, 'internal_service.token'), genUrlSafe);
  const certChallengeSecret = readOrCreate(join(secretsDir, 'cert_challenge.secret'), genUrlSafe);
  // Garage/weed-Key-IDs MÜSSEN "GK" + 24 Hex-Zeichen sein (03-init-secrets.sh:
  // andere Formate werden beim Import abgelehnt — 2026-09-22, Prod wie Self-Host).
  const minioUser = readOrCreate(
    join(secretsDir, 'minio.user'),
    () => `GK${randomBytes(12).toString('hex')}`,
  );
  const minioPassword = readOrCreate(join(secretsDir, 'minio.password'), genHex);
  // LiveKit-Key-Format wie im Image: pulse-selfhost-<8 hex>
  const livekitApiKey = readOrCreate(
    join(secretsDir, 'livekit.key'),
    () => `pulse-selfhost-${randomBytes(4).toString('hex')}`,
  );
  const livekitApiSecret = readOrCreate(join(secretsDir, 'livekit.secret'), genHex);

  ensureKeypair(secretsDir, 'jwt_private.pem', 'jwt_public.pem', 'rsa');
  ensureKeypair(secretsDir, 'session-token-signing.pem', 'session-token-signing.pub.pem', 'ed25519');

  return {
    postgresPassword,
    garnetPassword,
    mediamtxApiPassword,
    internalServiceToken,
    certChallengeSecret,
    minioUser,
    minioPassword,
    jwtPrivateKeyPath: join(secretsDir, 'jwt_private.pem'),
    jwtPublicKeyPath: join(secretsDir, 'jwt_public.pem'),
    // SESSION_SIGNING_KEY_FILE zeigt im Image auf session_signing.pem (LAZY vom
    // chat-gateway erzeugt, anderer Name als das Ed25519-Paar oben) — Verbatim.
    sessionSigningKeyPath: join(secretsDir, 'session_signing.pem'),
    livekitApiKey,
    livekitApiSecret,
  };
}
