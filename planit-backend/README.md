# Planit – Backend

REST-API (Node.js, Express 5, TypeScript, Prisma, MySQL). Stand: **Etappe 7 (final)** – Auth, Events, Personen, Einladungen, Dashboard, Schichtplan (Kategorien, Raster, Plätze, Status), Benachrichtigungen.

## Voraussetzungen
- Node.js ≥ 20
- Eine lokal installierte **MySQL 8** (alternativ MariaDB 10.x, z. B. aus XAMPP). Kein Docker nötig.

## 1. Datenbank einrichten (einmalig)

Datenbank und Benutzer anlegen, entweder per Kommandozeile …
```bash
mysql -u root -p < setup-db.sql
```
… oder den Inhalt von `setup-db.sql` in MySQL Workbench, phpMyAdmin oder HeidiSQL ausführen.
Das Skript legt die Datenbank `planit` und den Benutzer `planit` (Passwort `planit`) an. Es vergibt globale Rechte, weil Prisma für Migrationen kurz eine Shadow-Datenbank erstellt. **Nur für die lokale Entwicklung.**

Eigene Zugangsdaten (anderer Benutzer, Port, Passwort)? Dann nur `DATABASE_URL` in der `.env` anpassen:
`mysql://BENUTZER:PASSWORT@localhost:3306/planit`

## 2. Backend starten

```bash
cd planit-backend
cp .env.example .env              # Windows: copy .env.example .env
npm install
npm run db:migrate -- --name init # legt alle Tabellen an (erzeugt prisma/migrations/)
npm run db:seed                   # Testdaten
npm run dev                       # http://localhost:3000
```

Hast du schon früher migriert, vergib für Neuerungen einen neuen Namen, z. B. `npm run db:migrate -- --name event_zeitraum` (neu: Beginn, Ende, Ort und Beschreibung am Event).

**Update mit Telefon und Anwesenheit:** Backend stoppen, Datenbank sichern, dann `npx prisma migrate deploy` und `npx prisma generate` ausführen (auf dem Server danach `npm run build`) und neu starten. Die Migration ergänzt nur Spalten. Reihenfolge: erst das Backend, dann das Frontend aktualisieren. Nicht `db:reset` verwenden, das löscht alle Daten.

**Wichtig für bestehende Daten:** Der Seed legt Zeitraum und Beispiel-Schichtplan nur an, wenn sie noch fehlen. Aus der vorigen Version existiert dort noch eine eigene Kategorie „Leitung“. Die Schichtleitung ist jetzt Teil jeder Kategorie. Am einfachsten: `npm run db:reset` (löscht alle Daten, migriert neu, seedet). Alternativ in der App unter „Plan bearbeiten“ die Kategorie „Leitung“ löschen und im „Festival am Waldrand“ in der Event-Info den Zeitraum setzen.

**Update auf Etappe 8:** Backend stoppen, Datenbank sichern, dann `npx prisma migrate deploy` und `npx prisma generate`, danach neu starten. Neu ist die Migration `event_creator_optional` (der Ersteller eines Events darf leer sein, damit Konten gelöscht werden können). Wer die Telefon-Migration noch nicht eingespielt hat, bekommt sie dabei mit.

**Update auf Etappe 9 und später:** wie oben, also Backend stoppen, Datenbank sichern, `npx prisma migrate deploy`, `npx prisma generate`, neu starten. Jede Etappe bringt eine eigene Migration mit; `migrate deploy` spielt alle fehlenden nacheinander ein und löscht keine Daten.

- API: `http://localhost:3000/api/v1`
- Doku (Swagger UI): `http://localhost:3000/api/docs`
- OpenAPI als JSON (für Client-Generatoren): `http://localhost:3000/api/openapi.json`

Seed-Logins (Passwort jeweils `planit123`):
| User | Rolle |
|---|---|
| `yony@example.com` | Admin in allen 4 Events |
| `nils@example.com`, `elias@example.com`, `oskar@example.com` | Helfer im „Festival am Waldrand“ |

Zusätzlich gibt es im „Festival am Waldrand“ zwei verwaltete Personen ohne Account (**Anna Keller**, **Ben Fischer**), den Eventzeitraum Sa 12.12.2026 07:00 bis So 13.12.2026 22:00 mit Ort und einen Beispiel-Schichtplan: Einlass (08:00–12:00, 1 h, je 1 Schichtleitung + 4 Helfer = 20 Plätze), Awareness (ohne Schichtleitung, 4 Helfer), Bar (Sa und So, je 1 Schichtleitung + 4 Helfer). Beispielzustände: Nils (Schichtleitung Bar) und Elias bestätigt, Oskar angefragt, Yony Schichtleitung Einlass, Elias von einem Admin für Einlass angefragt.

## Struktur
```
src/
  config/env.ts            Umgebungsvariablen (zod-validiert)
  common/                  Fehlerbehandlung, Auth-Middleware, Rechteprüfung (rbac), Rate-Limit, Prisma-Client
  modules/registry.ts      Liste aller Module (dashboard, schichtplan, später kasse, fahrten …)
  modules/core/            Auth, Events, Mitglieder, Personen, Einladungen, Benachrichtigungen (gemeinsame Basis)
  modules/dashboard/       Dashboard, Badge-Zähler, Benachrichtigungs-Routen
  modules/schichtplan/     Kategorien, Raster-Generator, Blöcke, Plätze mit Statusmaschine, Gesamtplan
  modules/core/merge-hooks.ts   Haken, über die spätere Module beim Zusammenführen von Personen ihre Daten verschieben
  modules/core/account/    Profil, E-Mail, Passwort, Datenexport, Konto löschen (Routen in modules/core/me.routes.ts)
  modules/core/profile/    Angaben der Teilnehmer pro Event: Felder, Werte, Sichtbarkeit, Pflichtprüfung, Merge-Hook
prisma/schema.prisma       Datenmodell
tests/                     Automatisierte Tests (Vitest + Supertest gegen eine eigene Test-Datenbank)
openapi.yaml               API-Beschreibung
setup-db.sql               Einmalige Einrichtung der lokalen Datenbank
```

