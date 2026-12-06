# Erkennung in eigener Worklet-Runtime

`recognize()` in `app/src/foto.ts` übergibt die JPEG-Bytes per `runOnRuntimeAsync` an eigene
Runtimes von `react-native-worklets` (Bundle Mode), je Runtime ein Thread. Die Erkennung braucht je
Foto Sekunden; im JS-Thread hing die App bei jedem Tippen, solange weitere Fotos erkannt wurden.

- **`app/src/erkennung/` importiert nichts aus `react-native` oder Expo-Modulen.** Die Runtime
  lädt den Code ein zweites Mal; eine zweite React-Native-Instanz bricht die App.
- **Der Worklet, der die Erkennung aufruft, steht in `src/foto.ts`.** Nur dessen relative Imports
  gibt `app/babel.config.js` frei (`importForwarding.relativePaths`). Anderer Ort: dort eintragen.
- **Verkleinern nacheinander, Lesen höchstens `RUNTIMES` zugleich** (`src/foto.ts`): sonst liegen
  alle Fotos zugleich in voller Größe im Speicher. `src/queue.ts` ruft `recognize()` ohne eigene Kette.
- **Metro-Patch je Metro-Version** (`app/patches/`, aus `react-native-worklets/bundleMode/patches`
  im Worklets-Repo). Nach einem Expo-Update prüfen, ob `npm ci` ihn noch anwendet; ohne ihn bricht
  das Bündeln mit „Failed to get the SHA-1".
- **Argumente kommen als Kopie an, je Objekt einmal serialisiert** (Worklets 0.10.1, aus der Quelle):
  Der JS-Thread merkt sich die Kopie je Objekt in einer `WeakMap`. Daher nie an Ort und Stelle ändern,
  was schon übergeben wurde — etwa Netzgewichte: die Runtime bekäme den alten Stand. Und kein
  `subarray` übergeben: die Kopie umfasst den **ganzen** Puffer dahinter.
- **Modulvariablen in `src/erkennung/` überdauern die Aufrufe derselben Runtime:** `readPhoto()`
  lädt die Gewichte je Netz-`id` nur einmal.
- **Prüfen auf dem Handy:** Die Oberflächentests ersetzen `recognize()` durch eine Attrappe und
  sehen die Runtime nicht.
