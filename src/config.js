import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* .env optional */ }

const env = process.env;
const file = (p) => (p ? path.resolve(ROOT, p) : null);

export const config = {
  port: Number(env.PORT || 3000),
  baseUrl: (env.BASE_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/$/, ''),
  secret: env.SECRET || 'dev-secret-change-me',
  staffPin: env.STAFF_PIN || '1234',
  adminPin: env.ADMIN_PIN || '987654',
  goal: Number(env.STAMP_GOAL || 10),
  cooldownMin: Number(env.STAMP_COOLDOWN_MIN ?? 5),
  dbPath: file(env.DB_PATH || 'data/loyalty.db'),
  brand: {
    name: "BaBa's",
    tagline: 'Südländische Spezialitäten',
    color: '#c8101a',
    dark: '#7d0a10',
  },
  // Belohnungen: bei diesem Stempelstand entsteht ein Gutschein.
  rewards: [
    { at: 5, label: 'Gratis Getränk oder Tee' },
    { at: Number(env.STAMP_GOAL || 10), label: 'Gratis Hauptgericht' },
  ],
  birthdayReward: 'Geburtstagsgeschenk (Dessert oder Getränk)',
  apple: {
    passTypeId: env.APPLE_PASS_TYPE_ID,
    teamId: env.APPLE_TEAM_ID,
    wwdr: file(env.APPLE_WWDR),
    signerCert: file(env.APPLE_SIGNER_CERT),
    signerKey: file(env.APPLE_SIGNER_KEY),
    passphrase: env.APPLE_SIGNER_KEY_PASSPHRASE || undefined,
  },
  google: {
    issuerId: env.GOOGLE_ISSUER_ID,
    serviceAccountFile: file(env.GOOGLE_SERVICE_ACCOUNT_FILE),
    // Alternative zur Datei (z. B. auf Suga): ganzer JSON-Inhalt, roh oder base64-kodiert
    serviceAccountJson: env.GOOGLE_SERVICE_ACCOUNT_JSON || null,
  },
};

export const appleEnabled = !!(
  config.apple.passTypeId && config.apple.teamId &&
  [config.apple.wwdr, config.apple.signerCert, config.apple.signerKey].every((f) => f && fs.existsSync(f))
);
export const googleEnabled = !!(
  config.google.issuerId && (config.google.serviceAccountJson ||
    (config.google.serviceAccountFile && fs.existsSync(config.google.serviceAccountFile)))
);
