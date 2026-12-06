# Blutdruck-App – Technologie

Stand: Dezember 2026. Anforderungen: [ANFORDERUNGEN.md](ANFORDERUNGEN.md).

## Entscheidungen

| Bereich            | Wahl                                                                  |
|--------------------|-----------------------------------------------------------------------|
| Framework          | React Native mit Expo, TypeScript                                     |
| Plattform          | zuerst nur Android; iOS später                                        |
| Build              | lokal in Docker (`linux/amd64`-Container), kein Cloud-Build-Dienst    |
| Test               | APK von Hand aufs Handy; nativer Android-Emulator auf dem Mac         |
| Kamera / Import    | `expo-image-picker` (`exif: true`); ohne EXIF-Zeit gilt „jetzt"       |
| Datenbank          | `expo-sqlite`, synchron; Migrationen als SQL-Liste, Stand in `user_version` |
| Export             | CSV und XLSX von Hand (`fflate` zippt), PDF per `expo-print`, SQLite per `serializeSync()` |
| Teilen / Drive     | System-Share-Sheet (`expo-sharing`); direkte Drive-API erst bei Bedarf |
| Texterkennung      | on-device, eigene Segment-Erkennung; mit übernommenem Netz eigener Ziffernleser in TypeScript; **kein** Online-Dienst, **keine** generische OCR |
| Lern-Modus         | HTTPS-Server im eigenen Kotlin-Modul (NanoHTTPD, tauschbar), Training in Chrome am Mac auf WebGPU, sonst mit Workern |

## Framework

| Option                     | Einstieg (Web-Hintergrund) | Bemerkung                            |
|----------------------------|----------------------------|--------------------------------------|
| **React Native + Expo**    | niedrig (TypeScript)       | Entwicklungsschleife ohne adb, reife TFLite-/OpenCV-Bindings |
| Flutter                    | mittel (Dart)              | ein Werkzeug von Anlage bis APK; Hot Reload aus Docker nur über adb per WLAN |
| Kotlin/Compose Multiplatform | hoch                     | für Einsteiger das schwerste Ökosystem |
| .NET MAUI                  | mittel–hoch                | kleine Community, ML-Kit nur Android  |
| Capacitor/Ionic            | sehr niedrig               | Cloud-Teil bei Drittanbieter (Ionic Appflow eingestellt) |

Mit lokalem Build bauen Expo und Flutter dasselbe Gradle-Projekt im selben Container. Für Expo
sprechen die Entwicklungsschleife ohne adb (s. u.), `react-native-fast-tflite` und
`react-native-fast-opencv` sowie TypeScript.

## Build und Test

### Android-Build in Docker

- `npx expo prebuild` erzeugt das native Android-Projekt, `./gradlew assembleRelease` baut das APK.
  Kein Expo-Konto nötig.
- **Container als `linux/amd64` unter Rosetta:** Google liefert `aapt2` für Linux nur als x86_64.
  Docker Desktop: „Use Rosetta for x86_64/amd64 emulation" einschalten. Langsamer als nativ, aber
  funktionsfähig.
- Eigenes Dockerfile (Node + JDK + Android SDK); die verbreiteten Cirrus-Labs-Images werden seit
  Mai 2026 nicht mehr gepflegt.

### Stand Build (4.10.2026)

- `buildenv/Dockerfile`: Node 22, JDK 17, Android-Kommandozeilenwerkzeuge (amd64). Weitere
  SDK-Teile lädt Gradle beim ersten Build ins Volume `blutdruck-android-sdk`.
- `docker-compose.yml` und `Makefile` im Projekt-Root; `make help` listet alle Befehle.
- `make apk`: baut das Release-APK nach `app/dist/blutdruck-<version>-<hash>.apk` (`buildenv/build-apk.sh`).
  Gebaut wird im Docker-Volume `blutdruck-build`, nicht im Projektordner: Beim Entpacken der
  Android-Vorlage über die Docker-Dateifreigabe des Macs gehen Dateirechte verloren.
- Erster Build: knapp 17 Minuten, APK 25 MB (nur `arm64-v8a`). Expo SDK 57, React Native 0.86.
- **Versionierung:** Android meldet `<version>-<hash>`, etwa `0.0.1-4aea666`. `version` steht in
  `app/app.json`; `make apk` reicht den Commit-Hash als `GIT_HASH` in den Container, und
  `app/app.config.ts` setzt daraus `android.version`. Der Hash gilt für den letzten Commit,
  uncommittete Änderungen sieht man ihm nicht an. `versionCode` bleibt 1.

### APK aufs Handy

- Release-APK bauen (enthält den JS-Code), mit `make serve-apk` im WLAN bereitstellen
  (`http-server` im Container, mit Zugriffsprotokoll) und im Handy-Browser laden. Einmalig
  „Installation aus unbekannten Quellen" erlauben.
- **Version und Commit-Hash im Dateinamen.** Chrome auf dem Handy installierte trotz
  `Cache-Control: no-cache` und `?v=`-Parameter die alte APK aus dem Cache, sobald sie über die
  Dateiliste geöffnet wurde; das Zugriffsprotokoll zeigte keinen Abruf. Ein neuer Name je Build
  umgeht jeden Cache.
- **Eigener Release-Schlüssel** in `~/.config/blutdruck/` (`release.keystore`, `passwort`),
  einmalig angelegt mit `make signatur`, überschreibbar mit `SIGNATUR=…`. `build-apk.sh` signiert
  das Gradle-Ergebnis mit `apksigner` neu; Gradle selbst nimmt den `debug.keystore` der
  Expo-Vorlage, der öffentlich ist. Android installiert ein Update nur mit demselben Schlüssel:
  **Schlüssel mitsichern,** sonst geht das nächste Update nur über Deinstallieren, und das löscht
  die Datenbank. Der Wechsel vom Debug-Schlüssel (5.10.2026) verlangte das einmal: vorher
  Datensicherung speichern, danach einspielen.
- Welche APK installiert ist, zeigt *Einstellungen → Apps → Blood Pressure Archive → Version*.
- USB-Kopie bräuchte auf dem Mac ein MTP-Programm (z. B. OpenMTP).
- Jede Änderung kostet so einen Build: gut für Zwischenstände, zu zäh für die tägliche Entwicklung.

### Entwicklungsschleife

- **Expo Go** (Play Store): für alles ohne eigene native Module — Kamera, Datenbank, EXIF. Kein Build.
  Die App trägt seit dem Lern-Modus eines (`app/modules/lernmodus/`) und läuft darin nicht mehr.
- **Dev Client:** nicht eingerichtet; jede Änderung geht über die Release-APK (`make apk`,
  `make serve-apk`).

