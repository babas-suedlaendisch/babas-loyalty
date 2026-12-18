# Auf Suga (kostenlos) starten

1. **GitHub**: Konto anlegen → „New repository" → Name `babas-loyalty`, **Private** → „uploading an existing file" →
   alle Dateien/Ordner aus diesem Ordner hineinziehen → „Commit changes".
   (`.env`, `data/`, `certs/` sind absichtlich nicht dabei – keine Geheimnisse hochladen!)
2. **Suga** (suga.app): Konto mit GitHub anlegen → neues Projekt → Repository `babas-loyalty` wählen → Build per **Dockerfile**, Port **3000**.
3. **Volume** (Speicher) hinzufügen und einhängen unter **`/app/data`** (sonst gehen Karten bei jedem Neustart verloren!).
4. **Umgebungsvariablen** setzen:
   - `SECRET` = langer zufälliger Text
   - `STAFF_PIN` = Kassen-Code
   - `ADMIN_PIN` = Chef-Code
   - `BASE_URL` = die https-Adresse, die Suga dir gibt
5. Deploy → Adresse öffnen: `/` (Kunden), `/staff` (Kasse), `/admin` (Chef).
6. Test: Karte anlegen, Neustart auslösen, prüfen, dass die Karte noch da ist.
