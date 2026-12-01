# Netlify + GitHub: Concludis einmal täglich synchronisieren

Diese Anleitung gilt für den **Prototyp auf GitHub und Netlify**. Später auf einem WISAG-Server kann das bestehende Skript mit einem Task Scheduler laufen (siehe `08-concludis-anbindung.md`).

## Prinzip

- Netlify baut die **statische** Website neu, indem es beim Build `node scripts/sync-concludis.mjs` ausführt (`netlify.toml`).
- Der Abruf erfolgt serverseitig im Build, niemals durch den Browser. Die erzeugten Seiten sind danach statische HTML-Dateien im Ordner `public/`.
- GitHub Actions sendet täglich um **03:17 UTC** einen POST an einen geheim gehaltenen **Netlify-Build-Hook**. Dadurch startet ein neuer Netlify-Build. Jeder normale Git-Push startet ebenfalls einen Build und damit den Sync.
- Code, der nicht zu Karriere/Stellen gehört, wird von diesem Skript nicht geändert. Die `public/index.html` wurde nicht geändert.

## Schritt 1 – aktualisierte Dateien in das bestehende GitHub-Repository übertragen

Die Inhalte des Ordners `ICIMMOV7-main/` gehören **ins Root des bestehenden Repositories**, also dahin, wo sich `netlify.toml`, `package.json` und `public/` bereits befinden. Nicht die ZIP-Datei selbst committen und keinen doppelten Ordner `ICIMMOV7-main/ICIMMOV7-main/` erstellen.

Für ein Repository, das die vorherige Concludis-ZIP bereits enthält, genügen diese Änderungen:

- `netlify.toml` (Build-Befehl)
- `.nvmrc` (Node.js 22)
- `.github/workflows/concludis-daily-netlify.yml` (täglicher Trigger)
- `docs/09-netlify-taeglicher-sync.md` (diese Anleitung)

Wenn das Repository noch den alten Website-Stand enthält, **erst das gesamte Concludis-Projekt** aus dem neuen ZIP übernehmen, damit auch `scripts/concludis-lib.mjs`, `scripts/sync-concludis.mjs`, `templates/concludis-detail.html` und die aktualisierte Karriereseite vorhanden sind.

Dann committen und auf den bei Netlify verbundenen Branch pushen.

## Schritt 2 – Concludis-Zugangsdaten sicher in Netlify eintragen

In Netlify das betreffende Site-Projekt öffnen: **Project configuration → Environment variables → Add a variable**.

Unbedingt die Variablen als **Build-scope** speichern (idealerweise nur für **Production**, sofern das dein Prototyp-Deploy ist):

| Name | Wert |
| --- | --- |
| `CONCLUDIS_USERNAME` | API-Benutzername (vertraulich) |
| `CONCLUDIS_PASSWORD` | API-Passwort (vertraulich) |
| `CONCLUDIS_API_BASE` | `https://wisag.concludis.de/api/2.0` (optional: bereits Standard) |
| `CONCLUDIS_BOARDS` | `12,4` (optional: bereits Standard) |
| `CONCLUDIS_COMPANY_IDS` | `2203` (optional: bereits Standard) |
| `CONCLUDIS_USERGROUP_IDS` | `1300` (optional: bereits Standard) |

Die API-Anmeldung verwendet standardmäßig `CONCLUDIS_AUTH_MODE=json`, und das Skript versucht unterschiedliche Query-Parameter-Varianten für die Anzeigeinhalte. Bei 401/403 muss das reale Token-Request-Format anhand der Concludis-API-Dokumentation geprüft werden (ggf. `CONCLUDIS_AUTH_MODE=form`). Das wurde bislang **nicht live mit Zugangsdaten getestet**.

**Niemals** API-Passwort, Bearer-Token oder Netlify-Build-Hook in `public/`, in `.env` im Repository, in die Workflow-YAML oder in `netlify.toml` schreiben.

## Schritt 3 – erste Synchronisierung auslösen und überprüfen

Auf Netlify zu **Deploys → Trigger deploy → Deploy site** (Bezeichnung je nach Oberfläche) gehen und einen frischen **Production-Deploy** starten, oder einen Commit in GitHub pushen.

