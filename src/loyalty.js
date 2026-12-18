import crypto from 'node:crypto';
import { db, newId } from './db.js';
import { config } from './config.js';

export class LoyaltyError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

// Wird vom Server gesetzt: aktualisiert Apple/Google-Karten nach jeder Änderung.
let changeHook = () => {};
export const onCustomerChange = (fn) => { changeHook = fn; };

const q = {
  byId: db.prepare('SELECT * FROM customers WHERE id = ?'),
  openRewards: db.prepare('SELECT id, label, earned_at FROM rewards WHERE customer_id = ? AND redeemed_at IS NULL ORDER BY id'),
  insertCustomer: db.prepare(`INSERT INTO customers (id, name, phone, birthday, consent_at, created_at, updated_at)
                              VALUES (?, ?, ?, ?, ?, ?, ?)`),
  setEmail: db.prepare('UPDATE customers SET email = ? WHERE id = ?'),
  setPassword: db.prepare('UPDATE customers SET password_hash = ? WHERE id = ?'),
  byPhone: db.prepare('SELECT * FROM customers WHERE phone = ?'),
  getReset: db.prepare('SELECT * FROM reset_codes WHERE customer_id = ?'),
  putReset: db.prepare('INSERT OR REPLACE INTO reset_codes (customer_id, code_hash, expires_at, attempts) VALUES (?, ?, ?, 0)'),
  bumpReset: db.prepare('UPDATE reset_codes SET attempts = attempts + 1 WHERE customer_id = ?'),
  delReset: db.prepare('DELETE FROM reset_codes WHERE customer_id = ?'),
  byName: db.prepare('SELECT * FROM customers WHERE lower(name) = ? AND password_hash IS NOT NULL'),
  insertReward: db.prepare('INSERT INTO rewards (customer_id, label, earned_at) VALUES (?, ?, ?)'),
  insertEvent: db.prepare('INSERT INTO events (customer_id, type, at) VALUES (?, ?, ?)'),
  updateStamps: db.prepare(`UPDATE customers SET stamps = ?, total_stamps = total_stamps + 1,
                            last_stamp_at = ?, updated_at = ? WHERE id = ?`),
  touch: db.prepare('UPDATE customers SET updated_at = ? WHERE id = ?'),
  setBirthdayYear: db.prepare('UPDATE customers SET birthday_year = ?, updated_at = ? WHERE id = ?'),
  rewardById: db.prepare('SELECT * FROM rewards WHERE id = ?'),
  redeem: db.prepare('UPDATE rewards SET redeemed_at = ? WHERE id = ? AND redeemed_at IS NULL'),
};

const clean = (s, max) => String(s ?? '').trim().slice(0, max);

const hashPw = (pw) => {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
};
const checkPw = (pw, stored) => {
  if (!stored) return false;
  const [salt, hash] = stored.split(':');
  const a = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 32), b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

// Handynummer -> +49…-Format (E.164); null wenn ungültig
export function normPhone(s) {
  let p = String(s ?? '').replace(/[\s\-/().]/g, '');
  if (p.startsWith('00')) p = '+' + p.slice(2);
  else if (p.startsWith('0')) p = '+49' + p.slice(1);
  return /^\+\d{8,15}$/.test(p) ? p : null;
}

const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 120;

export function createCustomer({ name, phone, email, birthday, password }) {
  name = clean(name, 60);
  if (name.length < 2) throw new LoyaltyError('BAD_NAME', 'Bitte gib deinen Namen ein.');
  const ph = normPhone(phone);
  if (!ph) throw new LoyaltyError('BAD_PHONE', 'Bitte gib eine gültige Handynummer ein (z. B. 0151 1234567).');
  if (q.byPhone.get(ph)) throw new LoyaltyError('PHONE_TAKEN', 'Mit dieser Handynummer gibt es schon eine Karte. Bitte melde dich an oder nutze „Passwort vergessen?“.');
  email = clean(email, 120).toLowerCase();
  if (!validEmail(email)) throw new LoyaltyError('BAD_EMAIL', 'Bitte gib eine g\u00fcltige E-Mail-Adresse ein.');
  password = String(password ?? '');
  if (password.length < 4 || password.length > 100) throw new LoyaltyError('BAD_PASSWORD', 'Bitte wähle ein Passwort mit mindestens 4 Zeichen.');
  birthday = /^\d{4}-\d{2}-\d{2}$/.test(birthday || '') ? birthday : null;
  const id = newId();
  const now = Date.now();
  q.insertCustomer.run(id, name, ph, birthday, now, now, now);
  q.setPassword.run(hashPw(password), id);
  q.setEmail.run(email, id);
  q.insertEvent.run(id, 'join', now);
  return q.byId.get(id);
}