### Android-Emulator

- Läuft nicht in Docker (braucht Hardware-Virtualisierung) → nativ auf dem Mac. Schlank:
  Android-Kommandozeilenwerkzeuge über Homebrew plus `emulator` und ein arm64-Systemabbild; bequemer:
  Android Studio.
- APK per Drag & Drop aufs Emulatorfenster installieren.
- Der Emulator erreicht den Mac unter `10.0.2.2`.
- Kamera: Webcam des Macs als Emulatorkamera; Fotos per Drag & Drop.

### Später: iOS

- iOS lässt sich nicht in Docker bauen: lokal braucht es Xcode auf dem Mac.
- Apple Developer Program (99 USD/Jahr) ist Pflicht, um die App dauerhaft aufs eigene iPhone zu
  bringen. Die EU-Sideloading-Regeln ändern daran nichts.
- Alternativ ein Cloud-Build-Dienst (EAS Build, Codemagic) — derzeit ausgeschlossen.

## Texterkennung

Entstehung und heutige Funktionsweise im Zusammenhang: [ERKENNUNG.md](ERKENNUNG.md).

### Befund am Fotoarchiv

20 Stichproben aus `daten/Quelle/` (Juni 2025 bis April 2026):

- **Ein Gerät:** Medisana mit festem Display-Layout. Drei Zeilen: SYS (3 Ziffern), DIA (2–3),
  PUL (2–3). Darüber Datum und Uhrzeit, links eine Balkenanzeige.