## Wie Einladungen funktionieren
- **Event-Link** (`type=event`): mehrfach nutzbar, Ablaufdatum, widerrufbar. Wer ihn annimmt, wird Helfer im Event und bekommt automatisch eine eigene Person. Ist er schon Mitglied, passiert nichts (`already_member`).
- **Personen-Link** (`type=person`): einmalig, Ablaufdatum, widerrufbar, gehört zu einer verwalteten Person. Nach dem Annehmen ist der Account mit dieser Person verknüpft (`linked`); alle Schichten und Anfragen dieser Person gehören ab dann zum Account. Hatte sich der User schon selbst eingetragen, wird seine eigene Person in die verwaltete **zusammengeführt** (`merged`). Gibt es dabei Konflikte (später z. B. überlappende Schichten), bricht alles ab (`MERGE_CONFLICTS`) und der Link bleibt unbenutzt.
- Pro Person gibt es höchstens einen aktiven Link; ein neuer widerruft den alten.
- **Token-Sicherheit:** 32 Byte Zufall, in der Datenbank nur als SHA-256-Hash. Das Klartext-Token (und die URL) gibt es **nur in der Antwort beim Erstellen**. Danach lässt sich der Link nicht erneut anzeigen, nur ein neuer erzeugen. Die öffentlichen Routen sind rate-limitiert.
- **Fehlercodes:** `INVITE_NOT_FOUND` (404), `INVITE_EXPIRED` / `INVITE_REVOKED` / `INVITE_USED` (410), `PERSON_ALREADY_LINKED` (409), `MERGE_BOTH_ACCOUNTS` / `MERGE_CONFLICTS` (409).
- **Manuell zuordnen:** Ist ein User über den Event-Link beigetreten, kann der Admin ihn einer verwalteten Person zuordnen: `POST /events/{id}/persons/{verwalteterPersonId}/merge` mit `sourcePersonId` = Person des Users.

## Testanleitung Etappe 1 (curl)

```bash
API=http://localhost:3000/api/v1

curl $API/health

# Login als Seed-Admin, Token merken
LOGIN=$(curl -s -X POST $API/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"yony@example.com","password":"planit123"}')
TOKEN=$(echo $LOGIN | node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken')
REFRESH=$(echo $LOGIN | node -pe 'JSON.parse(require("fs").readFileSync(0)).refreshToken')

curl -s $API/events -H "Authorization: Bearer $TOKEN"                       # eigene Events
curl -s $API/events/1 -H "Authorization: Bearer $TOKEN"                     # Details
curl -s $API/events/1/members -H "Authorization: Bearer $TOKEN"             # Mitglieder

# Helfer darf kein Event ändern → 403; fremdes Event → 404
HTOKEN=$(curl -s -X POST $API/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"elias@example.com","password":"planit123"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken')
curl -i -X PATCH $API/events/1 -H "Authorization: Bearer $HTOKEN" -H 'Content-Type: application/json' -d '{"name":"X"}'
curl -i $API/events/2 -H "Authorization: Bearer $HTOKEN"

# Refresh rotiert: das alte Token ist danach ungültig (zweiter Aufruf → 401 REFRESH_REUSED)
curl -s -X POST $API/auth/refresh -H 'Content-Type: application/json' -d "{\"refreshToken\":\"$REFRESH\"}"
curl -i -X POST $API/auth/refresh -H 'Content-Type: application/json' -d "{\"refreshToken\":\"$REFRESH\"}"
```

## Testanleitung Etappe 2 (curl)

Voraussetzung: `API`, `TOKEN` (Admin Yony) und `HTOKEN` (Helfer Elias) wie oben gesetzt, Event „Festival am Waldrand“ hat die ID 1.

```bash
# 1) Personen ansehen (Admin sieht Rolle und aktive Links, Helfer nur Namen)
curl -s $API/events/1/persons -H "Authorization: Bearer $TOKEN"
curl -s $API/events/1/persons -H "Authorization: Bearer $HTOKEN"

# 2) Neue verwaltete Person anlegen (nur Admin; Helfer bekommt 403)
curl -s -X POST $API/events/1/persons -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"displayName":"Clara Weiss"}'

# 3) Personenbezogenen Link für Anna Keller erzeugen (Person-ID aus Schritt 1 einsetzen, z. B. 5)
INV=$(curl -s -X POST $API/events/1/invitations -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"type":"person","personId":5,"expiresInDays":7}')
echo $INV
PTOKEN=$(echo $INV | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')

# 4) Vorschau ohne Login (zeigt Eventname und Personenname)
curl -s $API/invitations/$PTOKEN

# 5) Neuen Account registrieren und den Link annehmen → outcome "linked"
NEW=$(curl -s -X POST $API/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"anna@example.com","password":"geheim1234","displayName":"Anna K."}')
ATOKEN=$(echo $NEW | node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken')
curl -s -X POST $API/invitations/$PTOKEN/accept -H "Authorization: Bearer $ATOKEN"

# 6) Link erneut benutzen → 410 INVITE_USED; Person-Liste zeigt Anna jetzt mit Account
curl -i -X POST $API/invitations/$PTOKEN/accept -H "Authorization: Bearer $ATOKEN"
curl -s $API/events/1/persons -H "Authorization: Bearer $TOKEN"

# 7) Event-Link erzeugen, mit einem zweiten neuen Account annehmen → "joined", nochmal → "already_member"
EINV=$(curl -s -X POST $API/events/1/invitations -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"type":"event"}')
ETOKEN=$(echo $EINV | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
NEW2=$(curl -s -X POST $API/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"ben@example.com","password":"geheim1234","displayName":"Ben F."}')
BTOKEN=$(echo $NEW2 | node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken')
curl -s -X POST $API/invitations/$ETOKEN/accept -H "Authorization: Bearer $BTOKEN"
curl -s -X POST $API/invitations/$ETOKEN/accept -H "Authorization: Bearer $BTOKEN"

# 8) Admin ordnet "Ben F." (neue Person) der verwalteten Person "Ben Fischer" zu → Merge
#    (IDs aus der Personenliste: Ziel = Ben Fischer, Quelle = Ben F.)
curl -s -X POST $API/events/1/persons/<ZIEL_ID>/merge -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"sourcePersonId": <QUELLE_ID>}'

# 9) Widerrufen: Link erzeugen, widerrufen, Vorschau → 410 INVITE_REVOKED
curl -s $API/events/1/invitations -H "Authorization: Bearer $TOKEN"          # Liste mit Status, ohne Token
curl -i -X DELETE $API/events/1/invitations/<ID> -H "Authorization: Bearer $TOKEN"

# 10) Person mit Account löschen → 409 PERSON_HAS_ACCOUNT; verwaltete Person löschen → 204
```

