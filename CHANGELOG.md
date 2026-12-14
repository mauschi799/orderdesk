# Changelog

Jede ausgelieferte Version bekommt einen Eintrag. Die App liest diese Datei unter
**Einstellungen → Application** und zeigt dort, was ein verfügbares Update ändert.

Format: `## [Version] - Datum`, darunter optional `### Kategorie` und Stichpunkte mit `- `.

## [1.3.1] - 2026-12-14

### Geändert
- Node.js wurde von Version 20 (seit April 2026 ohne Sicherheits-Updates) auf die aktuelle Langzeitversion 26 umgestellt (Backend, Oberfläche, Updater). Patch-Updates der Basis-Images werden künftig wöchentlich automatisch eingespielt

## [1.3.0] - 2026-12-14

### Neu
- Sicherheitshinweis bei zu einfacher PIN: Wer sich mit einer schwachen PIN (z. B. 1234, 2345) anmeldet, sieht oben einen Hinweis und kann unter Einstellungen → Mein Konto eine neue PIN festlegen
- Fehlgeschlagene Anmeldungen werden im Audit-Log festgehalten (Filter „Fehlgeschlagene Anmeldungen")

### Geändert
- PINs: Neue oder geänderte PINs brauchen mindestens 6 Ziffern und dürfen keine einfache Folge (123456), Wiederholung (111111) oder bekannte Demo-PIN sein. Bestehende 4-stellige PINs funktionieren weiter, bis sie geändert werden
- Anmeldung: Die PIN wird nicht mehr automatisch nach 4 Ziffern geprüft; stattdessen „Anmelden" klicken oder Enter drücken (PINs bis 12 Ziffern möglich)
- Die Demo-Zugangsdaten werden auf der Anmeldeseite nicht mehr angezeigt
- Schutz gegen Durchprobieren: Nach 8 Fehlversuchen wird nur der betroffene Benutzer für 15 Minuten gesperrt (bisher konnten wenige Fehlversuche alle Benutzer sperren). Im Audit-Log steht jetzt die echte Adresse des Rechners statt der des Servers
- Sicherheits-Header und strenge Content-Security-Policy für die Oberfläche; Schriften und Kartenstile werden vom eigenen Server geladen (kein Abruf bei Google oder unpkg mehr)
- Sicherheits-Updates der eingesetzten Bibliotheken (u. a. express, axios, multer)
- Benutzerverwaltung nimmt nur noch die vorgesehenen Felder an

### Behoben
- Suche in der Lieferscheinliste: Sonderzeichen wie ( [ + führten zu Fehlern und konnten den Server stark auslasten
- Hochgeladene Dokumente (Fahrer, Fahrzeuge) werden immer mit zum Dateityp passender Endung gespeichert

## [1.2.4] - 2026-12-08

### Geändert
- Bestellauswertung: Hat ein Kunde unter derselben Kundennummer mehrere Lieferadressen (z. B. Berger mit mehreren Standorten), erscheint jede Lieferadresse als eigene Zeile. Unter dem Namen steht die Lieferadresse; gleiche Adressen (auch in anderer Schreibweise, z. B. „Hauptstr." und „Hauptstraße") werden weiter zusammengefasst

## [1.2.3] - 2026-12-08

### Geändert
- Bestellauswertung: Bei vielen Kunden oder Artikeln wird die Tabelle jetzt automatisch kleiner dargestellt, damit alles auf einem Blatt bleibt (bis etwa 40 Kunden und 17 Artikel, Schrift bleibt lesbar). Nur wenn gewünscht, kommt der Anhang auf ein zweites Blatt. Erst bei noch größeren Auswertungen läuft die Tabelle auf weitere Blätter

## [1.2.2] - 2026-12-08

### Behoben
- Die Update-Skripte (`update.sh`, `install.sh`) lassen sich jetzt direkt mit `./update.sh` bzw. `./install.sh` starten; bisher fehlte ihnen das Ausführungsrecht ("Permission denied")

## [1.2.1] - 2026-12-08

### Geändert
- Im Browser-Tab erscheint jetzt das Flammen-Symbol aus dem Orderdesk-Logo als Favicon (auch als Symbol beim Ablegen auf dem Home-Bildschirm). Ein in den Whitelabel-Einstellungen hochgeladenes eigenes Favicon hat weiterhin Vorrang

## [1.2.0] - 2026-12-08

### Neu
- Bestellauswertung als PDF: In der Lieferscheine-Ansicht Lieferscheine per Häkchen auswählen (auch über mehrere Seiten, oder „Alle Treffer auswählen") und oben auf „Auswertung (PDF)" klicken. Die Tabelle zeigt pro Kunde, welche Ware wie oft bestellt wurde (Ware in den Spalten), mit Bestelldatum, Summen in Stück und Netto GG in kg sowie einer Gesamtzeile
- Berücksichtigt werden nur Gasfüllungen mit Netto GG; negative Mengen (Rückgaben) bleiben außen vor. Die Kunden sind nach dem Erstelldatum des Lieferscheins sortiert, das Erstelldatum steht als „Bestelldatum" in einer eigenen Spalte
- Optional kann ein Anhang mit Artikelverzeichnis und Lieferscheinliste beigefügt werden; bei mehr als 7 Artikeln wird die Tabelle im Querformat auf weitere Blöcke aufgeteilt

## [1.1.1] - 2026-11-04

### Behoben
- Application: Wenn der genaue Stand (Commit) der laufenden Version unbekannt ist, wird nicht mehr pauschal „Neuere Version verfügbar" angezeigt, sondern nur anhand der Versionsnummer verglichen. Dazu gibt es einen Hinweis, wie Commit, Installationsdatum und Update-Button über `./update.sh` aktiviert werden.

## [1.1.0] - 2026-11-04

### Neu
- Aktualisierung aus der App: Unter Einstellungen → Application zeigt die App, ob eine neuere Version verfügbar ist und was sich ändert, und kann das Update selbst einspielen (mit automatischem Zurückrollen bei Fehlern)
- Versionsnummer mit Abgleich gegen GitHub und diese Änderungsübersicht
- Barzahler (Zahlungsart 14): Eine bereits geschriebene Rechnung schließt den Lieferschein nicht mehr automatisch ab, er bleibt im Orderdesk offen, bis ihn jemand abschließt
- Läger frei verwaltbar (Administrator): neue Auslieferungsläger anlegen, bearbeiten und deaktivieren, das Kanban-Board passt sich an
- Verlauf in der Lieferschein-Detailansicht: wer hat wann Status oder Lager geändert
- Lieferschein-Status ist jetzt auf jeden Status frei änderbar (nicht mehr nur Schritt für Schritt)
- Auto-Import: Ruhezeit (Standard 18:00 bis 07:30), in der nicht automatisch synchronisiert wird
- Kartenansicht: Details und Positionen im Seitenpanel, Lieferschein direkt zu einer Tour hinzufügen oder neue Tour anlegen

### Geändert
- Menü: Einstellungen und Verwaltung sind aufklappbare Gruppen, "Einstellungen" heißt jetzt "Mein Konto"
- Geocoding findet Adressen auch bei kleineren Abweichungen (z.B. "Am Kornmarkt" statt "Kornmarkt"); nicht auffindbare Straßen werden als ungenau (Ortsmittelpunkt) markiert

### Behoben
- SelectLine-Import: An Tagen mit mehr als 10 Lieferscheinen fehlten die übrigen, sie werden jetzt nachgeladen; nicht vollständig ladbare Tage erscheinen als Hinweis im Import-Ergebnis

## [1.0.0] - 2026-07-29

### Neu
- Erste Version: Kanban-Board, Lieferscheine, SelectLine-Import, Tourenplanung, Kartenansicht, Benutzer- und Rechteverwaltung
