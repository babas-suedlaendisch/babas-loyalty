// E-Mail-Versand über Brevo (kostenloser Tarif, Absender-Adresse reicht – keine eigene Domain nötig).
// Ohne Zugangsdaten ist E-Mail aus und "Passwort vergessen" meldet das ehrlich.
const key = process.env.BREVO_API_KEY;
const from = process.env.MAIL_FROM;                       // verifizierte Absender-Adresse bei Brevo
const fromName = process.env.MAIL_FROM_NAME || "BaBa's";

export const mailEnabled = !!(key && from);

export async function sendMail(to, subject, text) {
  if (!mailEnabled) throw new Error('E-Mail nicht konfiguriert');
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': key, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: { name: fromName, email: from }, to: [{ email: to }], subject, textContent: text }),
  });
  if (!r.ok) throw new Error(`Mail-Fehler ${r.status}: ${(await r.text()).slice(0, 200)}`);
}
