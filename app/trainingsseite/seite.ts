// Dünn halten: jede Änderung hier kostet einen APK-Build. Logik gehört in getestete Module.
import { hochladen, tabellenLesen } from './archiv';
import { abgleichen, opfs } from './fotos';
import { kopplungscode } from './kopplung';
import { holen, senden, testBegleitdaten } from './netze';

const KOPPLUNG_FEHLER: Record<number, string> = {
  403: 'auf dem Handy abgelehnt', 408: 'auf dem Handy nicht beantwortet (60 s)', 409: 'eine andere Kopplung läuft', 503: 'Lern-Modus beendet',
};

async function pruefen(liste: string, name: string, probe: () => [boolean, string] | Promise<[boolean, string]>) {
  let ok: boolean, text: string;
  try { [ok, text] = await probe(); } catch (error) { [ok, text] = [false, String(error)]; }
  const listItem = document.createElement('li');
  listItem.textContent = `${ok ? '✅' : '❌'} ${name}: ${text}`;
  document.getElementById(liste)!.append(listItem);
}

async function voraussetzungen() {
  const v = 'voraussetzungen';
  await pruefen(v, 'isSecureContext', () => [isSecureContext, String(isSecureContext)]);
  await pruefen(v, 'crossOriginIsolated', () => [crossOriginIsolated, String(crossOriginIsolated)]);
  await pruefen(v, 'WebGPU-Adapter', async () => {
    const gpu = (navigator as any).gpu;
    if (!gpu) return [false, 'navigator.gpu fehlt'];
    const adapter = await gpu.requestAdapter();
    if (!adapter) return [false, 'requestAdapter() liefert null'];
    return [true, [adapter.info?.vendor, adapter.info?.architecture].filter(Boolean).join(' ') || 'vorhanden'];
  });
  await pruefen(v, 'OPFS', async () => {
    const ordner = await navigator.storage.getDirectory();
    const datei = await ordner.getFileHandle('probe', { create: true });
    const schreiben = await datei.createWritable();
    await schreiben.write('ok');
    await schreiben.close();
    const gelesen = await (await datei.getFile()).text();
    await ordner.removeEntry('probe');
    const { quota = 0 } = await navigator.storage.estimate();
    return [gelesen === 'ok', `schreiben und lesen ${gelesen === 'ok' ? 'geht' : 'scheitert'}, Kontingent ${Math.round(quota / 1e6)} MB`];
  });
}

// Ohne Sitzung antwortet das Handy außer auf die Seite und die Kopplung mit 403.
async function sitzung(): Promise<[boolean, string]> {
  if ((await fetch('/info')).status !== 403) return [true, 'besteht'];
  const code = kopplungscode();
  const anzeige = document.getElementById('code')!;
  anzeige.textContent = `Auf dem Handy bestätigen: ${code}`;
  try {
    const res = await fetch(`/kopplung/${code}`, { method: 'POST' });
    return res.ok ? [true, `gekoppelt mit ${code}`] : [false, `${KOPPLUNG_FEHLER[res.status] ?? `HTTP ${res.status}`}; Seite neu laden für einen neuen Versuch`];
  } finally {
    anzeige.textContent = '';
  }
}

async function verbindung() {
  const v = 'verbindung';
  await pruefen(v, 'Sitzung', sitzung);
  await pruefen(v, 'App', async () => {
    const response = await fetch('/info');
    return [response.ok, response.ok ? `Version ${(await response.json()).version}` : `HTTP ${response.status}`];
  });
  await pruefen(v, 'Bytes hin und zurück', async () => {
    const hin = new Uint8Array(1 << 20);
    // getRandomValues füllt höchstens 64 KiB je Aufruf
    for (let i = 0; i < hin.length; i += 65536) crypto.getRandomValues(hin.subarray(i, i + 65536));
    const start = performance.now();
    const response = await fetch('/echo', { method: 'PUT', body: hin });
    if (!response.ok) return [false, `HTTP ${response.status}`];
    const zurueck = new Uint8Array(await response.arrayBuffer());
    const gleich = zurueck.length === hin.length && zurueck.every((byte, i) => byte === hin[i]);
    return [gleich, `1 MB ${gleich ? 'gleich' : 'verändert'}, ${Math.round(performance.now() - start)} ms`];
  });
}