## Schichtplan: Regeln
- **Eventzeitraum:** Ein Event hat Beginn, Ende (nur gemeinsam), Ort und Beschreibung; Admins ändern sie per `PATCH /events/{id}`. Raster und Blöcke müssen im Zeitraum liegen (`OUTSIDE_EVENT_PERIOD`, 400). Beim Verkürzen des Zeitraums prüft das System, dass keine Schichten herausfallen (`EVENT_PERIOD_CONFLICT`, 409). Ohne gesetzten Zeitraum gibt es keine Einschränkung; die App verlangt ihn aber vor dem Erstellen von Schichten.
- **Schichtleitung:** Sie gehört zu jeder Schicht (`leadSeats`, zählt zu `seatsPerBlock`), z. B. Schichtleitung Bar. Es gibt keine eigene Kategorie „Leitung“.
- **Raster:** Beginn, Ende, Schichtdauer (Min), Plätze pro Block inkl. Schichtleitung. Der Zeitraum muss sich ohne Rest teilen lassen (08:00–12:00, 60 Min, 5 Helfer ⇒ 4 × 5 = 20 Plätze). Eine Kategorie kann mehrere, auch versetzte Raster haben. Blöcke lassen sich einzeln ändern (Zeit, Plätze, Leitung) oder löschen.
- **Status eines Platzes:** `free`, `requested_by_helper` (gelb), `requested_by_admin`, `confirmed` (grün). Übergänge laufen zentral in `slots.service.ts`, mit Transaktion (READ COMMITTED), Zeilensperre auf der Person und Versionsprüfung (`SLOT_CHANGED`, wenn zwei gleichzeitig ändern). READ COMMITTED ist nötig: Mit dem MySQL-Standard REPEATABLE READ sah eine Transaktion, die auf die Personensperre gewartet hat, die inzwischen bestätigte Eintragung der anderen nicht (Doppelbelegung bei gleichzeitiger Admin-Eintragung und Selbsteintragung, siehe `tests/double-booking.test.ts`).
- **Raster anlegen:** Blöcke und Plätze werden gebündelt angelegt (`createMany`), unabhängig von der Rastergröße drei Statements statt einer Abfrage pro Block.
- **Doppelbelegung:** Das System lehnt überlappende Schichten derselben Person ab (`SHIFT_OVERLAP`, die Meldung und `details.conflicts` nennen die Schichten). Verglichen wird auf die Minute genau (`time.ts`); direkt anschließende Schichten sind erlaubt. Helfer können sie nie erzwingen. Admins schicken nach Rückfrage `allowOverlap: true`.
- **Benachrichtigungen:** Jede Statusänderung erzeugt In-App-Benachrichtigungen (Helfer-Anfrage → alle Admins; Bestätigung, Ablehnung, Anfrage, direkte Eintragung → Helfer; Austragen durch Admin → Helfer **zwingend**; Zurückziehen und Annahme/Ablehnung → Admins; geänderte oder gelöschte Schichten → betroffene Helfer). Push hängt später am `notify()`-Dispatcher.
- **Beantwortete Anfragen:** Wird eine Anfrage angenommen oder abgelehnt, gilt die zugehörige Nachricht als gelesen (Helfer-Anfrage bei allen Admins, Admin-Anfrage bei der Person).
- **Anwesenheit:** `PUT …/slots/{id}/attendance` mit Status und Kurznotiz. Erlaubt für Admins und für bestätigte Schichtleitungen bei Helfern derselben Kategorie, deren Schicht sich mit ihrer überschneidet. Nur sie sehen Status und Notiz. Ein Wechsel der Person leert beides.
- **Rollen und Kontaktdaten:** Admins ändern Rollen per `PATCH …/members/{userId}`, mindestens ein Admin bleibt immer. E-Mail und die freiwillige Telefonnummer (Registrierung oder `PATCH /me`) sehen nur Admins.
- **Stellvertretung:** Admins dürfen für Personen **ohne Account** Admin-Anfragen annehmen oder ablehnen (Sicht im Dashboard). Das erweitert die ursprüngliche Rechte-Matrix, sonst könnte niemand für diese Personen antworten.
- **Verwalten:** Kategorie, Raster und Blöcke mit belegten Plätzen löschen nur mit `?confirm=true` (sonst `409` mit Zahlen); betroffene Helfer werden informiert. Die Platzanzahl lässt sich nur um freie Plätze verringern (`BLOCK_SEATS_OCCUPIED`).
- **Zusammenführen von Personen:** Schichtplätze und Benachrichtigungen wandern mit (Merge-Hooks). Überlappen sich Schichten beider Personen, bricht der Merge mit `MERGE_CONFLICTS` ab.

## Testanleitung Etappe 3–7 (curl)

Voraussetzung: `API`, `TOKEN` (Admin Yony) und `HTOKEN` (Helfer Elias) wie oben, Seed ausgeführt, Event-ID 1.

