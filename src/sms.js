// SMS-Versand (Twilio). Ohne Zugangsdaten ist SMS aus und "Passwort vergessen" meldet das ehrlich.
const sid = process.env.TWILIO_ACCOUNT_SID;
const token = process.env.TWILIO_AUTH_TOKEN;
const from = process.env.TWILIO_FROM; // Absendernummer oder Name, z. B. +4915..., oder "BaBas"
const service = process.env.TWILIO_MESSAGING_SERVICE_SID; // alternativ zu FROM

export const smsEnabled = !!(sid && token && (from || service));

export async function sendSms(to, body) {
  if (!smsEnabled) throw new Error('SMS nicht konfiguriert');
  const form = new URLSearchParams({ To: to, Body: body });
  if (service) form.set('MessagingServiceSid', service); else form.set('From', from);
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form,
  });
  if (!r.ok) throw new Error(`SMS-Fehler ${r.status}: ${(await r.text()).slice(0, 200)}`);
}