function archiv() {
  const knopf = document.getElementById('hochladen') as HTMLButtonElement;
  const stand = document.getElementById('archivstand')!;
  const eingabe = (id: string) => [...(document.getElementById(id) as HTMLInputElement).files ?? []];
  knopf.onclick = async () => {
    knopf.disabled = true;
    const start = performance.now();
    await pruefen('archiv', 'Archiv', async () => {
      const fotos = eingabe('archivordner');
      if (!fotos.length) return [false, 'erst den Ordner wählen'];
      // Wie tools/training.ts: Die Handerfassung überschreibt die übrigen Tabellen.
      const tabellen = eingabe('tabellen').sort((first, second) => Number(first.name === 'handerfassung.csv') - Number(second.name === 'handerfassung.csv'));
      const labels = tabellenLesen(await Promise.all(tabellen.map((tabelle) => tabelle.text())));
      const max = Number((document.getElementById('hoechstens') as HTMLInputElement).value) || Infinity;
      const bilanz = await hochladen(fetch, fotos, labels, max, (hochgeladen, gesamt) => (stand.textContent = `${hochgeladen} von ${gesamt} hochgeladen`));
      const neu = bilanz.tabelle + bilanz.unlesbar + bilanz.messpunkt + bilanz.keine;
      const seconds = ((performance.now() - start) / 1000).toFixed(1);
      return [!bilanz.abgelehnt.length, `${neu} neu (Werte aus Tabelle ${bilanz.tabelle}, unlesbar ${bilanz.unlesbar}, `
        + `aus Messpunkt ${bilanz.messpunkt}, ohne ${bilanz.keine}), ${bilanz.schonDa} schon da, ${bilanz.offen} noch offen, ${seconds} s${bilanz.abgelehnt.length ? `; abgelehnt: ${bilanz.abgelehnt.join('; ')}` : ''}`];
    });
    stand.textContent = '';
    knopf.disabled = false;
  };
}

function fotos() {
  const knopf = document.getElementById('abgleichen') as HTMLButtonElement;
  const stand = document.getElementById('stand')!;
  knopf.onclick = async () => {
    knopf.disabled = true;
    const start = performance.now();
    await pruefen('fotos', 'Abgleich', async () => {
      const abgleich = await abgleichen(fetch, await opfs(), (geladen, gesamt) => (stand.textContent = `${geladen} von ${gesamt} geladen`));
      const seconds = ((performance.now() - start) / 1000).toFixed(1);
      return [true, `${abgleich.index.length} auf dem Handy, ${abgleich.geladen} neu geladen (${(abgleich.bytes / 1e6).toFixed(1)} MB, ${seconds} s), `
        + `${abgleich.entfernt} entfernt`];
    });
    stand.textContent = '';
    knopf.disabled = false;
  };
  sichern();
}

// Kein <a download>: Chromes Download-Weg übernimmt die weggeklickte Zertifikatswarnung nicht und
// bricht mit „Netzwerkfehler“ ab; fetch() aus der Seite trägt.
function sichern() {
  const knopf = document.getElementById('sichern') as HTMLButtonElement;
  const stand = document.getElementById('sicherungsstand')!;
  knopf.onclick = async () => {
    let ziel: FileSystemFileHandle;
    try {
      // Vor dem ersten await: der Dialog braucht den Klick als Nutzergeste.
      ziel = await (window as any).showSaveFilePicker({ suggestedName: 'fotos.db' });
    } catch {
      return; // Dialog abgebrochen
    }
    knopf.disabled = true;
    await pruefen('fotos', 'Foto-Datenbank', async () => {
      stand.textContent = 'Handy legt die Kopie an …';
      const response = await fetch('/fotos.db');
      if (!response.ok || !response.body) return [false, `HTTP ${response.status}`];
      const gesamt = Number(response.headers.get('content-length'));
      let receivedBytes = 0;
      const zaehlen = new TransformStream<Uint8Array, Uint8Array>({
        transform(teil, controller) {
          stand.textContent = `${((receivedBytes += teil.length) / 1e6).toFixed(0)} von ${(gesamt / 1e6).toFixed(0)} MB`;
          controller.enqueue(teil);
        },
      });
      await response.body.pipeThrough(zaehlen).pipeTo(await ziel.createWritable());
      return [receivedBytes === gesamt, `${(receivedBytes / 1e6).toFixed(1)} MB gespeichert als ${ziel.name}`];
    });
    stand.textContent = '';
    knopf.disabled = false;
  };
}

function netze() {
  const liste = 'netzliste';
  (document.getElementById('netze') as HTMLButtonElement).onclick = () => pruefen(liste, 'Netze', async () => {
    const { netze, aktiv } = await holen(fetch, 'leser');
    return [true, `${netze.length} auf dem Handy, aktiv: ${aktiv ? `#${aktiv.netz.id} vom ${aktiv.netz.zeit}, ${aktiv.gewichte.length} Byte geholt` : 'klassisch'}`];
  });
  const testnetz = document.getElementById('testnetz') as HTMLInputElement;
  for (const besser of [true, false]) {
    (document.getElementById(besser ? 'besser' : 'schlechter') as HTMLButtonElement).onclick = () => pruefen(liste, 'Testnetz senden', async () => {
      const datei = testnetz.files?.[0];
      if (!datei) return [false, 'erst eine Datei wählen'];
      const { aktiv } = await holen(fetch, 'leser');
      const { grund } = await senden(fetch, 'leser', new Uint8Array(await datei.arrayBuffer()), testBegleitdaten(aktiv?.netz ?? null, besser));
      return [true, grund ? `Handy warnt: ${grund}` : 'auf dem Handy „Übernehmen“ tippen'];
    });
  }
}

voraussetzungen();
verbindung();
archiv();
fotos();
netze();