```bash
H="Authorization: Bearer $TOKEN"; J='Content-Type: application/json'; HH="Authorization: Bearer $HTOKEN"

# Gesamtplan lesen (alle Mitglieder) und Dashboard
curl -s $API/events/1/schichtplan/plan -H "$HH"
curl -s $API/events/1/dashboard -H "$HH"
curl -s $API/events/1/dashboard/badge -H "$H"          # offene Helfer-Anfragen (Oskar) + Anfragen an Yony

# Event-Info bearbeiten (nur Admin): Zeitraum, Ort, Beschreibung
curl -s -X PATCH $API/events/1 -H "$H" -H "$J" \
  -d '{"startAt":"2026-12-12T07:00:00+01:00","endAt":"2026-12-13T22:00:00+01:00","location":"Festplatz am Waldrand"}'
# Ende vor Beginn oder nur eines von beiden → 400; Zeitraum, der vorhandene Schichten ausschließt → 409 EVENT_PERIOD_CONFLICT

# Kategorie und Raster anlegen (nur Admin; Helfer → 403)
curl -s -X POST $API/events/1/schichtplan/categories -H "$H" -H "$J" -d '{"name":"Sicherheit"}'
curl -s -X POST $API/events/1/schichtplan/categories/<KATEGORIE_ID>/grids -H "$H" -H "$J" \
  -d '{"startAt":"2026-12-12T08:00:00+01:00","endAt":"2026-12-12T12:00:00+01:00","slotMinutes":60,"seatsPerBlock":5,"leadSeats":1}'
# → {"blocks":4,"slots":20}; Zeitraum ohne Rest-Teilung (z. B. slotMinutes 70) → 400 VALIDATION_ERROR
# Raster außerhalb des Eventzeitraums (z. B. am 20.12.2026) → 400 OUTSIDE_EVENT_PERIOD

# Helfer trägt sich in einen freien Platz ein → angefragt, Admins bekommen eine Benachrichtigung
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/request -H "$HH"
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/request -H "$HH"    # nochmal → 409 SLOT_TAKEN
# Zweiter, zeitlich überlappender Platz für denselben Helfer → 409 SHIFT_OVERLAP

# Admin bestätigt / lehnt ab
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/approve -H "$H" -H "$J" -d '{}'
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/reject  -H "$H"

# Admin trägt direkt ein / fragt an / trägt aus (Helfer wird jeweils informiert)
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/assign -H "$H" -H "$J" -d '{"personId":<PERSON_ID>,"mode":"confirm"}'
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/assign -H "$H" -H "$J" -d '{"personId":<PERSON_ID>,"mode":"request"}'
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/unassign -H "$H"
# Doppelbelegung als Admin: erst 409 SHIFT_OVERLAP, dann mit "allowOverlap":true erzwingen

# Helfer nimmt eine Admin-Anfrage an / lehnt ab / zieht zurück
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/accept   -H "$HH" -H "$J" -d '{}'
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/decline  -H "$HH"
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/withdraw -H "$HH"

# Benachrichtigungen
curl -s $API/events/1/notifications -H "$HH"
curl -i -X POST $API/events/1/notifications/read-all -H "$HH"

# Blöcke ändern/löschen, Kategorie mit Schichten löschen (erst 409 CATEGORY_HAS_SHIFTS, dann confirm=true)
curl -i -X PATCH  $API/events/1/schichtplan/blocks/<BLOCK_ID> -H "$H" -H "$J" -d '{"seatCount":6,"leadSeats":2}'
curl -i -X DELETE "$API/events/1/schichtplan/categories/<KATEGORIE_ID>"
curl -i -X DELETE "$API/events/1/schichtplan/categories/<KATEGORIE_ID>?confirm=true"
```

## Konto verwalten (Etappe 8)
- `PATCH /me` ändert Name und/oder Telefon; ein neuer Name gilt auch für die eigenen Personen in allen Events.
- `PUT /me/email` und `PUT /me/password` verlangen das aktuelle Passwort. Ein neues Passwort sperrt alle Refresh-Tokens (alle Geräte abgemeldet) und liefert ein neues Token-Paar für das aktuelle Gerät.
- `GET /me/export` liefert alle eigenen Daten als JSON-Datei (ohne Passwort-Hash und Tokens).
- `DELETE /me` mit Passwort: Als letzter Admin eines Events mit weiteren Mitgliedern → `409 LAST_ADMIN`. Events, in denen man einziges Mitglied ist, werden nur mit `?confirm=true` mitgelöscht (sonst `409 ACCOUNT_HAS_OWN_EVENTS` mit Liste). Die eigene Person in den übrigen Events heißt danach „Gelöschtes Konto“: künftige Schichten werden frei, vergangene bleiben anonym gezählt, Admins bekommen `account_deleted` (ohne Namen). Weitergehende Bereinigung (Namen in alten Benachrichtigungen anderer, Löschfristen) folgt mit Etappe 15.
- Falsches Passwort → `403 WRONG_PASSWORD` (bewusst nicht 401, sonst würde das Frontend die Sitzung beenden). E-Mail, Passwort und Löschen haben dasselbe Rate-Limit wie der Login.
- Passwort zurücksetzen per E-Mail: umgesetzt in Etappe 14 (siehe unten).

## Sicherheit
- Die API setzt per Helmet strenge Header, u. a. `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` (sie liefert nur JSON). Die CSP des Frontends steht in dessen `index.html` und sollte auf dem Server zusätzlich als Header gesetzt werden (siehe Frontend-README).

## Automatisierte Tests
```bash
npm test            # Vitest + Supertest
```
- Die Tests laufen gegen eine **eigene Datenbank**: Name der Entwicklungs-DB plus `_test` (z. B. `planit_test`), oder `TEST_DATABASE_URL` in der `.env`. Der Name muss auf `_test` enden, sonst bricht der Lauf ab. Der Datenbank-User braucht das Recht, Datenbanken anzulegen (vergibt `setup-db.sql`).
- Vor jedem Lauf spielt `prisma migrate deploy` alle Migrationen ein (beim ersten Mal von leer). Die Tests legen nur eigene, zufällig benannte Daten an und löschen nichts; die Testdatenbank wächst also langsam. Bei Bedarf von Hand leeren: `DROP DATABASE planit_test;`.
- Inhalt: Raster-Erzeugung (auch das größte erlaubte Raster mit 2000 Plätzen), Doppelbelegung bei **parallelen** Anfragen (zwei gleichzeitige `requestSlot`, Admin-Eintragung gleichzeitig mit Selbsteintragung), Profil, E-Mail, Passwort, Export, Konto löschen (letzter Admin, eigene Events, Anonymisierung).

