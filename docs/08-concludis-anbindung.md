# Concludis API 2.0 – automatische Stellenanzeigen (IC Immobilien)

## Ergebnis

- **Nur die Stellenliste in `public/karriere/index.html` ist dynamisch generiert**; die übrigen Karriereabschnitte und die Startseite `public/index.html` bleiben unverändert.
- Jobs erscheinen als statische Detailseiten unter `/karriere/stellen/<jobid>/`, im vorhandenen `kd-*`-Design.
- **Nur der „Jetzt bewerben“-Button** führt zur `apply_url` von Concludis. Die Initiativbewerbung auf der Karriereseite bleibt wie bisher.
- `sitemap.xml` und JobPosting-SEO-Daten werden synchron aktualisiert.
- Es gibt **keine API-Abfrage aus dem Browser**, keine Zugangsdaten in JavaScript oder HTML.
- Historische, manuelle Stellenbeschreibungen wurden entfernt; die alten URLs enthalten nur Weiterleitungshinweise.
- Quellformat: Concludis `/api/2.0/de_DE`, `GET /projects`, `GET /projects/project` mit `show=jobad_structured,locations`.

## Warum zwei Boards?

Unternehmensbezogene IC-Stellen erscheinen in Concludis sowohl auf Stellenbörse **12 (IC Immobilien)** als auch **4 (WISAG)**. Daher ruft der Sync beide Boards ab und prüft anschließend **beide** IC-Merkmale:

- `primary_company.id` ist standardmäßig `2203` (IC Immobilien Holding GmbH).
- `primary_usergroup.id` ist standardmäßig `1300` (`[IC Immobilien]`).

Nicht angezeigt werden Projekte mit `status != active`, `listed == false`, `public_published != true`, `public_applicable != true` sowie abgelaufenen oder noch zukünftigen Publikationsdaten. Die derzeit in Concludis inaktive Werkstudentenstelle `406061` ist deshalb ausgeschlossen. Neue IC-Gesellschaften können mit einer ergänzten ID-Liste in `CONCLUDIS_COMPANY_IDS` bzw. `CONCLUDIS_USERGROUP_IDS` zugelassen werden.

## 1. Voraussetzungen für den WISAG-Server

- Node.js **20 oder neuer** (20.6+ für das CLI-Flag `--env-file`; Node.js 22 ist ebenfalls geeignet).
- Ausgehende HTTPS-Verbindungen zu `wisag.concludis.de` auf Port 443.
- Ein automatischer Job / Task Scheduler / **Cron** zum Starten des Synchronisierungslaufs **alle 15 Minuten**.
- Schreibrechte auf `public/karriere/index.html`, `public/karriere/stellen/`, `public/sitemap.xml` und das Projektverzeichnis für `.concludis-state.json`.
- HTTP-Webserver (Apache/Nginx/IIS), der **nur `public/` als öffentliches Webroot** veröffentlicht und Verzeichnis-URLs wie `/karriere/stellen/432895/` auf `index.html` auflöst.

**Das Aufspielen der ZIP-Datei allein startet keinen Hintergrundjob.** Die WISAG-IT muss die einmalige Einrichtung des Zeitplans und der Geheimnisse übernehmen. Nach dieser Einrichtung ist keine manuelle Pflege der Stellenanzeigen erforderlich.

## 2. API-Zugang sicher konfigurieren

Die Beispieldatei `.env.example` in einen geschützten Speicherort **außerhalb von `public/`** kopieren, z. B. `/etc/ic-immobilien/concludis.env`, und dort die API-Zugangsdaten ergänzen. Für WISAG: Dateirechte auf den Service-Benutzer beschränken (z. B. `chmod 600`).

Mindestens benötigte Variablen:

```dotenv
CONCLUDIS_API_BASE=https://wisag.concludis.de/api/2.0
CONCLUDIS_USERNAME=...
CONCLUDIS_PASSWORD=...
CONCLUDIS_BOARDS=12,4
CONCLUDIS_COMPANY_IDS=2203
CONCLUDIS_USERGROUP_IDS=1300
```

**Keine Passwörter oder Bearer-Tokens** in die ZIP-Datei, ins Git-Repository oder in `public/` legen. Der Sync erzeugt mit `POST /auth/token` einen Bearer-Token serverseitig. Die Auth-Form der konkreten Installation (JSON/Form/Basic) ist konfigurierbar, da die vollständige Dokumentation des Token-Request-Bodys bisher nicht zur Verfügung stand.

## 3. Einmalige Erstsynchronisierung

Beispiel mit Node.js 20.6+:

```bash
cd /srv/www/ic-immobilien/ICIMMOV7-main
node --env-file=/etc/ic-immobilien/concludis.env scripts/sync-concludis.mjs
```

Erwartete Ausgabe: `[Concludis] Erfolgreich synchronisiert: ... IC-Stellen.`

Danach kontrollieren:

- `public/karriere/index.html` enthält die vollständige aktive Liste.
- `public/karriere/stellen/<jobid>/index.html` existiert für jede gelistete Stelle.
- Die Jobseiten enthalten Aufgaben, Qualifikation, Benefits, Standortdaten und einen Concludis-Bewerbungslink.
- `public/sitemap.xml` enthält die generierten Detailseiten.
- Eine inaktive Stelle (`406061`, Stand der bereitgestellten API-Daten) taucht nicht mehr auf.

