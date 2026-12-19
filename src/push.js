// Web-Push: Benachrichtigungen aufs Handy (Android, Desktop, iPhone ab iOS 16.4 als Home-Bildschirm-App).
// Die VAPID-Schlüssel werden beim ersten Start automatisch erzeugt und in der Datenbank (Volume) gespeichert.
import webpush from 'web-push';
import { db } from './db.js';
import { config } from './config.js';

const getSetting = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value;
const setSetting = (k, v) => db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);

function loadKeys() {
  let pub = getSetting('vapid_public'), priv = getSetting('vapid_private');
  if (!pub || !priv) {
    ({ publicKey: pub, privateKey: priv } = webpush.generateVAPIDKeys());
    setSetting('vapid_public', pub); setSetting('vapid_private', priv);
    console.log('[push] VAPID-Schlüssel erzeugt');
  }
  return { pub, priv };
}
const keys = loadKeys();
webpush.setVapidDetails(config.baseUrl.startsWith('https://') ? config.baseUrl : 'mailto:info@example.com', keys.pub, keys.priv);

export const publicKey = () => keys.pub;
export const subscriberCount = () => db.prepare('SELECT COUNT(DISTINCT customer_id) n FROM push_subs').get().n;

export function subscribe(customerId, sub) {
  const endpoint = sub?.endpoint, p256dh = sub?.keys?.p256dh, auth = sub?.keys?.auth;
  const ok = (v, max) => typeof v === 'string' && v.length > 8 && v.length <= max;
  if (!ok(endpoint, 1000) || !endpoint.startsWith('https://') || !ok(p256dh, 200) || !ok(auth, 100)) return false;
  if (!db.prepare('SELECT 1 FROM customers WHERE id = ?').get(customerId)) return false;
  db.prepare(`INSERT INTO push_subs(endpoint, customer_id, p256dh, auth, created_at) VALUES(?,?,?,?,?)
              ON CONFLICT(endpoint) DO UPDATE SET customer_id = excluded.customer_id, p256dh = excluded.p256dh, auth = excluded.auth`)
    .run(endpoint, customerId, p256dh, auth, Date.now());
  return true;
}
export const unsubscribe = (endpoint) => db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(String(endpoint || ''));

// Nachricht an alle angemeldeten Handys (Chef). Ungültige Abos werden entfernt.
export async function sendToAll({ title, body }) {
  const subs = db.prepare('SELECT endpoint, customer_id, p256dh, auth FROM push_subs').all();
  let sent = 0, failed = 0, removed = 0;
  const work = subs.slice();
  const worker = async () => {
    for (let s = work.pop(); s; s = work.pop()) {
      const payload = JSON.stringify({ title, body, url: `/c/${s.customer_id}` });
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 6 * 3600, urgency: 'normal' });
        sent++;
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) { unsubscribe(s.endpoint); removed++; } else { failed++; console.error('[push]', e.statusCode || e.message); }
      }
    }
  };
  await Promise.all(Array.from({ length: 5 }, worker));
  return { total: subs.length, sent, failed, removed };
}