// Passwort vergessen: 6-stelliger Code per E-Mail (10 Min gültig, max. 5 Versuche).
// Gibt {phone, code} zurück, oder null wenn es die Nummer nicht gibt.
export function startReset(phone) {
  const ph = normPhone(phone);
  const c = ph && q.byPhone.get(ph);
  if (!c || !c.email) return null;
  const code = String(crypto.randomInt(100000, 1000000));
  q.putReset.run(c.id, hashPw(code), Date.now() + 10 * 60e3);
  return { phone: ph, email: c.email, code };
}

export function finishReset(phone, code, password) {
  const ph = normPhone(phone);
  const c = ph && q.byPhone.get(ph);
  const bad = () => new LoyaltyError('BAD_CODE', 'Code falsch oder abgelaufen. Bitte fordere einen neuen an.');
  if (!c) throw bad();
  const r = q.getReset.get(c.id);
  if (!r || r.expires_at < Date.now() || r.attempts >= 5) throw bad();
  password = String(password ?? '');
  if (password.length < 4 || password.length > 100) throw new LoyaltyError('BAD_PASSWORD', 'Bitte wähle ein Passwort mit mindestens 4 Zeichen.');
  if (!checkPw(String(code ?? '').trim(), r.code_hash)) { q.bumpReset.run(c.id); throw bad(); }
  q.setPassword.run(hashPw(password), c.id);
  q.delReset.run(c.id);
  return c;
}

// Anmeldung mit Vorname + Passwort (Namen sind nicht eindeutig, das Passwort entscheidet).
export function findByLogin(name, password) {
  name = clean(name, 60).toLowerCase();
  password = String(password ?? '');
  if (!name || !password) return null;
  return q.byName.all(name).find((c) => checkPw(password, c.password_hash)) || null;
}

export const getCustomer = (id) => q.byId.get(String(id)) || null;

// Geburtstagswoche: ±3 Tage um den Geburtstag, einmal pro Jahr.
function ensureBirthdayReward(c) {
  if (!c.birthday) return c;
  const now = new Date();
  const [, m, d] = c.birthday.split('-').map(Number);
  const bday = new Date(now.getFullYear(), m - 1, d);
  const diffDays = Math.abs((now - bday) / 86400000);
  if (diffDays <= 3 && c.birthday_year !== now.getFullYear()) {
    q.insertReward.run(c.id, config.birthdayReward, Date.now());
    q.setBirthdayYear.run(now.getFullYear(), Date.now(), c.id);
    return q.byId.get(c.id);
  }
  return c;
}

export function cardView(id) {
  let c = getCustomer(id);
  if (!c) return null;
  c = ensureBirthdayReward(c);
  return {
    id: c.id,
    name: c.name,
    stamps: c.stamps,
    goal: config.goal,
    totalStamps: c.total_stamps,
    rewards: q.openRewards.all(c.id),
    rewardSteps: config.rewards,
    brand: config.brand,
  };
}

export function addStamp(id, { force = false } = {}) {
  let c = getCustomer(id);
  if (!c) throw new LoyaltyError('NOT_FOUND', 'Karte nicht gefunden.');
  const now = Date.now();
  if (!force && c.last_stamp_at && now - c.last_stamp_at < config.cooldownMin * 60000) {
    const wait = Math.ceil((config.cooldownMin * 60000 - (now - c.last_stamp_at)) / 60000);
    throw new LoyaltyError('COOLDOWN', `Es wurde gerade erst ein Stempel vergeben. Bitte in ${wait} Min. erneut versuchen.`, { wait });
  }
  c = ensureBirthdayReward(c);
  let stamps = c.stamps + 1;
  const earned = [];
  for (const r of config.rewards) {
    if (r.at === stamps) { q.insertReward.run(c.id, r.label, now); earned.push(r.label); }
  }
  if (stamps >= config.goal) stamps = 0;
  q.updateStamps.run(stamps, now, now, c.id);
  q.insertEvent.run(c.id, 'stamp', now);
  changeHook(c.id);
  return { card: cardView(c.id), earned };
}

export function redeemReward(rewardId) {
  const r = q.rewardById.get(Number(rewardId));
  if (!r) throw new LoyaltyError('NOT_FOUND', 'Gutschein nicht gefunden.');
  const now = Date.now();
  if (!q.redeem.run(now, r.id).changes) throw new LoyaltyError('USED', 'Gutschein wurde schon eingelöst.');
  q.touch.run(now, r.customer_id);
  q.insertEvent.run(r.customer_id, 'redeem', now);
  changeHook(r.customer_id);
  return cardView(r.customer_id);
}

export function deleteCustomer(id) {
  db.prepare('DELETE FROM customers WHERE id = ?').run(id);
  db.prepare('DELETE FROM events WHERE customer_id = ?').run(id);
}
