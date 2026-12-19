// Google Wallet: "Zu Google Wallet hinzufügen"-Link (signiertes JWT) + Updates per REST.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { GoogleAuth } from 'google-auth-library';
import { config, googleEnabled } from './config.js';
import { cardView } from './loyalty.js';

const API = 'https://walletobjects.googleapis.com/walletobjects/v1';
const g = config.google;
const classId = () => `${g.issuerId}.babas_loyalty`;
const objectId = (id) => `${g.issuerId}.${id.replace(/[^\w.-]/g, '_')}`;

let sa, auth;
function init() {
  if (!sa) {
    let raw = g.serviceAccountJson ? g.serviceAccountJson.trim() : fs.readFileSync(g.serviceAccountFile, 'utf8');
    if (!raw.startsWith('{')) raw = Buffer.from(raw, 'base64').toString('utf8');
    sa = JSON.parse(raw);
    auth = new GoogleAuth({ credentials: sa, scopes: ['https://www.googleapis.com/auth/wallet_object.issuer'] });
  }
}

const logo = () => ({ sourceUri: { uri: `${config.baseUrl}/logo.png` }, contentDescription: { defaultValue: { language: 'de', value: config.brand.name } } });

function classBody() {
  return {
    id: classId(),
    issuerName: config.brand.name,
    programName: `${config.brand.name} Treuekarte`,
    programLogo: logo(),
    hexBackgroundColor: config.brand.color,
    reviewStatus: 'UNDER_REVIEW',
    countryCode: 'DE',
    multipleDevicesAndHoldersAllowedStatus: 'ONE_USER_ALL_DEVICES',
  };
}

function objectBody(card) {
  return {
    id: objectId(card.id),
    classId: classId(),
    state: 'ACTIVE',
    accountId: card.id,
    accountName: card.name,
    loyaltyPoints: { label: 'Stempel', balance: { string: `${card.stamps} / ${card.goal}` } },
    secondaryLoyaltyPoints: { label: 'Gutscheine', balance: { int: card.rewards.length } },
    barcode: { type: 'QR_CODE', value: card.id, alternateText: card.name },
    ...(config.shops.length ? { locations: config.shops } : {}),
    textModulesData: [
      { id: 'how', header: "So funktioniert's", body: `Karte bei jeder Bestellung zeigen. Nach ${card.goal} Stempeln gratis essen.` },
      ...(card.rewards.length ? [{ id: 'open', header: 'Offene Gutscheine', body: card.rewards.map((r) => r.label).join(', ') }] : []),
    ],
  };
}

async function api(method, url, body) {
  init();
  const client = await auth.getClient();
  return client.request({ url: `${API}${url}`, method, data: body, validateStatus: () => true });
}

// Beim Start einmal die Karten-Klasse anlegen (falls nicht vorhanden).
export async function ensureClass() {
  if (!googleEnabled) return;
  try {
    const r = await api('GET', `/loyaltyClass/${classId()}`);
    if (r.status === 404) {
      const c = await api('POST', '/loyaltyClass', classBody());
      console.log('[google] Klasse angelegt:', c.status);
    }
  } catch (e) { console.error('[google] Klasse:', e.message); }
}

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
export function saveUrl(customerId) {
  if (!googleEnabled) throw new Error('Google Wallet ist nicht konfiguriert.');
  init();
  const card = cardView(customerId);
  if (!card) return null;
  const head = b64({ alg: 'RS256', typ: 'JWT' });
  const body = b64({
    iss: sa.client_email, aud: 'google', typ: 'savetowallet', iat: Math.floor(Date.now() / 1000),
    origins: [config.baseUrl],
    payload: { loyaltyObjects: [objectBody(card)] },
  });
  const sig = crypto.createSign('RSA-SHA256').update(`${head}.${body}`).sign(sa.private_key).toString('base64url');
  return `https://pay.google.com/gp/v/save/${head}.${body}.${sig}`;
}

// Nach jedem Stempel: bestehende Karte auf dem Handy aktualisieren.
export async function updateObject(customerId) {
  if (!googleEnabled) return;
  const card = cardView(customerId);
  if (!card) return;
  try {
    const body = objectBody(card);
    const r = await api('PATCH', `/loyaltyObject/${body.id}`, {
      loyaltyPoints: body.loyaltyPoints,
      secondaryLoyaltyPoints: body.secondaryLoyaltyPoints,
      textModulesData: body.textModulesData,
      ...(body.locations ? { locations: body.locations } : {}),
    });
    if (r.status === 200) {
      await api('POST', `/loyaltyObject/${body.id}/addMessage`, {
        message: { header: "BaBa's", body: `Stempel: ${card.stamps} / ${card.goal}`, messageType: 'TEXT_AND_NOTIFY' },
      });
    } else if (r.status !== 404) console.error('[google] PATCH', r.status);
  } catch (e) { console.error('[google]', e.message); }
}