## Testanleitung Etappe 8 (curl)
Voraussetzung: `API`, `TOKEN` (Yony) wie oben.
```bash
H="Authorization: Bearer $TOKEN"; J='Content-Type: application/json'

# Profil ändern (Name gilt auch im Schichtplan)
curl -s -X PATCH $API/me -H "$H" -H "$J" -d '{"firstName":"Yony","lastName":"M.","phone":"+49 170 1234567"}'

# E-Mail ändern: falsches Passwort → 403 WRONG_PASSWORD, vergebene Adresse → 409 EMAIL_TAKEN
curl -s -X PUT $API/me/email -H "$H" -H "$J" -d '{"email":"nils@example.com","password":"planit123"}'
curl -s -X PUT $API/me/email -H "$H" -H "$J" -d '{"email":"yony2@example.com","password":"planit123"}'

# Passwort ändern → neues Token-Paar; das alte Refresh-Token ist danach ungültig (401)
curl -s -X PUT $API/me/password -H "$H" -H "$J" -d '{"currentPassword":"planit123","newPassword":"planit1234"}'

# Datenexport als Datei
curl -s -OJ $API/me/export -H "$H"

# Konto löschen: Yony ist letzter Admin im „Festival am Waldrand“ → 409 LAST_ADMIN
curl -s -X DELETE $API/me -H "$H" -H "$J" -d '{"password":"planit1234"}'
# Ein Helfer (z. B. Elias) kann löschen; danach heißt seine Person im Plan „Gelöschtes Konto“, künftige Schichten sind frei
curl -s -X DELETE $API/me -H "Authorization: Bearer $HTOKEN" -H "$J" -d '{"password":"planit123"}'

# Raster: 200 Blöcke × 10 Plätze werden gebündelt angelegt (schnell, kein Transaktions-Timeout)
curl -s -X POST $API/events/1/schichtplan/categories/<KATEGORIE_ID>/grids -H "$H" -H "$J" \
  -d '{"startAt":"2026-12-12T07:00:00+01:00","endAt":"2026-12-12T22:00:00+01:00","slotMinutes":15,"seatsPerBlock":10}'

# Security-Header der API
curl -sI $API/health | grep -i content-security-policy
```

## Angaben der Teilnehmer und Rollen (Etappe 9)
- **Namen:** Accounts haben `firstName` und `lastName` (Pflicht bei der Registrierung). `displayName` wird daraus abgeleitet und bleibt für Anzeigen und Benachrichtigungen erhalten. Die Migration `profile_fields` teilt vorhandene Namen am letzten Leerzeichen („Anna Maria Keller“ → „Anna Maria“ + „Keller“).
- **Felder pro Event** (`EventProfileField`): Modus `hidden` / `optional` / `required`, Sichtbarkeit `admins` (Standard) / `members`. Standardfelder werden je Event automatisch angelegt: Telefonnummer (optional), Skills, T-Shirt-Größe, Notfallkontakt, Notiz (ausgeblendet). Admins können eigene Felder anlegen (Text, Auswahl, Mehrfachauswahl, Ja/Nein); Standardfelder lassen sich nur ausblenden.
- **Werte** (`EventProfileValue`) hängen an der Person, damit Admins sie auch für verwaltete Helfer ohne Account pflegen können. Beim Zusammenführen (Einladungslink) übernimmt ein Merge-Hook fehlende Angaben der Quell-Person; vorhandene Angaben der Ziel-Person haben Vorrang.
- **Sichtbarkeit** wird ausschließlich im Backend gefiltert: Admins und die Person selbst sehen alle abgefragten Felder, andere Mitglieder nur die für alle freigegebenen. Die E-Mail sehen Nicht-Admins nur, wenn das Event `showEmailToMembers` gesetzt hat. Die Telefonnummer aus dem Konto gilt als Vorbelegung für das Feld „Telefonnummer“.
- **Pflichtangaben:** Fehlen sie, lehnt das Backend die Selbsteintragung und das Annehmen einer Anfrage durch Helfer mit `PROFILE_INCOMPLETE` (409, `details.missing`) ab (Standardentscheidung 1 aus dem Prompt). Admins können weiterhin direkt eintragen. `GET /events/:id/profile-fields/status` liefert fehlende Angaben für die Aufforderung im Frontend.
- **Art. 9 DSGVO:** Gesundheitsdaten sind keine Standardfelder. Deutet die Bezeichnung eines neuen Feldes darauf hin (Allergien, Ernährung, Medikamente …), antwortet die API mit `SENSITIVE_FIELD`, bis das Feld als `sensitive` mit Zweck (`consentPurpose`) angelegt wird. Solche Felder sind immer nur für Admins sichtbar, nur die Person selbst kann sie ausfüllen, und nur mit ausdrücklicher Einwilligung (`consents`), deren Zeitpunkt gespeichert wird (`consentAt`).
- **Rollen:** Ein Rollenwechsel benachrichtigt die betroffene Person (`role_changed`). Der letzte Admin kann weiterhin nicht herabgestuft oder entfernt werden.

### Testanleitung Etappe 9 (curl)
```bash
H="Authorization: Bearer $TOKEN"; J='Content-Type: application/json'   # TOKEN = Yony (Admin)
# Felder ansehen (legt die Standardfelder bei Bedarf an)
curl -s $API/events/1/profile-fields -H "$H"
# T-Shirt-Größe zur Pflicht machen (ID aus der Liste)
curl -s -X PATCH $API/events/1/profile-fields/<TSHIRT_ID> -H "$H" -H "$J" -d '{"mode":"required"}'
# Als Helfer (HTOKEN): Status → complete:false; Eintragen → 409 PROFILE_INCOMPLETE
curl -s $API/events/1/profile-fields/status -H "Authorization: Bearer $HTOKEN"
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/request -H "Authorization: Bearer $HTOKEN"
# Angabe machen, dann klappt das Eintragen
curl -s -X PUT $API/events/1/persons/<EIGENE_PERSON_ID>/profile -H "Authorization: Bearer $HTOKEN" -H "$J" -d '{"values":{"<TSHIRT_ID>":"M"}}'
# Art. 9: ohne Kennzeichnung → 400 SENSITIVE_FIELD, mit Zweck → 201
curl -s -X POST $API/events/1/profile-fields -H "$H" -H "$J" -d '{"label":"Allergien","type":"text"}'
curl -s -X POST $API/events/1/profile-fields -H "$H" -H "$J" -d '{"label":"Allergien","type":"text","sensitive":true,"consentPurpose":"Catering"}'
# Sichtbarkeit: Ein Helfer bekommt für eine andere Person nur Felder mit visibility=members, ohne E-Mail
curl -s $API/events/1/persons/<ANDERE_PERSON_ID>/profile -H "Authorization: Bearer $HTOKEN"
```

