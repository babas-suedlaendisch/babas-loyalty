// Apple Wallet: .pkpass erzeugen, Web-Service für Updates, Push über APNs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import http2 from 'node:http2';
import { PKPass } from 'passkit-generator';
import { config, ROOT, appleEnabled } from './config.js';
import { db } from './db.js';
import { cardView } from './loyalty.js';

const a = config.apple;

export const authTokenFor = (serial) =>
  crypto.createHmac('sha256', config.secret).update('apple:' + serial).digest('hex').slice(0, 32);

const stampBar = (n, goal) => '●'.repeat(n) + '○'.repeat(Math.max(goal - n, 0));

export async function buildPass(customerId) {
  if (!appleEnabled) throw new Error('Apple Wallet ist nicht konfiguriert.');
  const card = cardView(customerId);
  if (!card) return null;

  const pass = await PKPass.from(
    {
      model: path.join(ROOT, 'pass-model', 'babas.pass'),
      certificates: {
        wwdr: fs.readFileSync(a.wwdr),
        signerCert: fs.readFileSync(a.signerCert),
        signerKey: fs.readFileSync(a.signerKey),
        signerKeyPassphrase: a.passphrase,
      },
    },
    {
      serialNumber: card.id,
      passTypeIdentifier: a.passTypeId,
      teamIdentifier: a.teamId,
      organizationName: config.brand.name,
      description: `${config.brand.name} Treuekarte`,
      logoText: config.brand.name,
      backgroundColor: 'rgb(200, 16, 26)',
      foregroundColor: 'rgb(255, 255, 255)',
      labelColor: 'rgb(255, 224, 224)',
      webServiceURL: `${config.baseUrl}/apple`,
      authenticationToken: authTokenFor(card.id),
    },
  );

  pass.setBarcodes({ message: card.id, format: 'PKBarcodeFormatQR', messageEncoding: 'iso-8859-1', altText: card.name });

  const open = card.rewards.length;
  pass.headerFields.push({ key: 'rewards', label: 'GUTSCHEINE', value: open, changeMessage: 'Du hast jetzt %@ Gutschein(e) bei BaBa\'s 🎁' });
  pass.primaryFields.push({
    key: 'stamps', label: 'STEMPEL', value: `${card.stamps} / ${card.goal}`,
    changeMessage: 'Neuer Stempel bei BaBa\'s! Stand: %@',
  });
  pass.secondaryFields.push({ key: 'bar', label: 'FORTSCHRITT', value: stampBar(card.stamps, card.goal) });
  pass.auxiliaryFields.push({ key: 'name', label: 'KUNDE', value: card.name });
  pass.backFields.push(
    { key: 'how', label: 'So funktioniert\'s', value: `Zeige diese Karte bei jeder Bestellung. Nach ${card.goal} Stempeln isst du gratis.` },
    ...card.rewardSteps.map((r, i) => ({ key: 'step' + i, label: `Bei ${r.at} Stempeln`, value: r.label })),
    { key: 'open', label: 'Offene Gutscheine', value: card.rewards.map((r) => r.label).join('\n') || 'Keine' },
  );
  return pass.getAsBuffer();
}

// ---- Web-Service (Apple ruft diese Routen auf) ----
const sel = {
  reg: db.prepare('INSERT OR REPLACE INTO apple_devices (device_id, push_token, customer_id) VALUES (?, ?, ?)'),
  unreg: db.prepare('DELETE FROM apple_devices WHERE device_id = ? AND customer_id = ?'),
  updated: db.prepare(`SELECT c.id, c.updated_at FROM apple_devices d JOIN customers c ON c.id = d.customer_id
                       WHERE d.device_id = ? AND c.updated_at > ?`),
  tokens: db.prepare('SELECT push_token FROM apple_devices WHERE customer_id = ?'),
  customer: db.prepare('SELECT updated_at FROM customers WHERE id = ?'),
};

export function appleRouter(express) {
  const r = express.Router();
  r.use(express.json());

  const authed = (req, res, next) => {
    const serial = req.params.serial;
    if (serial && req.get('Authorization') !== `ApplePass ${authTokenFor(serial)}`) return res.sendStatus(401);
    next();
  };

  r.post('/v1/devices/:deviceId/registrations/:passTypeId/:serial', authed, (req, res) => {
    const pushToken = req.body?.pushToken;
    if (!pushToken) return res.sendStatus(400);
    sel.reg.run(req.params.deviceId, pushToken, req.params.serial);
    res.sendStatus(201);
  });
  r.delete('/v1/devices/:deviceId/registrations/:passTypeId/:serial', authed, (req, res) => {
    sel.unreg.run(req.params.deviceId, req.params.serial);
    res.sendStatus(200);
  });
  r.get('/v1/devices/:deviceId/registrations/:passTypeId', (req, res) => {
    const since = Number(req.query.passesUpdatedSince || 0);
    const rows = sel.updated.all(req.params.deviceId, since);
    if (!rows.length) return res.sendStatus(204);
    res.json({ serialNumbers: rows.map((x) => x.id), lastUpdated: String(Math.max(...rows.map((x) => x.updated_at))) });
  });
  r.get('/v1/passes/:passTypeId/:serial', authed, async (req, res) => {
    try {
      const buf = await buildPass(req.params.serial);
      if (!buf) return res.sendStatus(404);
      res.set({ 'Content-Type': 'application/vnd.apple.pkpass', 'Last-Modified': new Date().toUTCString() }).send(buf);
    } catch (e) { console.error('[apple]', e.message); res.sendStatus(500); }
  });
  r.post('/v1/log', (req, res) => { console.log('[apple-log]', JSON.stringify(req.body)); res.sendStatus(200); });
  return r;
}

// ---- Push: leere Nachricht an APNs -> iPhone holt die neue Karte ----
export function pushUpdate(customerId) {
  if (!appleEnabled) return;
  const tokens = sel.tokens.all(customerId).map((x) => x.push_token);
  if (!tokens.length) return;
  let client;
  try {
    client = http2.connect('https://api.push.apple.com', {
      cert: fs.readFileSync(a.signerCert),
      key: fs.readFileSync(a.signerKey),
      passphrase: a.passphrase,
    });
  } catch (e) { return console.error('[apns]', e.message); }
  client.on('error', (e) => console.error('[apns]', e.message));
  let pending = tokens.length;
  const done = () => { if (--pending === 0) client.close(); };
  for (const t of tokens) {
    const req = client.request({ ':method': 'POST', ':path': `/3/device/${t}`, 'apns-topic': a.passTypeId, 'apns-push-type': 'background' });
    req.on('response', (h) => { if (h[':status'] !== 200) console.error('[apns] status', h[':status']); });
    req.on('close', done);
    req.on('error', done);
    req.end('{}');
  }
}