Im Build-Log die Zeile `[Concludis] Erfolgreich synchronisiert: ... IC-Stellen.` suchen. Anschließend auf der **Netlify-Prototyp-URL** `/karriere/#stellen` und auf einer individuellen Seite wie `/karriere/stellen/432895/` kontrollieren, dass die Stelle angezeigt wird und der Button zum korrekten Concludis-Bewerbungsformular führt.

Falls der Netlify-Build fehlschlägt, wird der vorherige erfolgreiche Deploy weiter ausgeliefert; die neue Stellenliste wird dann noch nicht veröffentlicht. Wichtig: Der GitHub Action-Status sagt nur, ob der Trigger angenommen wurde, **nicht**, ob der Netlify-Build erfolgreich abgeschlossen wurde.

## Schritt 4 – täglichen Build-Hook erstellen

In Netlify **Project configuration → Developer settings → Continuous deployment → Build hooks → Add build hook**.

- Name beispielsweise `Concludis Daily`.
- Branch: der Produktions-Branch (z. B. `main`).
- Nach dem Speichern die generierte Hook-URL kopieren. Sie ist **geheim** (wer sie kennt, kann Builds auslösen).

Im GitHub-Repository **Settings → Secrets and variables → Actions → New repository secret**:

- Name: `NETLIFY_BUILD_HOOK`
- Wert: die komplette Netlify-Build-Hook-URL

Der Workflow in `.github/workflows/concludis-daily-netlify.yml` ist bereits enthalten. GitHub Actions führt ihn danach täglich auf dem **Default-Branch** aus; dort muss die Workflowdatei liegen.

## Schritt 5 – jetzt sofort testen

Unter **GitHub → Actions → Concludis – taeglicher Netlify-Build → Run workflow** den Workflow manuell starten. Dann in **Netlify → Deploys** kontrollieren, ob ein neuer Build gestartet und **erfolgreich veröffentlicht** wurde.

## Was tun, wenn es wirklich 0 offene IC-Stellen gibt?

Das Sync-Skript schützt bisher vor einem versehentlichen Komplettleeren der Stellenbörse: Bei einer leeren API-Liste fordert es eine zweite Bestätigung (über 10 Minuten später). **Netlify-Builds starten aber jeweils in einem frischen Dateisystem**, daher ist diese Bestätigung zwischen getrennten Builds nicht zuverlässig persistent. Solange `CONCLUDIS_ALLOW_EMPTY` nicht `1` ist, wird ein Build mit 0 Stellen vorsichtshalber fehlschlagen; der vorherige Netlify-Deploy bleibt sichtbar. Wenn fachlich bestätigt wurde, dass alle Stellen wirklich geschlossen sind und die API-Verbindung korrekt funktioniert, kann ein verantwortlicher Admin temporär `CONCLUDIS_ALLOW_EMPTY=1` als Netlify-Build-Variable setzen, einen erfolgreichen Deploy prüfen und den Schalter danach wieder entfernen. Für die spätere Produktivlösung sollte dieser Sonderfall mit einem dauerhaften Statusspeicher oder einer zustandslosen zweifachen Validierung abgesichert werden.

## Hinweise

- GitHub-Schedules können verzögert ausgeführt werden. In **öffentlichen Repositories** kann GitHub geplante Workflows nach **60 Tagen ohne Aktivität** deaktivieren.
- Die im Karriere-Header bestehende manuelle Kennzahl `2` ist in diesem gelieferten Stand noch unverändert, weil die bisherigen Seitenbereiche nach Vorgabe nicht umgestaltet werden sollten. Die generierte Stellenliste und deren Filter zählen die tatsächlichen API-Stellen.
- Der Google-Canonical für Stellenanzeigen zeigt in dieser Implementierung auf `https://www.ic-group.de`, selbst wenn die Prototypseite unter einer `netlify.app`-URL läuft; die Test-URL ist daher nicht als eigene Suchmaschinen-Zielseite gedacht.
- Bei einer späteren Migration auf WISAG kann die GitHub Action gelöscht oder deaktiviert und `netlify.toml` wieder auf das passende Hosting umgestellt werden.