## Raster mit Restschicht (Etappe 10)
- `POST …/categories/:id/grids` hat den Parameter `remainder`: `reject` (Standard, wie bisher; die Meldung enthält die Vorschau „7 Schichten à 1 h, plus eine Restschicht von 30 Min“), `shortenLast`, `shortenFirst` oder `ignore`. Gerechnet wird in echten Minuten (`splitPeriod`, `gridBlocks` in `schichtplan/time.ts`), auch über die Zeitumstellung.
- Das Raster speichert die Variante (`ShiftGrid.remainder`, Migration `grid_remainder`); der Gesamtplan liefert sie mit, damit „Raster bearbeiten“ sie anzeigen kann.

### Testanleitung Etappe 10 (curl)
```bash
# 08:00–15:30 mit 1 h: ohne remainder → 400 mit Vorschau; mit shortenLast → 8 Blöcke, der letzte 15:00–15:30
curl -s -X POST $API/events/1/schichtplan/categories/<KAT_ID>/grids -H "$H" -H "$J"   -d '{"startAt":"2026-12-12T08:00:00+01:00","endAt":"2026-12-12T15:30:00+01:00","slotMinutes":60,"seatsPerBlock":2}'
curl -s -X POST $API/events/1/schichtplan/categories/<KAT_ID>/grids -H "$H" -H "$J"   -d '{"startAt":"2026-12-12T08:00:00+01:00","endAt":"2026-12-12T15:30:00+01:00","slotMinutes":60,"seatsPerBlock":2,"remainder":"shortenLast"}'
```

## Personenvorschlag (Etappe 11)
`GET /events/:id/schichtplan/slots/:slotId/candidates?q=&offset=&limit=` (nur Admins) ordnet alle Personen des Events serverseitig ein: **verfügbar** (keine überlappende, nicht freie Schicht, keine Regelwarnung) nach Eignung sortiert, darunter **schon verplant** mit den überschneidenden Schichten. Die Einordnung ist eine reine, getestete Funktion (`schichtplan/candidates.ts`, `rankCandidates`), deterministisch bei gleicher Eingabe. Wunschkategorien (Etappe 12) und Regeln (Etappe 13) fließen über dieselbe Funktion ein.

```bash
curl -s "$API/events/1/schichtplan/slots/<SLOT_ID>/candidates?limit=10" -H "$H"
curl -s "$API/events/1/schichtplan/slots/<SLOT_ID>/candidates?q=nils" -H "$H"
```

## Wünsche der Helfer (Etappe 12)
- Modelle `PersonPreference` (Wunschkategorien in Rangfolge, `targetMinutes`, `minMinutes`, `maxMinutes`, Notiz) und `PersonUnavailability` (von, bis, Grund), Migration `preferences`. Skills kommen aus den Angaben (Etappe 9, Feld `skills`).
- `GET/PUT /events/:id/schichtplan/persons/:personId/preferences`: die Person selbst oder Admins. Speichert ein Admin, bekommt die Person die Benachrichtigung `preferences_changed` und sieht im Sheet „Geändert von …“, bis sie selbst speichert.
- Der Personenvorschlag (Etappe 11) nutzt die Wünsche: Wunschkategorie zuerst, Abstand zur Wunschzeit, „über Wunsch-Maximum“; wer im Zeitraum nicht verfügbar ist, steht unter „schon verplant“ mit „Nicht verfügbar“.
- Konto löschen entfernt Wünsche und Nichtverfügbarkeiten, der Datenexport enthält sie, das Zusammenführen übernimmt sie (Ziel hat Vorrang).

```bash
curl -s -X PUT $API/events/1/schichtplan/persons/<PERSON_ID>/preferences -H "$H" -H "$J"   -d '{"categoryIds":[<BAR_ID>],"targetMinutes":480,"unavailability":[{"startAt":"2026-12-12T08:00:00+01:00","endAt":"2026-12-12T12:00:00+01:00","reason":"Anreise"}]}'
curl -s $API/events/1/schichtplan/persons/<PERSON_ID>/preferences -H "$H"
```

## Regeln und automatische Zuordnung (Etappe 13)
**Regel-Pool** (`schichtplan/rules.ts`, gespeichert als `events.rule_settings`, Migration `rule_settings`): Standardwerte wie in der Tabelle des Prompts, unverändert übernommen.

| Regel | Standard | Art |
|---|---|---|
| Keine überlappenden Schichten, nicht in Nichtverfügbarkeiten | immer | hart (fest) |
| Höchstens am Stück / Mindestpause | 6 h / 30 Min | hart |
| Höchstens pro Festivaltag (Tagesbeginn des Events) | 10 h | hart |
| Mindest-Ruhezeit (Arbeitsblock höchstens 24 h minus Ruhezeit) | 8 h, bis 12 h einstellbar | hart |
| Höchstens insgesamt | aus | weich |
| Skill-Pflicht Schichtleitung | aus („Erste Hilfe“) | hart |
| Wunschkategorie, Wunschzeit, Nächte fair (00–06 Uhr), zusammenhängend, gleichmäßig | an | weich (Gewicht) |

Grenzen lassen sich auf „möglichst“ (weich, Gewicht 1–10) stellen. Der Hinweis auf das Arbeitszeitgesetz (§ 4, § 5) kommt als `legalNote` mit.

**Manuelles Eintragen:** `assign` und `approve` antworten bei Regelverstößen mit 409 `RULE_WARNING` (`details.warnings`), mit `allowRuleWarnings: true` nach Rückfrage erlaubt. Der Personenvorschlag zeigt dieselben Verstöße als Warnung.

