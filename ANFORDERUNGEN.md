# Blutdruck-App – Anforderungen

## Ausgangslage

- Blutdruck wird mehrfach täglich mit einem Messgerät gemessen.
- Das Messgerät hat keine Schnittstelle für den Datenexport.
- Bisher: Display-Inhalt wird von Hand in eine Excel-Tabelle übertragen, das Display zusätzlich
  fotografiert und die Fotos werden aufbewahrt.

## Plattform

- **Name:** Blood Pressure Archive, Paketkennung `de.g4n.bloodpressurearchive`.

- Smartphone-App für **Android und iOS** aus **einer gemeinsamen Codebasis**.
- **Zuerst nur Android.** Die Wahl des Frameworks darf iOS später nicht verbauen.
- Entwicklungsrechner: MacBook. Möglichst wenig zusätzliche Software lokal installieren,
  möglichst viel des Build-Prozesses über **Docker** abbilden.
- **Build lokal auf dem MacBook,** kein Cloud-Build-Dienst.

## Messgeräte

Die App liest das Medisana mit grüner START/STOP-Taste (aktuell, Großteil der Fotos).

Zurückgestellt, bis die Geräte wieder genutzt werden (ERKENNUNG.md):

- Beurer mit Bluetooth
- älteres Medisana

## Funktionen

### Messung erfassen

Eine **Messung** besteht aus **2 bis 4 Messpunkten**: je 1–2 vom linken und vom rechten Arm,
kurz hintereinander. Bisher wird in die Tabelle ungefähr der Durchschnitt einer Messung
eingetragen. Der Arm wird nicht gespeichert; er erklärt nur, warum es mehrere Messpunkte je
Zeitpunkt gibt. Messpunkte mit weniger als 20 Minuten Abstand zum vorigen gehören zu einer
Messung. Jeder Messpunkt besteht aus:

| Feld          | Herkunft                         |
|---------------|----------------------------------|
| Systolisch    | aus dem Foto erkannt             |
| Diastolisch   | aus dem Foto erkannt             |
| Puls          | aus dem Foto erkannt             |
| Messzeitpunkt | „jetzt" bzw. Foto-Metadaten      |

- **Texterkennung:** Die App erkennt den Display-Inhalt auf dem Foto und liest die drei Werte
  systolisch, diastolisch und Puls aus. Ist ein im Lern-Modus trainiertes Netz übernommen, liest
  es die Ziffern; sonst liest die App klassisch über die Segmente.
- **Foto aus der App:** Die App nimmt das Foto direkt auf. Messzeitpunkt ist der Aufnahmezeitpunkt
  („jetzt"). Das Foto muss nicht dauerhaft auf dem Gerät bleiben; nach dem Auslesen darf es
  gelöscht werden.
- **Vorhandene Fotos einlesen:** Bereits existierende Fotos lassen sich importieren. Der
  Messzeitpunkt stammt aus den Metadaten des Fotos (EXIF).
- **Doppelter Import:** Gibt es einen Messpunkt mit denselben drei Werten zur selben Sekunde schon,
  entsteht kein zweiter. Liest die Erkennung genau diese Werte, entfällt die Bestätigung.
- **Meldung nach Import und Aufnahme:** Ist das letzte importierte oder aufgenommene Foto erledigt,
  nennt eine Snackbar getrennt, wie viele übernommen, schon vorhanden und verworfen wurden.
- **Fotos zum Nachlernen:** Liest die Erkennung einen Wert nicht oder unsicher, oder ändert der
  Nutzer beim Übernehmen einen gelesenen Wert, hebt die App das Foto auf: so verkleinert, wie die
  Erkennung es sieht, mit Aufnahmezeit und bestätigten Werten. Ein verworfenes Foto mit fehlendem
  oder unsicherem Wert hebt sie ohne Werte auf. Die Fotos liegen in einer eigenen Datenbankdatei,
  weder in der Datensicherung noch im Google-Backup des Handys.

### Lern-Modus

- **Zweck:** Die App lernt aus den aufgehobenen Fotos. Trainiert wird im Browser am Mac, nicht auf
  dem Handy; die App liest danach mit dem übernommenen Netz.
- **Einschalten** auf der Seite „Lernen“ der Seitenleiste. Das Handy zeigt eine Adresse im WLAN;
  Chrome am Mac öffnet dort die Trainingsseite. Der Modus läuft nur, solange die App im
  Vordergrund ist, und hält solange den Bildschirm an.
- **Kopplung:** Die Seite zeigt einen Code aus 6 Zeichen, das Handy fragt „Bist das du?“. Erst nach
  Ja gibt das Handy Daten heraus, und nur an diesen Browser.
- **Training:** Die Seite holt die Fotos, trainiert den Ziffernleser und misst auf einem festen,
  nie zum Lernen genutzten Teil der Fotos klassisches Lesen, aktives und neues Netz. Das neue Netz
  geht ans Handy; dort zeigt ein Dialog die Kennzahlen und warnt, wenn es mehr still falsche
  oder weniger gelesene Werte liefert als das bisherige Lesen. Übernommen wird erst auf Tipp.
  Bietet der Browser WebGPU, trainiert die Seite auf der Grafikkarte in wenigen Minuten, sonst
  auf dem Prozessor in etwa einer halben Stunde; der Weg lässt sich umschalten.
- **Zurückschalten:** Die Seite „Lernen“ listet die Netze mit Datum und Kennzahlen; jedes davon
  oder „Klassisch“ (ohne Netz) lässt sich wieder wählen. Aufbewahrt werden das aktive und die
  fünf neuesten; sie gehen in die Datensicherung, werden beim Einspielen aber nicht übernommen.
- **Hinweis auf neue Fotos:** Ab einem Foto seit dem letzten Training zeigen Menü und Reiter
  „Lernen“ die Zahl der neuen Fotos.
- **Archivfotos hochladen:** Die Seite lädt einen Ordner mit Fotos samt den Erfassungstabellen
  aufs Handy; Werte aus den Tabellen gehen vor, sonst ein Messpunkt derselben Aufnahmezeit. Die
  Fotos werden kopiert, die Daten am Mac bleiben.
- **Foto-Datenbank herunterladen:** als Sicherung und um die Fotos des Handys am Mac auszuwerten.

### Datenschutz

- **Texterkennung läuft vollständig lokal auf dem Smartphone,** ohne Online-Dienst.
- **Training läuft im eigenen Browser am Mac,** ohne Online-Dienst.
- **Fotos und Tabellendaten verlassen die eigenen Geräte nicht,** werden also nicht in eine Cloud
  gelegt. Archivfotos gehen per WLAN aufs eigene Handy, die Fotos des Handys per WLAN an den Browser
  am Mac, verschlüsselt und nur nach Kopplung. Auswertungen am Mac laufen lokal (Docker) oder im
  Browser.

### Speicherung

- Lokale Datenbank in der App.
- **Datensicherung:** die SQLite-Datei sichern und wieder einspielen
  ([DATENSICHERUNG.md](DATENSICHERUNG.md)).
- **Export:** CSV, Excel (XLSX: erst Tagesmittel je Tageshälfte, dann alle Einzelmessungen) oder
  Bericht als PDF (je Monat eine Seite mit Diagramm und Tagesmitteln); jedes Format in einen Ordner
  oder über das Teilen-Blatt, etwa nach Google Drive.

### Später

- **Evtl. automatischer Cloud-Sync;** heute geht die Tabelle von Hand über das Teilen-Blatt.

## Offene Punkte

Siehe [TECHNOLOGIE.md](TECHNOLOGIE.md).