**Wichtig:** Das ZIP wird absichtlich ohne eingebettete API-Zugangsdaten und ohne behauptete aktuelle Live-Synchronisierung ausgeliefert. Direkt nach dem Entpacken ist die Stellenliste bis zum ersten erfolgreichen Sync leer, nicht manuell gefüllt. Vor dem Livegang unbedingt einmal synchronisieren.

## 4. Automatisch alle 15 Minuten aktualisieren

Beispiel Crontab des Service-Benutzers (Pfade anpassen):

```cron
*/15 * * * * cd /srv/www/ic-immobilien/ICIMMOV7-main && /usr/bin/node --env-file=/etc/ic-immobilien/concludis.env scripts/sync-concludis.mjs >>/var/log/ic-concludis-sync.log 2>&1
```

Hinweis: Bei einem System ohne Node.js-Cron-Unterstützung muss die IT denselben Node-Befehl über einen anderen Task Scheduler ausführen und die dadurch neu erzeugten Dateien ins Webroot kopieren. Concludis sieht mindestens 15-minütiges Caching vor.

Im Fehlerfall (Netzwerk, fehlerhaftes API-JSON, keine vollständigen Stellenbeschreibungen) bricht der Sync **vor dem Überschreiben der bestehenden Liste** ab. Die letzten erfolgreich veröffentlichten Daten bleiben erhalten; Fehler sind im Scheduler-Log zu überwachen.

Wenn tatsächlich **0 offene IC-Stellen** vorliegen, wartet das Script zur Sicherheit auf einen **zweiten erfolgreichen API-Abruf mindestens 10 Minuten später** (im 15-Minuten-Intervall). Dann wird die Liste selbstständig geleert. Bei bestätigter 0-Stellen-Lage kann `CONCLUDIS_ALLOW_EMPTY=1` den ersten Wartezyklus überspringen.

## 5. Häufige Probleme

- `401/403` bei `/auth/token`: API-Zugangsdaten oder Berechtigungen prüfen; bei Bedarf `CONCLUDIS_AUTH_MODE=form` oder `basic` konfigurieren; User-/Passwort-Feldnamen sind über `CONCLUDIS_AUTH_USERNAME_FIELD` und `CONCLUDIS_AUTH_PASSWORD_FIELD` änderbar.
- Board-Filter wird ignoriert: Query-Parameter `CONCLUDIS_BOARD_PARAM=boards[]` oder `boards[0]` ausprobieren. Das Script probiert diese Varianten ohnehin automatisch.
- `jobad.containers`/`locations` fehlt: Bei `GET /projects/project` werden `jobad_structured` und `locations` benötigt. Das Script probiert auch `show[]`, `show[0]/show[1]` und `show`.
- Keine Stellen trotz aktiver IC-Jobs: `CONCLUDIS_COMPANY_IDS` und `CONCLUDIS_USERGROUP_IDS` prüfen; beide Filter sind bewusst restriktiv.
- Website zeigt 0 Stellen: Erst-Sync wurde noch nicht erfolgreich eingerichtet oder veröffentlichte Dateien wurden anschließend durch einen alten Build überschrieben.
- 404 auf `/karriere/stellen/<id>/`: Server muss Verzeichnis-Indexdateien ausliefern und den Synchronisierungslauf auf das **richtige Webroot** anwenden.

## 6. Tests vor Übergabe

```bash
node --test tests/concludis.test.mjs
```

Kein npm-Install erforderlich: Das Synchronisierungsscript nutzt nur Standard-Module aus Node.js. Die Tests enthalten ausschließlich synthetische API-Beispiele und benötigen keine Zugangsdaten.

## 7. Änderungen am gelieferten Stand

- Unverändert: `public/index.html`, das Layout der übrigen Seiten, sämtliche Bilder und die CSS-Dateien (auch `public/assets/css/karriere.css`).
- Angepasst: Nur der Stellenlistenbereich in `public/karriere/index.html` (Markers für Generierung) und die Standort-Filterfunktion in `public/assets/js/karriere.js` (mehrere Städte pro Job).
- Entfernt: Die beiden fest eingebauten Stellenanzeigen aus der Karriereliste. Die alten URLs `/karriere/stellen/junior-buchhalter-berlin/` und `/karriere/stellen/technischer-property-manager-hamburg/` leiten jetzt ohne alte Anzeigen auf die Stellenbörse bzw. auf den entsprechenden aktuellen Job weiter.
- Auch zwei ältere, von der Karriereliste unabhängige statische Seiten unter `/jobs/` zeigen nur noch einen Weiterleitungshinweis, damit dort keine weiteren veralteten Ausschreibungen erreichbar sind.
- Ergänzt: `scripts/concludis-lib.mjs`, `scripts/sync-concludis.mjs`, `templates/concludis-detail.html`, `tests/concludis.test.mjs`, `.env.example` und diese Anleitung.

Stand der Implementierung: geprüft gegen das bereitgestellte Concludis-Beispielprojekt `432895` einschließlich `jobad.containers` und `locations`. **Kein Live-Test mit produktiven Zugangsdaten wurde ausgeführt** – dieser erfolgt einmalig bei der WISAG-IT.