- **Die Uhr des Geräts ist nicht gestellt** (z. B. „1M06D 22:13" auf einem Foto vom 9.9.2025).
  Messzeitpunkt deshalb ausschließlich aus EXIF bzw. „jetzt".
- **Anker:** Die grüne START/STOP-Taste ist im Bild eindeutig und liegt immer rechts neben dem Display.
- **Störungen:** wechselnder Abstand (Display füllt 20–70 % des Bildes), leichte Drehung und
  Perspektive, Spiegelungen (Hand, Kabel), sichtbare inaktive Segmente („Geisterziffern", teils
  farbig). Aktive Segmente sind durchweg deutlich dunkler als die inaktiven.
- Die Fotos stammen von einem Samsung Galaxy S22; EXIF enthält `DateTimeOriginal`.

### Ansatz

- **Generische OCR scheidet aus.** Apple Vision unterstützt Siebensegment-Ziffern laut Apple
  ausdrücklich nicht, ML Kit und Tesseract scheitern nachweislich daran.
- **Cloud-LLM scheidet aus** (Datenschutz-Vorgabe).
- **Erster Kandidat: Segment-Abtastung bei festem Layout.** Grüne Taste finden → Display-Rechteck
  bestimmen → Perspektive korrigieren → je Ziffernposition sieben Segmentflächen abtasten →
  Schwellwert relativ zum Bild (aktiv vs. Geistersegment) → Nachschlagetabelle. Kein Training nötig.
  In der App: reines TypeScript (`app/src/erkennung/`); `react-native-fast-opencv` geprüft und
  verworfen.
- **Eigenes kleines Modell** je Ziffernzelle, trainiert auf den Zellen, die die
  Segment-Abtastung ausschneidet: erst nur Vergleichswert, seit Dezember 2026 in der App (s.
  Ziffernleser, Lern-Modus). Spezialisierte Modelle erreichen in Studien an Blutdruckmessgeräten
  98–99 %.

### Messlauf

- Prototyp in Python/OpenCV, läuft lokal in Docker. Fotos und Tabelle verlassen den Rechner nicht.
- **Entwicklungssatz:** die 20 Stichproben mit von Hand abgelesenen Werten.
- **Abgleich mit der Tabelle:** Die Tabelle enthält je Zeitslot ungefähr den Durchschnitt einer
  Messung aus 2–4 Messpunkten. Fotos per EXIF-Zeit zu Messungen gruppieren; Treffer, wenn der
  Tabellenwert zwischen kleinstem und größtem erkannten Wert der Gruppe liegt (mit Toleranz).
- **Exakte Fehlerquote:** zusätzlich rund 200 Fotos von Hand erfassen, auf einer lokalen HTML-Seite.
- **Kennzahlen:** exakter Treffer des ganzen Tripels, Genauigkeit je Feld, Ziffern-Verwechslungen
  (1/7, 0/8/6/9), Rückweisungsrate, vor allem die **stille Fehlerrate**: falsche, aber plausible
  Werte.

### Ergebnis erster Messlauf (4.10.2026)

Prototyp: Python/OpenCV in Docker, nicht im Repo.

- **Dauerhafte Daten** in `daten/` (per `.gitignore` aus jedem Repo ausgeschlossen): Fotos und
  Tabelle in `Quelle/`, Handerfassung und abgelesene Werte in `labels/`.
- **Erzeugte Ergebnisse** in `daten/messlauf/` (`ergebnisse.csv`, `auffaellig.csv`); jeder
  Messlauf überschreibt sie.

| Kennzahl                                              | Wert              |
|-------------------------------------------------------|-------------------|
| Fotos                                                 | 1.510             |
| vollständig und plausibel gelesen                     | 1.123 (74,4 %)    |
| Taste nicht gefunden                                  | 19                |
| gelesen, aber unplausibel                             | 7                 |
| Messungen mit Tabelleneintrag und ≥ 1 gelesenem Foto  | 722               |
| Tabellenwert im Bereich der gelesenen Werte ± 3       | SYS 97,2 %, DIA 96,3 %, PUL 96,0 %; alle drei 91,8 % |
| Abweichung Mittel gelesen − Tabelle, Median           | 0 / 0 / 0         |
| Verdacht auf stillen Fehler (> 20 weg von Tabelle und Rest der Messung) | 2 |

- Wird ein Foto gelesen, stimmt es in aller Regel mit der Tabelle überein. Die Lücke sind die
  **Abweisungen (rund 26 %)**, nicht falsche Werte.
- Bekannte Ursachen aus den Stichproben: Hand- oder Kabelschatten auf dem Display, fehlerhafte
  Entzerrung bei starker Perspektive.
- Das Archiv hat meist 1–2 Fotos je Messung (403 Messungen mit einem, 467 mit zwei Fotos).
- Die 20 Stichproben dienten zum Einstellen; auf ihnen liegt der Prototyp bei 16/20 richtig,
  4 abgewiesen, 0 falsch.

### Zweiter Messlauf

Änderungen: Helligkeit aus dem hellsten Farbkanal (farbige Geistersegmente werden hell), Segment
gegen seine direkte Umgebung statt gegen das ganze Bild, Schwelle je Ziffer statt je Bild.

| Kennzahl                                        | Lauf 1  | Lauf 2  |
|-------------------------------------------------|---------|---------|
| vollständig und plausibel gelesen               | 74,4 %  | 80,5 %  |
| Tabellenwert im Bereich ± 3, alle drei Felder   | 91,8 %  | 93,7 %  |
| Verdacht auf stillen Fehler                     | 2       | 7       |
| Fotos, die beide Läufe lesen, mit anderem Wert  | –       | 7 von 1.104 |

- Abgewiesene Stichprobe (20 Fotos): 4 von **anderen Geräten** (Beurer mit Bluetooth, älteres
  Medisana), 7 mit Hand- oder Handyschatten, 5 mit Kabel über den Ziffern, 2 mit farbigen
  Geistersegmenten.
- Die Fotos entstehen während der Messung ohne Rücksicht auf Bildqualität; ein Sucherrahmen in der
  App senkt die Abweisungen daher kaum. Die Erkennung selbst muss robuster werden.

### Ziffernleser (trainiertes Modell)

Zweistufig: Lage und Ziffernpositionen je Gerät wie bisher, je Ziffernfeld entscheidet ein kleines
CNN (3 Faltungsschichten, PyTorch) zwischen 0–9 und „leer". Training mit künstlichen Schatten,
Kabeln, Lage- und Kontrastschwankungen.

Zunächst nur Messlatte; die Zahlen dieses Abschnitts stammen aus dem PyTorch-Prototyp. Seit
Dezember 2026 liest die App mit demselben Netz in TypeScript (s. u.).

- **Trainingsdaten:** 914 Fotos bis 31.1.2026, davon 235 von Hand erfasst, der Rest in beiden
  Messläufen gleich gelesen.
- **Test:** 499 Fotos ab 1.2.2026, die das Modell nie gesehen hat. „Schwer" sind 77 Fotos, die das
  Segmentverfahren abgewiesen hatte und die von Hand erfasst sind.

| Verfahren auf Testfotos                     | gelesen | schwer: richtig / falsch / abgewiesen |
|---------------------------------------------|---------|---------------------------------------|
| Segmentverfahren                            | 87,0 %  | 0 / 0 / 78                            |
| Modell, Schwelle 0,5                        | 95,0 %  | 56 / 0 / 22                           |
| **Modell, Schwelle 0,8**                    | 92,2 %  | 49 / 0 / 29                           |
| Modell, Schwelle 0,9                        | 89,6 %  | 42 / 0 / 36                           |

Stand nach toleranterer Tastensuche (s. u.); Trainingsdaten 920 Fotos, Test 500 Fotos. Zwischen
zwei Trainingsläufen mit leicht geänderten Daten schwanken die Werte um etwa ±1 Prozentpunkt und
um 1–2 falsche Werte; der schwere Testsatz ist mit 78 Fotos klein.

- Schwelle = geringste Sicherheit über alle Ziffern eines Fotos, ab der ein Wert gilt.
- Auf den 400 einfachen Testfotos liest das Modell bei 0,8 397 gleich wie das Segmentverfahren, 3
  weist es ab. Das zeigt Übereinstimmung, nicht Richtigkeit: Diese Werte stammen selbst vom
  Segmentverfahren.
- Kombination beider Verfahren brachte nichts.

### Ziffernleser in TypeScript

Aufbau wie der Prototyp: drei Blöcke Faltung 3×3 + BatchNorm + ReLU + MaxPool (1→16→32→64), zwei
lineare Schichten, 11 Klassen (0–9, „leer“), 122.603 Parameter. Eingabe je Ziffernfeld ein
Graustufenausschnitt aus dem Raster von Stufe 1.

- **Eigenes TypeScript ohne Abhängigkeit,** kein TensorFlow.js: App und Trainingsseite rechnen mit
  derselben Datei (`app/src/erkennung/ziffernleser.ts`), die Gewichte gehen ohne Umrechnung ans
  Handy. Format 1: Float32, BatchNorm in die Faltung gefaltet, 489.520 Byte. Der Trainingskern
  liegt in `app/training/`; die App trainiert nie.
- **In der App ersetzt das Netz das Segmentlesen je Weg** (`messwerte.ts`); Displaysuche,
  Plausibilität und Kombination der Wege bleiben. Ein Feld ist unsicher, wenn kein Weg es mit
  einer geringsten Ziffernwahrscheinlichkeit ≥ 0,8 liefert. Ohne Netz liest die App klassisch;
  `make test-archiv` misst nur diesen Weg.
- **Training in TypeScript gegen den Prototyp** (Testsatz ab 1.2.2026, 500 Fotos, Schwelle 0,8):

| Verfahren                           | gelesen | schwer (78): richtig / falsch / abgewiesen |
|-------------------------------------|---------|--------------------------------------------|
| PyTorch-Prototyp                    | 92,2 %  | 49 / 0 / 29                                |
| TypeScript, Seed 0 / 1              | 93,4 % / 95,2 % | 62 / 1 / 15 · 63 / 2 / 13          |
| TypeScript, 8 Worker, Seed 0 / 1    | 93,0 % / 94,6 % | 62 / 1 / 15 · 59 / 0 / 19          |
| heutiges Segmentlesen               | 94,0 %  | –                                          |

  Von den 25 schweren, die das heutige Segmentlesen abweist, liest das Netz 19 richtig und 1–2
  falsch.
- **Training auf mehrere Worker geteilt:** Jeder Stapel (128) geht in Teilen an die Worker, der
  Hauptlauf mittelt die Gradienten. BatchNorm rechnet je Worker mit eigener Statistik, ohne
  Abgleich; das bleibt in der Seed-Streuung (Tabelle). Node: ein Thread 57,5 min für 40 Epochen,
  8 Worker 9–10 min. Chrome am Mac, echter Bestand (1.218 Lernfotos, 19.432 Ziffernfelder), Tab
  vorn: Training 21,3 min (210 ms je Schritt × 6.080 Schritte), samt Vorbereiten und Messen
  23,2 min. Bleibt Rückfall ohne WebGPU; `make training` in Node rechnet nur so.
- **Training auf der GPU:** Bietet Chrome WebGPU, rechnet die Trainingsseite den ganzen Schritt
  mit eigenen WGSL-Kerneln (`app/trainingsseite/gpu.ts` und `*.wgsl` daneben): Faltungen,
  BatchNorm, ReLU+MaxPool, Dropout, fc, Softmax-Kreuzentropie, Adam — 32 Dispatches je Schritt,
  ohne Abhängigkeit. Umschalter „Rechnen auf: GPU / CPU“, GPU vorgewählt, sobald ein Adapter da
  ist. Fällt die GPU aus, endet das Training mit Fehlerzeile; kein stiller Rückfall auf die CPU.
  - **Lernrechnung wie der CPU-Weg:** BatchNorm je Gruppe wie je Worker (8 Gruppen zu 16 Feldern),
    Zufall (Verzerrung, Dropout-Maske) auf der CPU aus denselben Seeds (`stapel.ts`), Layout und
    Gewichte wie `createModel()`; `toNetz()` und `ziffernleser.ts` bleiben. Nicht bitgleich: ein
    Schritt weicht vom CPU-Weg in Float64 um höchstens 2,1·10⁻⁶ ab (relativ), so viel wie dessen
    eigene Float32-Rundung. `make gpu-abgleich` wiederholt den Abgleich in Chrome.
  - **Zeit:** 9,2 ms je Schritt (synthetische Felder in Bestandsgröße, Chrome, Apple M2 Pro),
    0,9 min für 40 Epochen statt 21,3 — Faktor ~23. Die Faltungen sind 83 % davon. Verzerrung und
    Dropout-Maske (~7,5 ms je Stapel, ein Thread) laufen, während die GPU den Vorschritt rechnet;
    den Verlust liest die Seite einmal je Epoche. Verborgen wird der Schritt nur um ~7 % langsamer.
    Am echten Bestand zwei Läufe je 2,7–2,8 min gesamt: Vorbereiten 1,0, Training 0,9, Messen 0,8.
  - **Lerngüte gleich:** Testsatz 292 Fotos, gelesen / still falsch: GPU-Netze 286 / 2 und 283 / 2,
    CPU-Netze 283–284 / 3.
- **Verworfen für das Training** (Spike Dezember 2026; Zeiten je Schritt, meist geschätzt, gegen
  210 ms):

| Weg                                              | ms je Schritt     | Grund                                         |
|--------------------------------------------------|-------------------|-----------------------------------------------|
| nur Faltungen auf der GPU, Rest im Seiten-Thread | ~104              | knapp Faktor 2; verborgen ~133 ms             |
| nur Faltungen auf der GPU, Rest auf 8 Workern    | 35–45             | zerlegt `teilschritt()` in Phasen je Schicht, die der Vollumbau überflüssig macht |
| TensorFlow.js                                    | 122 (gemessen)    | Faktor 1,65; 145 KB gzip; BatchNorm über den ganzen Stapel; Netz zweimal definiert (NHWC/NCHW) |
| TensorFlow.js mit eigenem Kernel für die Gewichtsgradienten | ~37    | Abhängigkeit, BatchNorm und doppeltes Netz wie oben; `registerKernel` unerprobt |
| 12 statt 8 Worker                                | ~160              | die übrigen 4 sind Effizienzkerne             |
| WebAssembly-SIMD                                 | unbelegt          | höchstens ~3×; neue Toolchain im Container    |

- **Chrome stuft einen verborgenen Tab herab:** Worker laufen auf Effizienzkernen, Timer werden
  gedrosselt, die Restzeit steigt. Die Trainingsseite im sichtbaren Fenster laufen lassen.
- **Ersetzen statt ergänzen:** Gemessen am Archiv, 501 Fotos ab 1.2.2026 mit vier Netzen; Soll ist
  die Handerfassung.

| Variante                                   | gelesen (501) | Handerfassung (78): richtig / falsch / still falsch |
|--------------------------------------------|---------------|-----------------------------------------------------|
| klassisch                                  | 470           | 48 / 5 / 4                                          |
| **Netz ersetzt das Segmentlesen**          | 493–496       | 73–74 / 2–3 / 1–2                                   |
| Netz liest nur, wo das Segmentlesen abweist | 496–498      | 69–70 / 7–8 / 5–6                                   |

  Ergänzen behält die Fehler des Segmentlesens und legt die des Netzes drauf; Ersetzen behebt sie.
  Der erste Lauf im Browser am Handy-Bestand (Testsatz 292 Fotos) zeigte das Gegenteil: klassisch
  260 gelesen, 1 still falsch; neues Netz 284 gelesen, 3 still falsch. Soll dort sind die
  bestätigten Messpunkte, die meist aus dem klassischen Lesen stammen; das begünstigt klassisch.
- **Zeit:** Lesen mit Netz (2 Wege × 8 Felder) unter Hermes am Mac etwa 1,1 s je Foto. Auf dem S22
  dauert ein Foto mit Netz insgesamt etwa 3 s, kaum länger als klassisch; eine native Laufzeit
  (ONNX) ist nicht nötig. Die Gewichte gehen als dasselbe Objekt in die Worklet-Runtimes und
  werden dort je Netz einmal geladen; Fallstricke: `.claude/rules/erkennung-worklet-runtime.md`.
- **Verworfen: Training auf dem Handy.** Hermes rechnet ohne JIT; gemessen 170 ms je Ausschnitt
  und Trainingsschritt unter Hermes am Mac, hochgerechnet aufs S22 16–19 min für ein Nachlernen
  und 8–9 h für ein Neutraining. Das Handy liest nur.
- **Verworfen: Displayfinder als Netz,** das die vier Ecken des Displays auf dem ganzen Foto sucht.
  Eckenfehler Median 16 px gegen 3 px zwischen den beiden klassischen Wegen; liest keine der 11
  Abweisungen der Displaysuche und kostet auf dem S22 etwa 1,6 s mehr je Foto. Der Hebel ist der
  Leser, nicht die Suche.
- **Verworfen: automatische Parametersuche** über die Konstanten der Erkennung (`FLOOR`, `RATIO`,
  `MARGIN`, `GLASS`, `BAND`). Die Erkennung lernt über das Netz; die Konstanten ändern sich nur
  noch bei Bedarf von Hand.

### Andere Geräte und Tastensuche

- Von 19 Fotos ohne gefundene Taste zeigten viele das **aktuelle Medisana bei schwachem oder
  gelblichem Licht**; die Taste ist dann blassgrün. Die Tastensuche hat dafür eine tolerante Stufe
  mit Formprüfung (aufrechtes Rechteck, Seitenverhältnis 1,2–2,4). Ohne Taste bleiben 12 Fotos.
- **Wirklich andere Geräte:** Beurer (5 Fotos, 18.10. und 2.12.2025), älteres Medisana (2–3 Fotos,
  Oktober 2025). Kein Foto eines anderen Geräts nach Dezember 2025.
- Das Gerät bestimmt die Tastensuche, nicht die Handerfassung: Dort steht bei schwach beleuchteten
  Medisana-Fotos oft die Vorbelegung „Beurer".

### Mehrstufig: Display über seine Ränder (ohne grüne Taste)

Stufe 1: Vierecke passender Größe und Form aus den Kanten des ganzen
Bildes; gewählt wird das, dessen Entzerrung die meisten ziffernartigen Formen enthält. Stufe 2
liest im entzerrten Display — entweder mit freier Ziffernsuche oder mit dem festen Ziffernraster
des Medisana.

| Kette (alle 1.510 Fotos)                     | gelesen | Handerfassung (330): richtig / falsch / abgewiesen |
|----------------------------------------------|---------|----------------------------------------------------|
| bisher: grüne Taste + Raster                 | 81,5 %  | 42 / 12 / 276                                      |
| Stufe 1 + freie Ziffernsuche                 | 71,1 %  | 110 / 4 / 216                                      |
| **Stufe 1 + festes Raster**                  | 85,0 %  | 159 / 12 / 159                                     |
| mindestens eine der beiden Raster-Ketten     | 89,7 %  | –                                                  |

- Stufe 1 findet ein Display auf 1.503 von 1.510 Fotos, auch bei schwachem Licht.
- Die Handerfassung enthält absichtlich die Fotos, bei denen das alte Verfahren schwankte oder
  verdächtig war; die Falsch-Zahlen dort sind deshalb höher als im Archivdurchschnitt.
- Auf Fotos, die beide Raster-Ketten lesen, unterscheiden sie sich in 28 von 1.112 Fällen.
- Freie Ziffernsuche scheitert vor allem an Geisterziffern (zusätzliche Stellen) und an
  unbekannten Segmentmustern.

### Open-Source-OCR auf den Zahlenzeilen

Eingabe: die drei Zahlenzeilen aus Stufe 1, entschrägt, schwarz auf weiß; für Tesseract verkleinert
und mit geschlossenen Segmentlücken. Gemessen an der Handerfassung und an 300 zufälligen Fotos, die
das alte Verfahren liest.

| Leser                         | Handerfassung (330): richtig / falsch | einfach (300): richtig / falsch |
|-------------------------------|---------------------------------------|---------------------------------|
| Tesseract `eng`               | 2 / 0                                 | 3 / 1                           |
| Tesseract `7seg` (tessdata_ssd) | 95 / 12                             | 187 / 0                         |
| Tesseract `ssd`               | 99 / 15                               | 183 / 7                         |
| Tesseract `ssd_int`           | 99 / 17                               | 183 / 6                         |
| Tesseract `letsgodigital`     | 21 / 25                               | 48 / 34                         |
| ssocr                         | 45 / 9                                | 125 / 1                         |
| PaddleOCR (PP-OCRv5 mobile)   | 67 / 55                               | 93 / 59                         |
| zum Vergleich: Stufe 1 + Raster | 159 / 12                            | –                               |

- Alle Bibliotheken liegen klar hinter dem eigenen Segmentverfahren; auf einfachen Fotos liest die
  beste (`7seg`) nur 62 %.
- PaddleOCR liest am häufigsten still falsch; für Siebensegment-Ziffern ungeeignet.

### Klassisch gehärtet: Kombination und Mehrdeutigkeitsprüfung

Ohne KI. Zwei Raster-Ketten: grüne Taste und Displayränder, beide mit festem Ziffernraster.

- **Kombination „ein Verfahren genügt":** liest eine Kette, gilt ihr Wert; lesen beide und
  widersprechen sich, wird abgewiesen.
- **Typische Fehler:** ein ausgeschaltetes Segment gilt als eingeschaltet (5→6, 6→8, 1→7), meist
  durch Schattenkanten, Kabel oder Geistersegmente.
- **Mehrdeutigkeitsprüfung** (in der App `segments.ts:decode`, Parameter `margin`): liegt das
  Segment am nächsten an der Schwelle näher als `margin` × Schwelle, und ergäbe es umgeschaltet
  ebenfalls eine gültige Ziffer, gilt das Feld als unsicher.

| Abstand (`margin`) | gelesen (1.510) | Handerfassung (330): richtig / falsch |
|--------------------|-----------------|---------------------------------------|
| 0 (aus)            | 87,5 %          | 158 / 14                              |
| 0,1                | 87,3 %          | 150 / 10                              |
| 0,2                | 85,7 %          | 140 / 7                               |
| 0,3                | 83,4 %          | 130 / 5                               |
| 0,5                | 70,0 %          | 88 / 1                                |

**Für die App:** unsichere Felder nicht abweisen, sondern vorbelegt und hervorgehoben in der
Bestätigungsmaske zeigen. Dann bleibt die Lesequote bei 87,5 %, und die Hälfte der falschen Werte
(bei 0,2) ist markiert statt still.

### Fehlerfälle angesehen (14 still falsche Fotos)

- **7× kleine Pulsziffern bei Dunkelheit:** ein Geistersegment überschreitet die Schwelle (6→8,
  5→6, 0→8). Abhilfe: Schwelle der Pulszeile 0,5 statt 0,4 × stärkstes Segment (`segments.ts:RATIO`).
  Gegenprobe außerhalb der Handerfassung: 20 Pulswerte ändern sich, 17 davon liegen danach näher an
  der Tabelle, 3 weiter weg.
- **5× Kabel oder Fingerschatten** über einer Ziffer (4→9, 3→8, 4→1, DIA 132 statt 93). Abhilfe
  teilweise: Plausibilitätsregel SYS − DIA ≥ 15 (`segments.ts:plausible`). Rest bleibt; in der App hilft
  der Vergleich mit den anderen Messpunkten derselben Messung.
- **≥ 1× Tippfehler in der Handerfassung** (`20260113_065457.jpg`: Display zeigt DIA 93, erfasst 92).

| Kombination beider Raster-Ketten                 | gelesen (1.510) | Handerfassung: richtig / falsch |
|--------------------------------------------------|-----------------|---------------------------------|
| vorher                                           | 87,5 %          | 159 / 13                        |
| Pulsschwelle 0,5 + SYS − DIA ≥ 15                | 87,0 %          | 159 / 7                         |
| zusätzlich Mehrdeutigkeitsprüfung 0,2            | 86,1 %          | 157 / 5                         |

(Handerfassung mit korrigiertem Tippfehler.)

### Erkennung in der App (TypeScript)

`app/src/erkennung/`: reines TypeScript ohne OpenCV, läuft in der App (Hermes) und in Node.
`image.ts` (Bildoperationen), `display.ts` (Taste und Displayränder), `segments.ts` (Raster,
Segmente, Plausibilität), `messwerte.ts` (Kombination, Markierung „unsicher" mit Abstand 0,2).

- Eingabe wie in der App: Foto EXIF-gedreht, lange Seite 1.200 px, JPEG. In der App verkleinert
  `expo-image-manipulator` (Glide wendet die EXIF-Drehung an), `jpeg-js` dekodiert.
- **Eigene Threads:** Dekodieren und Lesen laufen in Runtimes von `react-native-worklets`
  0.10.1 (Bundle Mode, experimentell), nicht im JS-Thread. Im JS-Thread hing die Oberfläche, solange
  weitere Fotos im Voraus erkannt wurden. Hermes kennt keine Web Worker; die übrigen Thread-Pakete
  (`react-native-threads`, `react-native-multithreading`) sind seit 2022 tot, `react-native-worklets-core`
  hat keinen Bundle Mode und verlangt `'worklet'` in jeder Funktion, auch in `jpeg-js`.
  Einrichtung: `app/babel.config.js`, `app/metro.config.js`, Metro-Patch in `app/patches/`.
  Drei Runtimes lesen parallel (`RUNTIMES` in `app/src/foto.ts`), verkleinert wird nacheinander.
  Fallstricke: `.claude/rules/erkennung-worklet-runtime.md`.
- Messung am Archiv (`make test-archiv`, 5.10.2026, nach dem Vorzeichenfix unten):

| Kennzahl                                         | Wert                                  |
|--------------------------------------------------|---------------------------------------|
| gelesen (1.510)                                  | 87,6 % (Python: 87,0 %)               |
| Handerfassung (330): richtig / falsch            | 177 / 10, davon 5 als unsicher markiert |
| beide lesen, gleicher Wert wie Python            | 1.280 von 1.285                       |
| Zeit je Foto in Node (allein)                    | etwa 0,3 s                            |
| Lesen je Foto unter Hermes, Mac (`make hermes`)  | 2,7 s (vor dem Umbau für Hermes 4,5 s) |
| Lesen je Foto auf dem Galaxy S22, vor dem Umbau  | 8,0 s (dazu 1,0 s Verkleinern, Dekodieren) |

- `make test-archiv` schlägt fehl unter 87,5 % gelesen oder bei mehr als 5 unmarkiert falschen
  Werten in der Handerfassung (`ocr-prototyp/auswertung_ts.py`).
- **Woran abgewiesene Fotos scheitern** (3.12.2026; `readValues()` meldet den Ausgang je Weg, der
  Archivtest zählt): von 187 scheitern 150 auf beiden Wegen am Segmentmuster, 14 an Werten, die
  sich zwischen den Wegen widersprechen, 12 an unplausiblen Werten und nur 11 ganz oder teilweise
  an der Displaysuche. Der Hebel liegt im Segmentlesen, nicht im Finden des Displays.
- **Vorzeichenfix im Tastenweg (5.10.2026):** `cropRegion` drehte mit `−angle` und verdoppelte die
  Neigung, statt sie aufzuheben; aus Python übernommen. `GLASS` und `BAND` waren auf die verdrehten
  Ausschnitte eingemessen, deshalb allein mit `+angle` schlechter (still falsch 6). Die Tastenwinkel
  im Archiv sind zu 83 % negativ, 90 % zwischen −3,9° und +1,4°. Mit Fix liegen die gefundenen
  Glaskanten oben und unten 0,02 bzw. 0,04 Tastenhöhen höher und streuen halb so stark; die linke
  Kante liegt in beiden Fällen bei 0,50, nicht bei den bisher angenommenen 0,41.

| Tastenweg: Vorzeichen, `GLASS`, `BAND`        | Tastenweg: Hand richtig / falsch | gesamt gelesen | gesamt: Hand richtig / falsch / still |
|-----------------------------------------------|----------------------------------|----------------|---------------------------------------|
| −, alt (0,41 / 2,24 / 0,31 / 2,56), 0,3       | 71 / 9                           | 87,7 %         | 171 / 8 / 4                           |
| +, alt, 0,3                                   | 94 / 11                          | 87,7 %         | 172 / 11 / 6                          |
| +, neu (0,50 / 2,27 / 0,29 / 2,52), 0,2       | 134 / 11                         | 87,9 %         | 177 / 10 / 5                          |
| **+, neu, 0,12**                              | **144 / 7**                      | **87,6 %**     | **177 / 10 / 5**                      |
| +, neu mit links 0,41, 0,12                   | 87 / 10                          | 86,4 %         | 167 / 10 / 7                          |
| −, alt, 0,2                                   | 67 / 8                           | 87,5 %         | 172 / 8 / 5                           |

  Der zusätzliche stille Fehler: Der bessere Tastenweg liest jetzt auch Fotos, an denen der
  Randweg scheitert. Zwei stille Fehler sind Segmentfehler, die vorher beide Wege gleich falsch
  lasen und jetzt der Randweg allein; Geometrie hilft dort nicht.
- **Hermes ist ohne JIT etwa 10-mal langsamer als Node;** das S22 noch einmal 1,7-mal langsamer als
  Hermes am Mac. `make hermes` misst eine Stichprobe von 20 Fotos unter derselben Hermes-Version
  wie die App (aus dem Quellcode gebaut, `buildenv/hermes.Dockerfile`). Profil:
  `hermes -sample-profiling=chrome -profiling-out=… alles.hbc`.
- `make test`: Unit-Tests mit künstlichen Daten (`app/tests/`), ohne Fotos; dürfen ins Repo.
- Beschleunigt: Kantenfilter einmal für alle drei Schwellen (0,8 → 0,45 s, Ergebnis unverändert).
  Verworfen: Display-Kandidaten auf halber Auflösung (0,33 s, aber 84,3 % statt 87,7 % gelesen).
- Beschleunigt für Hermes, Ergebnis bitgleich: `components`, `dilate3`, `close` (separabel),
  `gaussianBlur`, `remap` ohne Funktionsaufruf, Objekt oder Destrukturierung je Pixel (4,5 → 2,7 s).
  Verworfen: grüne Maske in `findButton` nur einmal berechnen (1 %, im Rauschen).

### Plausibilität und Bestätigung

- Plausibilität der Erkennung (`segments.ts:plausible`): SYS 70–250, DIA 40–150, Puls 40–180,
  SYS − DIA ≥ 15. Ein Tripel außerhalb verwirft die Erkennung ganz; von Hand ist jeder zwei- bis
  dreistellige Wert möglich.
- **Bestätigungsmaske ist Pflicht:** das Foto über drei editierbaren Feldern; unsichere, leere und
  ungültige Felder hervorgehoben, Speichern erst nach Bestätigung.

## Daten

### Kamera und Import

- Die Aufnahme aus der App landet im App-Cache, nicht in der Galerie. Nach der Auswertung selbst
  löschen (`expo-file-system`).
- **Galerie-Import:** `expo-image-picker` mit `exif: true`, Mehrfachauswahl über
  `allowsMultipleSelection`. `allowsEditing` (Zuschneiden) verwirft EXIF.
- Der Android Photo Picker schwärzt nur den Standort, der Zeitstempel bleibt erhalten. Bilder aus
  Google Photos verlieren einen großen Teil der Metadaten.
- **Ohne EXIF-Zeit:** `DateTimeOriginal`, sonst `DateTime`; fehlt beides, gilt „jetzt", und die
  Bestätigung weist darauf hin.

### Datenbank

`expo-sqlite` mit der synchronen API. Schema und Abfragen stehen in `app/src/datenbank.ts` gegen
eine schmale Schnittstelle `Sql`, damit die Tests sie mit `node:sqlite` prüfen. Migrationen sind
eine Liste von SQL-Anweisungen, der Stand steht in `PRAGMA user_version`; `migrate()` spielt sie
beim App-Start ein, je Migration eine Transaktion. Nur anhängen, nie ändern.

**Fotos zum Nachlernen** liegen in einer eigenen Datei `fotos.db`, die `app/src/db.ts` beim Öffnen
als Schema `fotos` anhängt; eigene Migrationen mit Stand in `PRAGMA fotos.user_version`.
expo-sqlite legt beide Dateien unter `files/SQLite/` ab. Getrennt, weil `serializeSync()` nur
`main` sichert: Die Datensicherung bleibt klein. Ein Foto trägt Zeit und Werte selbst, ohne
Verweis auf `messpunkt`: Fremdschlüssel gelten nicht über Dateigrenzen, und `einspielen()` vergibt
neue IDs. Das JPEG entsteht beim Aufheben neu über dieselbe Verkleinerung wie für die Erkennung.

### Export und Cloud

- **SQLite:** `serializeSync()` von expo-sqlite, in den gewählten Ordner geschrieben.
- **CSV:** wenige Zeilen eigener Code.
- **XLSX:** von Hand in `app/src/tabelle.ts`: OOXML-Teile als Text, gezippt mit `fflate`. Zwei
  Blätter und zwei Zahlenformate brauchen keine Bibliothek.
- **PDF:** HTML aus `app/src/bericht.ts`, gedruckt mit `expo-print` (Druckdienst von Android über
  die WebView). Von Hand ohne Bibliothek ginge es auch, Seitenumbruch, Tabellensatz und Diagramm
  wären dann aber eigene PDF-Befehle; `pdf-lib`/jsPDF sparten gegenüber Hand kaum Code.
- **Android-Backup:** `allowBackup: true` in `app/app.json`, ausdrücklich gewählt (5.10.2026). Die
  Datenbank geht ins Google-Backup des Handys, sofern dort eingeschaltet; ab Android 9 mit
  Displaysperre Ende-zu-Ende-verschlüsselt. Ergänzt die Sicherung von Hand, ersetzt sie nicht.
  **`fotos.db` ist ausgenommen:** Über 25 MB je App sichert Android gar nichts mehr, auch die
  Messwerte nicht. Expo bietet nur `allowBackup`; die Backup-Regeln (`fullBackupContent` bis
  Android 11, `dataExtractionRules` ab 12, nur Cloud) legt ein Config-Plugin in `app/app.config.ts`
  an. Die Übertragung von Gerät zu Gerät nimmt die Fotos mit.
- **Google Drive über das Share-Sheet:** Android bietet „In Drive speichern". Kein OAuth nötig.
- **Ein Dialog für Gerät und Drive:** gibt es nur als Speichern-unter (`ACTION_CREATE_DOCUMENT`);
  expo-file-system 57 bietet nur die Ordnerwahl (`ACTION_OPEN_DOCUMENT_TREE`), in der Drive
  fehlt. Eigenes Kotlin-Modul verworfen (7.10.2026): Ordner und Teilen-Blatt bleiben getrennt,
  als Ziel „Ordner“ oder „Teilen“ beim Export.
- **Direkter Drive-Upload:** OAuth-Client in der Google Cloud Console, Scope `drive.file`, Consent
  Screen auf „In Produktion", sonst laufen die Tokens nach 7 Tagen ab. Lohnt erst für automatischen
  Sync.

## Lern-Modus

Die Seite „Lernen“ der App schaltet einen HTTPS-Server im WLAN ein (`https://<IP>:8443`). Chrome am
Mac lädt von dort die Trainingsseite, koppelt sich, gleicht die Fotos ab, trainiert, misst und
schickt das Netz zurück. Code: Kotlin-Modul `app/modules/lernmodus/`, Routen in
`app/src/lernmodus.ts`, Seite in `app/trainingsseite/`.

### Server

- **NanoHTTPD 2.3.1** (letzte Version 2016, ungepflegt, stabil) hinter einer schmalen eigenen
  Schnittstelle in `Server.kt`. Ein eigener Server auf `SSLServerSocket` (~150–250 Zeilen HTTP)
  ersetzt ihn dort, ohne dass sich der Rest ändert.
- **Fallen in NanoHTTPD:** gzip ist abgeschaltet — NanoHTTPD gzippt `text/*` und JSON chunked,
  selbst eine 204, und Chrome las die Bytes als nächste Antwort. Status, die NanoHTTPD nicht kennt
  (422, 504), laufen über einen eigenen Rückfall; sonst bricht die Verbindung ab. Bleibt ein
  Anfragekörper ungelesen, schließt die Verbindung, sonst stünden seine Bytes als nächste Anfrage
  auf der Keep-alive-Verbindung.
- **Nur im Vordergrund:** Der Server stoppt, sobald die App in den Hintergrund geht; solange er
  läuft, bleibt der Bildschirm an. Er bindet nur an die WLAN-Adresse, mit festem Port, weil Chromes
  Zertifikatsausnahme je Host gilt.
- **Brücke Kotlin ↔ JS:** Bytes bleiben in Kotlin. Der Anfragekörper landet als Datei im Cache
  (bis 64 MB), JS bekommt Methode, Pfad, Kopfzeilen und Dateipfad und antwortet mit Status und JSON
  oder einem Dateipfad, den Kotlin streamt; Zeitlimit 120 s. Begleitdaten zu Bytes (Archivfoto,
  Netz) stehen als JSON in einer Kopfzeile, ohne eigenes Containerformat.
- **Trainingsseite:** `buildenv/build-apk.sh` bündelt sie mit esbuild in die Assets des Moduls.
  Jede Änderung an der Seite kostet einen APK-Build; die Logik liegt deshalb in TS-Modulen mit
  Node-Tests, die Seite selbst bleibt dünn.

### Zertifikat und Chrome

- **Selbst erzeugt beim ersten Start:** EC P-256, X.509 von Hand kodiert und selbst geprüft, als
  PKCS12 in `filesDir` behalten. BouncyCastle hätte die APK um 8–9 MB vergrößert. Ohne IP im
  Zertifikat: sonst müsste bei jedem IP-Wechsel ein neues entstehen.
- **Chrome warnt** (unbekannter Aussteller, `COMMON_NAME_INVALID`); nach dem Wegklicken gilt die
  Ausnahme 7 Tage je Host und Zertifikat. Belegt mit dem S22 und Chrome am Mac: secure context,
  `crossOriginIsolated` (COOP/COEP an jeder Antwort), WebGPU, OPFS mit etwa 10 GB Kontingent. Ein
  Eintrag im Schlüsselbund ist nicht nötig.
- **Fingerabdruck auf der Seite „Lernen“:** die ersten 8 Byte des SHA-256-Fingerabdrucks, so
  geschrieben wie in Chromes Zertifikatsansicht. Vor dem Wegklicken der Warnung vergleichen: Die
  Kopplung ist nicht an den TLS-Kanal gebunden. Ein Angreifer im WLAN (ARP-Spoofing) könnte sein
  eigenes Zertifikat zeigen und `POST /kopplung/<code>` ans Handy durchreichen; beide Seiten zeigten
  denselben Code, das Cookie landete bei ihm.
- **Kein HTTP-Cache, keine Service Worker.** `<a download>` scheitert mit „Netzwerkfehler“:
  Chromes Download-Weg übernimmt die Ausnahme nicht. Dateien aus dem Lern-Modus deshalb immer per
  `fetch`, gespeichert über `showSaveFilePicker()`.

### Kopplung

Die Seite erzeugt 6 Zeichen ohne Verwechsler wie 0/O, das Handy zeigt sie mit „Bist das du?“. Nach
Ja setzt es einen Sitzungsschlüssel als Cookie (32 Zufallsbytes, `Secure`, `HttpOnly`,
`SameSite=Strict`). Es gibt eine Sitzung; sie endet mit dem Modus. Kotlin prüft sie vor jeder Route
außer Seitendateien und Kopplung, noch vor dem Lesen des Körpers: ohne Sitzung 403.

### Routen

| Route                                     | Zweck                                                        |
|-------------------------------------------|--------------------------------------------------------------|
| `POST /kopplung/<code>`                   | Kopplung; wartet bis 60 s auf Ja oder Nein                   |
| `GET /info`                               | Version der App                                              |
| `GET /fotos/index`                        | JSON je Foto: `id`, Zeit, Werte, Größe                       |
| `GET /fotos/batch?ab=<id>`                | Fotos ab `id` bis 16 MiB als `multipart/form-data`           |
| `GET /fotos.db`                           | ganze Foto-Datenbank (`VACUUM INTO`), etwa 375 MB            |
| `GET /archiv`, `PUT /archiv`              | Dateinamen der hochgeladenen Archivfotos; ein Archivfoto     |
| `GET /netze/leser`, `GET /netze/leser/aktiv` | Netze ohne Gewichte; Gewichte des aktiven                 |
| `PUT /netze/leser`                        | neues Netz samt Kennzahlen vorschlagen                       |

### Fotos zur Trainingsseite

- **Index plus Stapel nach Bytegrenze,** weder 340 MB am Stück noch 1.500 Einzelabrufe. Chrome
  zerlegt den Stapel nativ mit `formData()`; jeder Teil trägt `filename`, sonst käme er als Text an
  und die Bytes gingen verloren. Die Seite cacht je `id` in OPFS, holt nur Fehlendes und entfernt,
  was im Index fehlt.
- **Kotlin liest `fotos.db` selbst** über die Plattform-SQLite, nur lesend, und streamt Foto für
  Foto. Zwei SQLite-Kopien im selben Prozess sehen ihre Sperren gegenseitig nicht; expo-sqlite
  schreibt mit Rollback-Journal. Deshalb `OPEN_READONLY` (rollt kein Journal zurück) und ein leerer
  Fehler-Handler — Androids Standard löscht die Datei bei vermuteter Beschädigung. Ein Stapel
  während einer Aufnahme kann scheitern; der nächste Abgleich holt nach.
- **Archivfotos hochladen:** Die Seite liest die Erfassungstabellen selbst und schickt die Werte
  je Foto mit; das Handy bekommt keinen CSV-Parser. Es liest die EXIF-Zeit, verkleinert wie bei der
  Aufnahme und nimmt sonst einen Messpunkt derselben Zeit. Gemessen 0,37 s je Foto, das ganze
  Archiv etwa 9 min.
- **Foto-Datenbank herunterladen:** Sicherung und Quelle, um die Fotos des Handys am Mac nach
  `daten/nachlernen/` zu holen.

### Netze

- **Tabelle `netz` in der Hauptdatenbank:** Art, Trainingszeit, höchste verwendete `foto.id`,
  Kennzahlen, Versionen, Gewichte, aktiv (höchstens eins je Art). Je Art bleiben das aktive und die
  5 neuesten. Sie gehen in die Datensicherung, je Netz 0,5 MB: so bleibt sie unter der
  25-MB-Grenze des Google-Backups. `einspielen()` übernimmt keine Netze.
- **Prüfung vor der Übernahme:** Die Seite hält 20 % der Fotos per Hash der Aufnahmezeit zurück,
  bei jedem Training dieselben, und misst dort klassisch, aktives und neues Netz (gelesen,
  richtig, falsch, still falsch). Das Handy misst nicht nach (kostete etwa 15 min), es prüft die
  Kennzahlen: still falsch nicht mehr **und** gelesen nicht weniger als das aktive Netz, ohne Netz
  als klassisch. Eine Verletzung warnt rot, Übernehmen bleibt möglich; gespeichert wird erst auf
  Tipp.
- **Neue Fotos zählen** über `foto.id` größer als die höchste, die ein Netz verwendet hat, nicht
  über Zeiten: ein Archivfoto trägt eine alte EXIF-Zeit.

## Lokal auf dem Mac

- Docker Desktop mit Rosetta-Emulation für amd64
- Android-Emulator (Kommandozeilenwerkzeuge oder Android Studio)
- Android-Handy: Installation aus unbekannten Quellen erlauben
- Mac und Handy im selben WLAN (`make serve-apk`, Lern-Modus)
- Chrome für die Trainingsseite des Lern-Modus
