import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import QRCode from 'qrcode';
import { config, ROOT, appleEnabled, googleEnabled } from './config.js';
import { db } from './db.js';
import { mailEnabled, sendMail } from './mail.js';
import { createCustomer, findByLogin, startReset, finishReset, cardView, addStamp, redeemReward, deleteCustomer, onCustomerChange, LoyaltyError } from './loyalty.js';
import { buildPass, appleRouter, pushUpdate } from './apple.js';
import { saveUrl, updateObject, ensureClass } from './google.js';
import { publicKey, subscribe, unsubscribe, sendToAll, subscriberCount } from './push.js';

const app = express();
app.disable('x-powered-by');
// Suga: Besucher -> Edge -> Ingress -> App. Das Log zeigte 2 X-Forwarded-For-Einträge, also 2 vertrauenswürdige Hops,
// sonst sähe die Begrenzung (Rate-Limit) nur die Edge-IP und alle Besucher teilten sich ein Kontingent.
app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 2));
// Sicherheits-Header (Seiten nutzen Inline-Skripte/Styles, daher 'unsafe-inline'; alles andere nur von der eigenen Domain)
const CSP = [
  "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:", "connect-src 'self'", "media-src 'self' blob:", "worker-src 'self'", "manifest-src 'self'", "object-src 'none'",
  "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
    'Content-Security-Policy': CSP,
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  if (req.path.startsWith('/api/') || req.path.startsWith('/c/')) res.set('Cache-Control', 'no-store');
  next();
});

// Gesundheitscheck für Suga/Monitoring (ohne Daten)
app.get('/healthz', (req, res) => {
  try { db.prepare('SELECT 1').get(); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); }
});

// Karten auf Handys nach jeder Änderung aktualisieren.
onCustomerChange((id) => { pushUpdate(id); updateObject(id); });

// ---------- kleine Helfer ----------
const sign = (v) => crypto.createHmac('sha256', config.secret).update(v).digest('base64url');
const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(/;\s*/).filter(Boolean).map((c) => { const i = c.indexOf('='); return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))]; }));
function sessionRole(req) {
  const [role, exp, sig] = (cookies(req).s || '').split('.');
  if (!role || !sig || Number(exp) < Date.now()) return null;
  const ok = sig.length === sign(`${role}.${exp}`).length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(sign(`${role}.${exp}`)));
  return ok ? role : null;
}
const need = (...roles) => (req, res, next) => (roles.includes(sessionRole(req)) ? next() : res.status(401).json({ error: 'Bitte anmelden.' }));

// Einmalige Diagnose: kommt hinter dem Proxy die echte Besucher-IP an? (nur Anzahl Hops, keine IPs im Log)
let proxyLogged = false;
app.use((req, res, next) => {
  if (!proxyLogged && req.headers['x-forwarded-for']) {
    proxyLogged = true;
    console.log(`[proxy] X-Forwarded-For hat ${String(req.headers['x-forwarded-for']).split(',').length} Eintrag/Einträge, trust proxy = ${app.get('trust proxy')}`);
  }
  next();
});

const hits = new Map();
setInterval(() => { // alte Einträge wegräumen (Speicher klein halten)
  const now = Date.now();
  for (const [k, arr] of hits) if (!arr.length || now - arr[arr.length - 1] > 3600e3) hits.delete(k);
}, 600e3).unref();
const limit = (key, max, ms) => (req, res, next) => {
  const k = `${key}:${req.ip}`, now = Date.now();
  const arr = (hits.get(k) || []).filter((t) => now - t < ms);
  if (arr.length >= max) return res.status(429).json({ error: 'Zu viele Versuche. Bitte später erneut.' });
  arr.push(now); hits.set(k, arr); next();
};

const wrap = (fn) => (req, res) => {
  try { fn(req, res); } catch (e) {
    if (e instanceof LoyaltyError) return res.status(e.code === 'NOT_FOUND' ? 404 : 409).json({ error: e.message, code: e.code });
    console.error(e); res.status(500).json({ error: 'Serverfehler' });
  }
};

// ---------- Apple Web-Service (JSON-Body nur dort) ----------
app.use('/apple', appleRouter(express));
app.use('/api', limit('api', 300, 60e3)); // Grundschutz gegen Dauerfeuer
app.use(express.json({ limit: '10kb' }));

