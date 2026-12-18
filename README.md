# BaBa's Treuekarte (Apple Wallet + Google Wallet)

Eigenes Stempelkarten-System: Kunden-Anmeldung per QR, Karte im Wallet, Kasse zum Scannen, Chef-Dashboard.

## Schnellstart (lokal)
```powershell
npm install
npm run assets        # Platzhalter-Bilder (später durch echtes Logo ersetzen)
copy .env.example .env   # ausfüllen
npm start
```
Seiten: `/` (Anmeldung, diesen Link als QR ins Restaurant), `/staff` (Kasse), `/admin` (Chef).
Node 22.5+ nötig (eingebautes SQLite).

## Online stellen (Pflicht für Wallet)
Wallet funktioniert nur über **HTTPS mit echter Domain**. Möglich: kleiner VPS (Hetzner ~4 €/Monat) + Caddy/nginx
oder Railway/Render/Fly.io mit persistentem Volume für `data/`. `BASE_URL` in `.env` auf die Domain setzen.
Backups: Datei `data/loyalty.db` täglich sichern.

## Apple Wallet einrichten
1. Apple Developer Program (99 $/Jahr).
2. Certificates, Identifiers → **Pass Type IDs** → neue ID, z. B. `pass.de.babas.loyalty`.
3. Zertifikat für die Pass Type ID erzeugen (CSR) → als .cer laden → nach .pem umwandeln:
   `signerCert.pem` (Zertifikat) und `signerKey.pem` (privater Schlüssel).
4. Apple **WWDR G4**-Zertifikat laden → `wwdr.pem`.
5. Alle drei nach `certs/`, Werte in `.env` (`APPLE_PASS_TYPE_ID`, `APPLE_TEAM_ID`).

## Google Wallet einrichten
1. Google Pay & Wallet Console → Issuer-Konto anlegen (kostenlos) → `GOOGLE_ISSUER_ID`.
2. Google Cloud: Projekt → **Google Wallet API** aktivieren → Service-Account → JSON-Schlüssel nach
   `certs/google-service-account.json`.
3. In der Wallet-Console den Service-Account als Benutzer des Issuers hinzufügen.
4. Anfangs im „Demo-Modus" (nur Test-Nutzer); für alle Kunden Freigabe bei Google beantragen.

## Logo
Ersetze `public/logo.png` (quadratisch ≥ 660 px) und `pass-model/babas.pass/{icon,logo}*.png`.

## Regeln ändern
`.env`: `STAMP_GOAL`, `STAMP_COOLDOWN_MIN` · `src/config.js`: Belohnungsstufen und Texte.

## Datenschutz
`public/datenschutz.html` ist nur eine Vorlage – Verantwortlichen eintragen und rechtlich prüfen lassen.
