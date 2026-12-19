import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
export const db = new DatabaseSync(config.dbPath);

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT,
  birthday TEXT,               -- YYYY-MM-DD
  stamps INTEGER NOT NULL DEFAULT 0,
  total_stamps INTEGER NOT NULL DEFAULT 0,
  consent_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  last_stamp_at INTEGER,
  updated_at INTEGER NOT NULL,
  birthday_year INTEGER        -- letztes Jahr mit Geburtstagsgeschenk
);

CREATE TABLE IF NOT EXISTS rewards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  earned_at INTEGER NOT NULL,
  redeemed_at INTEGER
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL,
  type TEXT NOT NULL,          -- join | stamp | redeem
  at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS apple_devices (
  device_id TEXT NOT NULL,
  push_token TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  PRIMARY KEY (device_id, customer_id)
);
`);

// Migration: Passwort-Hash für die Kunden-Anmeldung (ältere Karten haben keins)
if (!db.prepare('PRAGMA table_info(customers)').all().some((c) => c.name === 'password_hash')) {
  db.exec('ALTER TABLE customers ADD COLUMN password_hash TEXT');
}

if (!db.prepare('PRAGMA table_info(customers)').all().some((c) => c.name === 'email')) {
  db.exec('ALTER TABLE customers ADD COLUMN email TEXT');
}

// Passwort-Reset per E-Mail-Code + eindeutige Handynummer
db.exec(`
CREATE TABLE IF NOT EXISTS reset_codes (
  customer_id TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
`);
try {
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone) WHERE phone IS NOT NULL');
} catch (e) {
  console.warn('[db] Eindeutiger Telefon-Index nicht angelegt (doppelte Alt-Daten?):', e.message);
}

// Web-Push (Benachrichtigungen aufs Handy, nur mit Einwilligung) + einfache Einstellungen (z. B. VAPID-Schlüssel)
db.exec(`
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_customer ON push_subs(customer_id);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

export const newId =() => crypto.randomBytes(9).toString('base64url');