// ---------- Kunden ----------
app.post('/api/join', limit('join', 20, 3600e3), wrap((req, res) => {
  if (!req.body?.consent) return res.status(400).json({ error: 'Bitte stimme der Datenverarbeitung zu.' });
  const c = createCustomer(req.body);
  res.json({ id: c.id });
}));

// Passwort vergessen: Schritt 1 - Code per E-Mail senden (antwortet immer gleich, damit man Nummern nicht ausprobieren kann)
app.post('/api/forgot', limit('forgot', 5, 3600e3), async (req, res) => {
  if (!mailEnabled) return res.status(503).json({ error: 'Die E-Mail-Funktion ist noch nicht eingerichtet. Bitte sprich uns im Restaurant an.' });
  try {
    const r = startReset(req.body?.phone);
    if (r) {
      await sendMail(r.email, `Dein BaBa's Code: ${r.code}`,
        `Hallo,\n\ndein Code zum Zurücksetzen des Passworts lautet: ${r.code}\n\nEr ist 10 Minuten gültig. Wenn du ihn nicht angefordert hast, ignoriere diese E-Mail.\n\nBaBa's – Südländische Spezialitäten`);
    }
    res.json({ ok: true });
  } catch (e) { console.error('[forgot]', e.message); res.status(500).json({ error: 'E-Mail konnte nicht gesendet werden. Bitte versuche es sp\u00e4ter erneut.' }); }
});

// Schritt 2 - Code pr\u00fcfen und neues Passwort setzen
app.post('/api/reset', limit('reset', 15, 3600e3), wrap((req, res) => {
  const c = finishReset(req.body?.phone, req.body?.code, req.body?.password);
  res.json({ id: c.id });
}));

app.post('/api/customer-login', limit('clogin', 10, 600e3), wrap((req, res) => {
  const c = findByLogin(req.body?.name, req.body?.password);
  if (!c) return res.status(401).json({ error: 'Vorname oder Passwort falsch.' });
  res.json({ id: c.id });
}));

app.get('/api/card/:id', wrap((req, res) => {
  const card = cardView(req.params.id);
  if (!card) return res.status(404).json({ error: 'Karte nicht gefunden.' });
  res.json({ ...card, wallet: { apple: appleEnabled, google: googleEnabled } });
}));

// Benachrichtigungen (Web-Push): Kunde stimmt auf seiner Karte ausdrücklich zu und kann jederzeit abbestellen
app.get('/api/push/key', (req, res) => res.json({ key: publicKey() }));
app.post('/api/push/subscribe', limit('psub', 30, 3600e3), (req, res) => {
  const ok = subscribe(String(req.body?.id || ''), req.body?.subscription);
  res.status(ok ? 200 : 400).json(ok ? { ok: true } : { error: 'Anmeldung nicht möglich.' });
});
app.post('/api/push/unsubscribe', limit('punsub', 30, 3600e3), (req, res) => { unsubscribe(req.body?.endpoint); res.json({ ok: true }); });