**Automatische Zuordnung** (`schichtplan/autoassign.ts`, reine Funktion, kein externer Solver): Greedy (Plätze mit den wenigsten zulässigen Personen zuerst, Leitung vor Helfern, dann nach Beginn), je Platz die Person mit dem größten Zuwachs der Bewertung aus den weichen Regeln; danach bis zu drei Durchläufe Tausch von Zuordnungspaaren. Harte Regeln werden nie verletzt. Ein Solver-Paket ist bei dieser Größe (Hunderte Plätze, Dutzende Personen) nicht nötig.
- `POST …/autoassign/preview` mit `scope` (`event`, `day`, `category`) speichert nichts.
- `POST …/autoassign/apply` mit `assignments` und `mode` (`request`/`confirm`) läuft in einer Transaktion über dieselbe Logik wie `assign` (Sperre pro Person, Überlappungsprüfung, Benachrichtigung); scheitert ein Platz, wird nichts übernommen.

Tests: `tests/rules.test.ts` (Regeln, zu wenig Helfer, Nachtschichten, Regelkonflikte, Wünsche, Nichtverfügbarkeit, Wiederholbarkeit, weiche Grenze) und `tests/autoassign.test.ts` (API).

```bash
curl -s $API/events/1/schichtplan/rules -H "$H"
curl -s -X PUT $API/events/1/schichtplan/rules -H "$H" -H "$J" -d '{"minRest":{"value":660}}'
curl -s -X POST $API/events/1/schichtplan/autoassign/preview -H "$H" -H "$J" -d '{"scope":{"type":"day","day":"2026-12-12"}}'
curl -s -X POST $API/events/1/schichtplan/autoassign/apply -H "$H" -H "$J" -d '{"mode":"request","assignments":[{"slotId":<SLOT>,"personId":<PERSON>}]}'
```

## Hilfe, Feedback, Chat und Mail (Etappe 14)

Migration `help_feedback_chat`: Tabellen `password_resets`, `user_onboarding`, `feedback`, `chat_channels`, `chat_channel_members`, `chat_messages`, `chat_read_states`. Neue Abhängigkeit `nodemailer` (10.x).

**Mail** (`src/common/mail.ts`): Ohne `SMTP_HOST` werden Mails nur in die Konsole geschrieben (Entwicklung), in Tests landen sie im Speicher (`outbox`). Für echten Versand in der `.env` setzen: `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_SECURE` (true nur für Port 465), `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`. Für einen Mail-Catcher (z. B. Mailpit) reicht `SMTP_HOST=localhost`, `SMTP_PORT=1025`.

**Passwort vergessen:** `POST /auth/password-reset/request` antwortet immer 204 (keine Auskunft, ob ein Konto existiert). Der Link `FRONTEND_URL/passwort-zuruecksetzen?token=…` gilt eine Stunde und nur einmal, das Token liegt nur als SHA-256-Hash in der Datenbank. `POST /auth/password-reset/confirm` setzt das Passwort und meldet alle Sitzungen ab.

**Touren:** `GET/PUT/DELETE /me/onboarding[/:key]` speichert „gesehen“ pro Nutzer (geräteübergreifend). Die Touren selbst liegen im Frontend als Daten (`features/help/help-content.json`).

**Feedback:** `POST /feedback` (Fehler, Idee, Sonstiges), Standard mit Account, auf Wunsch anonym. Seite und technische Infos nur mit Häkchen. Ratenbegrenzung pro Nutzer: `FEEDBACK_RATE_LIMIT_MAX` pro Stunde (Standard 5). Entwickler sind die Adressen in `DEVELOPER_EMAILS` (kommagetrennt): Sie sehen `GET /dev/feedback`, ändern den Status mit `PATCH /dev/feedback/:id` und bekommen eine kurze Mail je Eintrag. `GET /me` liefert dafür `isDeveloper`.

**Chat** (Modul `chat`, `src/modules/chat`, pro Event in der Event-Info schaltbar):
- Kanäle: „Alle“ und je Kategorie ein Kanal (automatisch angelegt und umbenannt; Kategorie-Kanäle sehen Admins und Personen mit nicht freiem Platz in der Kategorie), Gruppen- und Direktchats, Ankündigungen (nur Admins schreiben, an alle oder eine Auswahl).
- Nur Mitglieder mit Account. Nachrichten sind ab dem Beitritt sichtbar, nicht rückwirkend (Event-Mitgliedschaft bzw. Kanal-Beitritt).
- Senden (Ratenbegrenzung `CHAT_RATE_LIMIT_MAX` pro Minute, Standard 30), Ungelesen-Zähler, Löschen (eigene, Admins alle; der Inhalt wird entfernt), Lesestand.
- Echtzeit per Server-Sent Events (`GET /events/:id/chat/stream`, Bearer-Token im Header). Ereignisse enthalten nur IDs; der Client lädt die Nachricht per REST. Hinter nginx `proxy_buffering off` für diesen Pfad setzen (der Server sendet zusätzlich `X-Accel-Buffering: no`).
- Mail-Hinweis pro Kanal, Standard aus: höchstens eine Mail je Kanal und 15 Minuten, ohne Inhalt, mit HMAC-signiertem Abmeldelink (`POST /chat/unsubscribe`).
- Neue Events haben alle Module aktiv. Bestehende Events bekommen den Chat **nicht** automatisch; Admins schalten ihn in der Event-Info ein.
- Die automatische Löschung alter Nachrichten (30 Tage nach Eventende) kommt mit dem Aufräum-Job in Etappe 15.

