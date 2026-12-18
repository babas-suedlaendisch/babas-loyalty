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
  setPassword: db.prepare('UPDATE customers SET password_hash = ? WHERE id = ?'),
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

export function createCustomer({ name, birthday, password }) {
  name = clean(name, 60);
  if (name.length < 2) throw new LoyaltyError('BAD_NAME', 'Bitte gib deinen Namen ein.');
  password = String(password ?? '');
  if (password.length < 4 || password.length > 100) throw new LoyaltyError('BAD_PASSWORD', 'Bitte wähle ein Passwort mit mindestens 4 Zeichen.');
  birthday = /^\d{4}-\d{2}-\d{2}$/.test(birthday || '') ? birthday : null;
  const id = newId();
  const now = Date.now();
  q.insertCustomer.run(id, name, null, birthday, now, now, now);
  q.setPassword.run(hashPw(password), id);
  q.insertEvent.run(id, 'join', now);
  return q.byId.get(id);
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