app.get('/qr/:id.svg', async (req, res) => {
  const svg = await QRCode.toString(req.params.id, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  res.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(svg);
});

app.get('/wallet/apple/:id', async (req, res) => {
  if (!appleEnabled) return res.status(503).send('Apple Wallet ist noch nicht eingerichtet.');
  try {
    const buf = await buildPass(req.params.id);
    if (!buf) return res.sendStatus(404);
    res.set({ 'Content-Type': 'application/vnd.apple.pkpass', 'Content-Disposition': 'attachment; filename="babas.pkpass"' }).send(buf);
  } catch (e) { console.error('[apple]', e); res.sendStatus(500); }
});

app.get('/wallet/google/:id', (req, res) => {
  if (!googleEnabled) return res.status(503).send('Google Wallet ist noch nicht eingerichtet.');
  try {
    const url = saveUrl(req.params.id);
    url ? res.redirect(url) : res.sendStatus(404);
  } catch (e) { console.error('[google]', e); res.sendStatus(500); }
});

// ---------- Anmeldung Team / Chef ----------
app.post('/api/login', limit('login', 10, 600e3), (req, res) => {
  const { pin, role } = req.body || {};
  const want = role === 'admin' ? config.adminPin : config.staffPin;
  // Groß-/Kleinschreibung egal (Handy-Tastaturen schreiben oft automatisch groß)
  const ok = typeof pin === 'string' && pin.trim().length === want.length &&
    crypto.timingSafeEqual(Buffer.from(pin.trim().toLowerCase()), Buffer.from(want.toLowerCase()));
  if (!ok) return res.status(401).json({ error: 'Falsche PIN.' });
  const r = role === 'admin' ? 'admin' : 'staff';
  const exp = Date.now() + 12 * 3600e3;
  const secure = req.secure ? '; Secure' : '';
  res.set('Set-Cookie', `s=${r}.${exp}.${sign(`${r}.${exp}`)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${12 * 3600}${secure}`);
  res.json({ role: r });
});
app.post('/api/logout', (req, res) => { res.set('Set-Cookie', 's=; Path=/; Max-Age=0'); res.json({ ok: true }); });
app.get('/api/me', (req, res) => res.json({ role: sessionRole(req) }));

// ---------- Kasse (Team + Chef) ----------
app.get('/api/staff/card/:id', need('staff'), wrap((req, res) => {
  const card = cardView(req.params.id);
  if (!card) return res.status(404).json({ error: 'Karte nicht gefunden.' });
  res.json(card);
}));
app.post('/api/staff/stamp', need('staff'), wrap((req, res) => {
  res.json(addStamp(String(req.body?.id), { force: sessionRole(req) === 'admin' && !!req.body?.force }));
}));
app.post('/api/staff/redeem', need('staff'), wrap((req, res) => {
  res.json({ card: redeemReward(req.body?.rewardId) });
}));

// ---------- Dashboard (nur Chef) ----------
app.get('/api/admin/stats', need('admin'), (req, res) => {
  const day = Date.now() - 86400e3, week = Date.now() - 7 * 86400e3, month = Date.now() - 30 * 86400e3;
  const one = (sql, ...p) => db.prepare(sql).get(...p).n;
  res.json({
    customers: one('SELECT COUNT(*) n FROM customers'),
    newWeek: one('SELECT COUNT(*) n FROM customers WHERE created_at > ?', week),
    stampsToday: one("SELECT COUNT(*) n FROM events WHERE type='stamp' AND at > ?", day),
    stampsWeek: one("SELECT COUNT(*) n FROM events WHERE type='stamp' AND at > ?", week),
    redeemedMonth: one("SELECT COUNT(*) n FROM events WHERE type='redeem' AND at > ?", month),
    openRewards: one('SELECT COUNT(*) n FROM rewards WHERE redeemed_at IS NULL'),
    returning: one('SELECT COUNT(*) n FROM customers WHERE total_stamps >= 2'),
    inactive30: one('SELECT COUNT(*) n FROM customers WHERE total_stamps > 0 AND last_stamp_at < ?', month),
    appleDevices: one('SELECT COUNT(*) n FROM apple_devices'),
    pushSubs: subscriberCount(),
    top: db.prepare('SELECT name, total_stamps FROM customers ORDER BY total_stamps DESC LIMIT 5').all(),
  });
});
app.get('/api/admin/customers', need('admin'), (req, res) => {
  const s = `%${String(req.query.q || '').trim()}%`;
  res.json(db.prepare(`SELECT id, name, phone, birthday, stamps, total_stamps, created_at, last_stamp_at
                       FROM customers WHERE name LIKE ? OR phone LIKE ? ORDER BY created_at DESC LIMIT 200`).all(s, s));
});
app.get('/api/admin/export.csv', need('admin'), (req, res) => {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = db.prepare('SELECT name, phone, birthday, stamps, total_stamps, created_at, last_stamp_at FROM customers ORDER BY created_at').all();
  const csv = ['Name,Telefon,Geburtstag,Stempel,Stempel gesamt,Angemeldet,Letzter Besuch',
    ...rows.map((r) => [r.name, r.phone, r.birthday, r.stamps, r.total_stamps, new Date(r.created_at).toISOString(), r.last_stamp_at ? new Date(r.last_stamp_at).toISOString() : ''].map(esc).join(','))].join('\n');
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="kunden.csv"' }).send('\ufeff' + csv);
});
// Komplette Datenbank-Sicherung zum Herunterladen (nur Chef)
app.get('/api/admin/backup', need('admin'), (req, res) => {
  const tmp = path.join(os.tmpdir(), `babas-backup-${Date.now()}.db`);
  try {
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    res.download(tmp, `babas-backup-${new Date().toISOString().slice(0, 10)}.db`, () => fs.rm(tmp, { force: true }, () => {}));
  } catch (e) { console.error('[backup]', e.message); res.status(500).json({ error: 'Sicherung fehlgeschlagen.' }); }
});
// Nachricht an alle Kunden, die Benachrichtigungen erlaubt haben (nur Chef)
app.post('/api/admin/push', need('admin'), limit('apush', 10, 3600e3), async (req, res) => {
  const title = String(req.body?.title || "BaBa's").trim().slice(0, 60);
  const body = String(req.body?.body || '').trim().slice(0, 200);
  if (!body) return res.status(400).json({ error: 'Bitte einen Text eingeben.' });
  try { res.json(await sendToAll({ title, body })); } catch (e) { console.error('[push]', e.message); res.status(500).json({ error: 'Senden fehlgeschlagen.' }); }
});
app.delete('/api/admin/customer/:id', need('admin'), (req, res) => { deleteCustomer(req.params.id); res.json({ ok: true }); });

// ---------- Suchmaschinen ----------
app.get('/robots.txt', (req, res) => res.type('text/plain').send(
  `User-agent: *\nAllow: /\nDisallow: /staff\nDisallow: /admin\nDisallow: /api/\nDisallow: /c/\nDisallow: /apple/\n\nSitemap: ${config.baseUrl}/sitemap.xml\n`));
app.get('/sitemap.xml', (req, res) => res.type('application/xml').send(
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${config.baseUrl}/</loc><priority>1.0</priority></url>\n  <url><loc>${config.baseUrl}/datenschutz.html</loc><priority>0.3</priority></url>\n</urlset>\n`));

// ---------- Seiten ----------
const page = (f) => (req, res) => res.sendFile(path.join(ROOT, 'public', f));
app.get('/c/:id', page('card.html'));
app.get('/staff', page('staff.html'));
app.get('/admin', page('admin.html'));
app.use(express.static(path.join(ROOT, 'public'), {
  extensions: ['html'],
  setHeaders: (res, file) => res.set('Cache-Control', /\.(png|svg|ico)$/.test(file) ? 'public, max-age=86400' : 'no-cache'),
}));

// Fehler (z. B. kaputtes JSON) nie mit Details nach außen geben
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') return res.status(400).json({ error: 'Ungültige Anfrage.' });
  console.error('[error]', err?.message || err);
  res.status(500).json({ error: 'Serverfehler' });
});

// Tägliche Sicherung auf dem Volume (7 Tage), damit ein Fehler/Irrtum nicht alles kostet
const backupDir = path.join(path.dirname(config.dbPath), 'backups');
function dailyBackup() {
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    const f = path.join(backupDir, `loyalty-${new Date().toISOString().slice(0, 10)}.db`);
    if (!fs.existsSync(f)) db.exec(`VACUUM INTO '${f.replace(/'/g, "''")}'`);
    for (const old of fs.readdirSync(backupDir).filter((n) => n.startsWith('loyalty-')).sort().slice(0, -7)) fs.rmSync(path.join(backupDir, old), { force: true });
  } catch (e) { console.error('[backup]', e.message); }
}
dailyBackup();
setInterval(dailyBackup, 6 * 3600e3).unref();