**Hilfe-Bot (vorbereitet, nicht angebunden):** Die Hilfe-Inhalte liegen als strukturierte Daten (`help-content.json`: Touren und FAQ). Ein Bot würde nur diese statische Wissensbasis bekommen: ein eigener Backend-Endpunkt `POST /help/ask` schickt die Frage zusammen mit den passenden FAQ-Einträgen (einfache Volltextsuche, später Embeddings) an ein Sprachmodell und gibt die Antwort mit Quellenangabe zurück. Es werden keine Namen, Schichten, Chatnachrichten oder sonstigen Event-Daten übertragen, nur der Fragetext; das Frontend weist vor der ersten Frage darauf hin und rät, keine persönlichen Daten einzugeben. Datenschutzrechtlich nötig: ein Auftragsverarbeitungsvertrag mit dem KI-Anbieter, möglichst Verarbeitung in der EU oder geeignete Garantien für Drittlandübermittlung, keine Speicherung oder Nutzung der Eingaben zum Training beim Anbieter (vertraglich zusichern lassen), eigene kurze Speicherfrist für Fragen (oder gar keine), Eintrag in Datenschutzerklärung und Verarbeitungsverzeichnis sowie eine Ratenbegrenzung.

### Testanleitung Etappe 14

1. `npx prisma migrate deploy` und `npx prisma generate`, Server neu starten. Ohne `SMTP_HOST` erscheinen Mails in der Server-Konsole.
2. Abmelden, „Passwort vergessen?“, Adresse eingeben: Link aus der Konsole öffnen, neues Passwort setzen. Der Link funktioniert danach nicht mehr, andere Geräte sind abgemeldet.
3. Neu anmelden: Auf dem Dashboard startet die Tour „Erste Schritte“ (bzw. „Erste Anfrage“, wenn eine Anfrage an dich offen ist). „?“ oben öffnet die Hilfe: Tour neu starten, FAQ, Feedback, „Alle Touren zurücksetzen“.
4. Feedback senden (mit „Aktuelle Seite mitsenden“). Mit deiner Adresse in `DEVELOPER_EMAILS` erscheint im Profil und auf der Feedback-Seite „Eingang“ mit dem Eintrag. Sechs Meldungen in einer Stunde ergeben „RATE_LIMITED“.
5. Event-Info als Admin: Modul „Chat“ einschalten. In der Navigation erscheint „Chat“ (Personen und Info wandern unter „Mehr“).
6. Chat: Kanal „Alle“ öffnen, Nachricht senden. In einem zweiten Browser (anderes Konto) erscheint sie ohne Neuladen; auf anderen Seiten zeigt die Navigation die Zahl ungelesener Nachrichten.
7. Glocke im Kanal einschalten, vom anderen Konto zwei Nachrichten schicken: genau eine Mail „Neue Nachricht in …“ ohne Inhalt, mit Abmeldelink. Link öffnen: Mail-Hinweise sind aus.
8. Nachricht löschen (eigene; als Admin auch fremde): beim anderen erscheint sofort „Nachricht gelöscht“.
9. Neuer Chat: Personen ohne Account sind ausgegraut. Ein neues Mitglied sieht ältere Nachrichten nicht.

## Datenschutz (Etappe 15)

Bericht mit Befund, Risiko, Maßnahme und Status je Punkt: [`DATENSCHUTZ_BERICHT.md`](../../DATENSCHUTZ_BERICHT.md). Migration `privacy`: `users.privacy_notice_at`, `users.privacy_notice_version`, `chat_read_states.email_consent_at`.

- **Anonymisieren** (`src/modules/core/privacy/anonymize.ts`): beim Kontolöschen und neu beim Entfernen eines Mitglieds. Künftige Schichten werden frei, vergangene bleiben anonym; Angaben, Wünsche, Nichtverfügbarkeiten, Anwesenheitsnotizen und Chat-Zugänge im Event werden gelöscht. `personName`-Kopien in Benachrichtigungen anderer werden ersetzt (auch beim Löschen verwalteter Personen).
- **Einwilligungen:** Registrierung speichert Zeitpunkt und Fassung der Datenschutzhinweise (`privacyNoticeVersion`), Mail-Hinweise im Chat den Einwilligungszeitpunkt.
- **Export** enthält zusätzlich Chat-Nachrichten, Chat-Einstellungen, Feedback und gesehene Touren.
- **Löschkonzept:** `src/jobs/cleanup.ts`, Fristen in der `.env` (`RETENTION_*`), Job im Server alle `CLEANUP_INTERVAL_HOURS` (Standard 24, 0 = aus) oder extern per `npm run cleanup`.
- **Logs:** Mails landen nur im Entwicklungsmodus in der Konsole; in Produktion enthalten 500er-Logs keinen Fehlermeldungstext.

### Testanleitung Etappe 15

1. `npx prisma migrate deploy`, `npx prisma generate`, Server neu starten.
2. Registrieren: Hinweis mit Link zu den Datenschutzhinweisen über dem Button; in `users` stehen `privacy_notice_at` und `privacy_notice_version`.
3. Login-Seite: Links „Datenschutz“ und „Impressum“ öffnen die Entwürfe (gelber Hinweis „Entwurf“).
4. Als Admin unter Personen bei einem Mitglied mit Account „Aus dem Event entfernen“: Die Person heißt „Ehemaliges Mitglied“, künftige Schichten sind frei, vergangene zählen weiter. Benachrichtigungen über ihre Anfragen zeigen nicht mehr den Namen.
5. Profil → „Daten herunterladen“: Die Datei enthält `chat`, `feedback`, `toursSeen` und die Datenschutzhinweis-Fassung.
6. `npm run cleanup`: gibt die Zahl der gelöschten Einträge je Art aus (bei frischen Daten überall 0).

## Bekannte Grenzen
- **Nicht umgesetzt (laut Prompt später):** Schichttausch zwischen Helfern, Push-Benachrichtigungen (Architektur ist vorbereitet).
- Ändert ein Admin die Zeit eines Blocks, werden Betroffene informiert, aber neue Überschneidungen mit anderen Schichten dieser Personen werden dabei nicht neu geprüft.
- Zeiten werden als UTC gespeichert. Das Frontend zeigt und rechnet alle Zeiten in der Zeitzone des Events (`Event.timezone`), nicht in der des Browsers.

## Hinweise
- Alle Fehler haben das Format `{ "code": "...", "message": "...", "details": ... }`.
- Rechte werden ausschließlich im Backend geprüft (`loadMembership`, `requireAdmin`, später `requireModule`).
- Datenbank komplett zurücksetzen: `npm run db:reset` (löscht alle Daten, migriert neu, seedet).
