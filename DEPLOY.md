# Auf einen eigenen Server stellen (dauerhaft, HTTPS)

Ergebnis: `https://karte.deine-domain.de` läuft 24/7, Daten bleiben erhalten.

## Was du brauchst
1. **VPS** (Ubuntu 24.04, 1 GB RAM reicht), z. B. Hetzner CX22 (~4 €/Monat).
2. **Domain** (z. B. `babas-restaurant.de`, ~10 €/Jahr). Lege einen **A-Record** `karte` → IP des VPS an.

## Kostenlose Variante
- **Server**: Oracle Cloud „Always Free" (VM, Ubuntu). Anmeldung verlangt eine Bankkarte nur zur Prüfung, es wird nichts abgebucht, solange du bei „Always Free"-Ressourcen bleibst. Wähle eine Region in der Nähe; falls keine Kapazität frei ist, später erneut versuchen.
- **Domain**: kostenlose Subdomain bei duckdns.org, z. B. `babas.duckdns.org` → zeigt auf die IP der VM.
- In der Oracle-Konsole die Ports **80 und 443** freigeben (Security List) und auf der VM ggf. `sudo iptables -I INPUT -p tcp --dport 80 -j ACCEPT` / `443`.
- Danach genau die Schritte unten, mit `DOMAIN=babas.duckdns.org`.

## Schritte
```bash
# 1) auf dem Server einloggen
ssh root@SERVER-IP

# 2) Docker installieren
curl -fsSL https://get.docker.com | sh

# 3) Projekt hochladen (vom eigenen PC, PowerShell, im Ordner babas-loyalty):
#    scp -r . root@SERVER-IP:/opt/babas     (ohne node_modules/data – siehe .dockerignore; oder als ZIP)

# 4) auf dem Server
cd /opt/babas
cp .env.example .env
nano .env          # BASE_URL, SECRET (lang & zufällig), STAFF_PIN, ADMIN_PIN ändern
echo "DOMAIN=karte.deine-domain.de" >> .env
mkdir -p data certs
docker compose up -d --build
docker compose logs -f app     # sollte "läuft auf https://…" zeigen
```
Fertig: `https://karte.deine-domain.de` (Anmeldung/QR fürs Restaurant), `/staff` (Kasse), `/admin` (Chef).

## Betrieb
- Update: neuen Code hochladen, dann `docker compose up -d --build`.
- Backup (täglich): `cp data/loyalty.db /backup/loyalty-$(date +%F).db`
- Apple/Google-Zertifikate nach `certs/` kopieren, in `.env` eintragen, `docker compose restart app`.
- Nach dem Start einmal testen: Karte anlegen, an der Kasse scannen, Stempel prüfen.