const server = app.listen(config.port, () => {
  console.log(`BaBa's Treuekarte läuft auf ${config.baseUrl}  (Port ${config.port})`);
  console.log(`  Apple Wallet : ${appleEnabled ? 'aktiv' : 'nicht konfiguriert'}`);
  console.log(`  Google Wallet: ${googleEnabled ? 'aktiv' : 'nicht konfiguriert'}`);
  if (config.secret === 'dev-secret-change-me') console.warn('  ⚠ SECRET nicht gesetzt – bitte in den Variablen setzen!');
  if (config.staffPin === '1234' || config.adminPin === '987654') console.warn('  ⚠ Standard-PIN aktiv – bitte STAFF_PIN/ADMIN_PIN setzen!');
  if (config.staffPin.toLowerCase() === config.adminPin.toLowerCase()) console.warn('  ⚠ STAFF_PIN und ADMIN_PIN sind gleich!');
  ensureClass();
});

// Sauber beenden bei Neustart/Deploy (Suga sendet SIGTERM): laufende Anfragen fertig, DB schließen
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    console.log(`${sig}: fahre herunter …`);
    server.close(() => { try { db.close(); } catch { /* ignore */ } process.exit(0); });
    setTimeout(() => process.exit(0), 8000).unref();
  });
}
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e?.message || e));
