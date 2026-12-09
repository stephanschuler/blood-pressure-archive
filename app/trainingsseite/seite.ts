// Dünn halten: jede Änderung hier kostet einen APK-Build. Logik gehört in getestete Module.
import { hochladen, tabellenLesen } from './archiv';
import type { Netz } from '../src/datenbank';
import { fromBytes, toBytes } from '../src/erkennung/ziffernleser';
import { zaehlungText, type Kennzahlen, type Zaehlung } from '../src/netze';
import { abgleichen, abrufen, opfs, type Foto } from './fotos';
import { geraet, trainGpu } from './gpu';
import { kopplungscode } from './kopplung';
import { trainieren, type Ergebnis, type Helfer, type Nachricht } from './lernen';
import { holen, senden, testBegleitdaten } from './netze';

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const zahl = (value: number) => value.toLocaleString('de-DE');
const datum = (zeit: string) =>
  new Date(zeit).toLocaleString('de-DE', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const KOPPLUNG_FEHLER: Record<number, string> = {
  403: 'auf dem Handy abgelehnt', 408: 'auf dem Handy nicht beantwortet (60 s)', 409: 'eine andere Kopplung läuft', 503: 'Lern-Modus beendet',
};

/** Hängt eine Statuszeile an; mit `nurFehler` nur, wenn die Probe scheitert. */
async function pruefen(liste: HTMLElement, name: string, probe: () => [boolean, string] | Promise<[boolean, string]>, nurFehler = false) {
  let ok: boolean, text: string;
  try { [ok, text] = await probe(); } catch (error) { [ok, text] = [false, String(error)]; }
  if (ok && nurFehler) return ok;
  const listItem = document.createElement('li');
  listItem.className = ok ? 'ok' : 'fehler';
  listItem.textContent = `${name}: ${text}`;
  liste.append(listItem);
  return ok;
}

function voraussetzungen() {
  const block = element('voraussetzungen'), liste = block.querySelector('ul')!;
  const pruefungen = [
    pruefen(liste, 'Sicherer Kontext', () => [isSecureContext, 'die Seite muss über https geladen sein'], true),
    pruefen(liste, 'crossOriginIsolated', () => [crossOriginIsolated, 'ohne ihn rechnet das Training nicht auf mehreren Kernen; Seite neu laden'], true),
    pruefen(liste, 'Speicher im Browser (OPFS)', async () => {
      const ordner = await navigator.storage.getDirectory();
      const datei = await ordner.getFileHandle('probe', { create: true });
      const schreiben = await datei.createWritable();
      await schreiben.write('ok');
      await schreiben.close();
      const gelesen = await (await datei.getFile()).text();
      await ordner.removeEntry('probe');
      return [gelesen === 'ok', 'schreiben und lesen scheitert'];
    }, true),
  ];
  for (const pruefung of pruefungen) pruefung.then((ok) => (block.hidden &&= ok));
}

function zeige(seite: string) {
  document.querySelectorAll<HTMLElement>('main section').forEach((section) => (section.hidden = section.dataset.seite !== seite));
  document.querySelectorAll<HTMLElement>('nav a').forEach((link) => link.classList.toggle('an', link.dataset.seite === seite));
}

// Ohne Sitzung antwortet das Handy außer auf die Seite und die Kopplung mit 403. Solange gekoppelt wird,
// bleiben Menü und Seiten verborgen.
async function sitzung(): Promise<string | null> {
  if ((await fetch('/info')).status !== 403) return 'besteht';
  const code = kopplungscode();
  element('code').textContent = code;
  element('kopplung').hidden = false;
  const response = await fetch(`/kopplung/${code}`, { method: 'POST' }).catch(() => null);
  if (response?.ok) {
    element('kopplung').hidden = true;
    return `gekoppelt mit ${code}`;
  }
  element('ladekreis').hidden = true;
  const fehler = element('kopplungsfehler');
  fehler.textContent = `Nicht gekoppelt: ${response ? KOPPLUNG_FEHLER[response.status] ?? `HTTP ${response.status}` : 'Handy nicht erreichbar'}. Seite neu laden für einen neuen Versuch.`;
  fehler.hidden = false;
  return null;
}

async function verbindung() {
  const gekoppelt = await sitzung();
  if (!gekoppelt) return;
  element('menu').classList.remove('gesperrt');
  element('chip').hidden = false;
  zeige('verbindung');
  const liste = element('verbindung');
  await pruefen(liste, 'Sitzung', () => [true, gekoppelt]);
  await pruefen(liste, 'App', async () => {
    const response = await fetch('/info');
    if (!response.ok) return [false, `HTTP ${response.status}`];
    const { version } = await response.json();
    element('f-app').textContent = version;
    return [true, `Version ${version}`];
  });
  await pruefen(liste, 'Bytes hin und zurück', async () => {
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
  await stand();
}

/** Zahlen im Menü, Fuß und Netzliste; nach jeder Aktion neu. */
async function stand() {
  try {
    const [archiv, index, netze, hier] = await Promise.all([
      abrufen(fetch, '/archiv').then((response) => response.json() as Promise<string[]>),
      abrufen(fetch, '/fotos/index').then((response) => response.json() as Promise<Foto[]>),
      abrufen(fetch, '/netze/leser').then((response) => response.json() as Promise<Netz[]>),
      opfs().then((ablage) => ablage.ids()),
    ]);
    const lokal = new Set(hier);
    const imBrowser = index.filter((foto) => lokal.has(foto.id));
    // Wie zaehlenNeueFotos() in der App: neu ist, was nach dem höchsten `bis` kam.
    const bis = Math.max(0, ...netze.map((netz) => netz.bis));
    const aktiv = netze.find((netz) => netz.aktiv);
    element('n-archiv').textContent = `${zahl(archiv.length)} Archivfotos hochgeladen`;
    element('n-fotos').textContent = `${zahl(index.length)} Fotos, ${imBrowser.length === index.length ? 'alle hier' : `${zahl(imBrowser.length)} hier`}`;
    element('n-training').textContent = `${zahl(index.filter((foto) => foto.id > bis).length)} neue Fotos seit dem Training`;
    element('n-netze').textContent = `${netze.length} auf dem Handy, ${aktiv ? 'eines aktiv' : 'keines aktiv'}`;
    element('f-netz').textContent = aktiv ? `Netz vom ${datum(aktiv.zeit)}` : 'klassisch';
    element('f-browser').textContent = `${zahl(imBrowser.length)} Fotos · ${zahl(Math.round(imBrowser.reduce((sum, foto) => sum + foto.size, 0) / 1e6))} MB`;
    const wahl = (titel: string, text: string, an: boolean) => {
      const container = document.createElement('div');
      container.className = an ? 'wahl an' : 'wahl';
      container.append(Object.assign(document.createElement('b'), { textContent: titel }), Object.assign(document.createElement('span'), { textContent: text }));
      return container;
    };
    element('netzliste').replaceChildren(wahl('Klassisch', 'ohne Netz', !aktiv), ...netze.map((netz) => {
      const kennzahlen = netz.kennzahlen as Kennzahlen;
      return wahl(`Netz vom ${datum(netz.zeit)}${kennzahlen.test ? ' (Test)' : ''}`, zaehlungText(kennzahlen.neu, kennzahlen.fotos), netz.aktiv);
    }));
  } catch (error) {
    console.warn('status refresh failed', error);
  }
}

function dateiwahl() {
  document.querySelectorAll<HTMLInputElement>('label.feld input').forEach((eingabe) => (eingabe.onchange = () => {
    const dateien = [...eingabe.files ?? []];
    eingabe.parentElement!.querySelector('span')!.textContent =
      !dateien.length ? 'keine gewählt' : dateien.length === 1 ? dateien[0].name : `${zahl(dateien.length)} Dateien`;
  }));
}

function archiv() {
  const knopf = element<HTMLButtonElement>('hochladen');
  const anzeige = element('archivstand');
  const eingabe = (id: string) => [...element<HTMLInputElement>(id).files ?? []];
  knopf.onclick = async () => {
    knopf.disabled = true;
    const start = performance.now();
    await pruefen(element('archiv'), 'Archiv', async () => {
      const fotos = eingabe('archivordner');
      if (!fotos.length) return [false, 'erst den Ordner wählen'];
      // Wie tools/training.ts: Die Handerfassung überschreibt die übrigen Tabellen.
      const tabellen = eingabe('tabellen').sort((first, second) => Number(first.name === 'handerfassung.csv') - Number(second.name === 'handerfassung.csv'));
      const labels = tabellenLesen(await Promise.all(tabellen.map((tabelle) => tabelle.text())));
      const max = Number(element<HTMLInputElement>('hoechstens').value) || Infinity;
      const bilanz = await hochladen(fetch, fotos, labels, max, (hochgeladen, gesamt) => (anzeige.textContent = `${hochgeladen} von ${gesamt} hochgeladen`));
      const neu = bilanz.tabelle + bilanz.unlesbar + bilanz.messpunkt + bilanz.keine;
      const seconds = ((performance.now() - start) / 1000).toFixed(1);
      return [!bilanz.abgelehnt.length, `${neu} neu (Werte aus Tabelle ${bilanz.tabelle}, unlesbar ${bilanz.unlesbar}, `
        + `aus Messpunkt ${bilanz.messpunkt}, ohne ${bilanz.keine}), ${bilanz.schonDa} schon da, ${bilanz.offen} noch offen, ${seconds} s${bilanz.abgelehnt.length ? `; abgelehnt: ${bilanz.abgelehnt.join('; ')}` : ''}`];
    });
    anzeige.textContent = '';
    knopf.disabled = false;
    await stand();
  };
}

function fotos() {
  const knopf = element<HTMLButtonElement>('abgleichen');
  const anzeige = element('stand');
  knopf.onclick = async () => {
    knopf.disabled = true;
    const start = performance.now();
    await pruefen(element('fotos'), 'Abgleich', async () => {
      const abgleich = await abgleichen(fetch, await opfs(), (geladen, gesamt) => (anzeige.textContent = `${geladen} von ${gesamt} geladen`));
      const seconds = ((performance.now() - start) / 1000).toFixed(1);
      return [true, `${abgleich.index.length} auf dem Handy, ${abgleich.geladen} neu geladen (${(abgleich.bytes / 1e6).toFixed(1)} MB, ${seconds} s), `
        + `${abgleich.entfernt} entfernt`];
    });
    anzeige.textContent = '';
    knopf.disabled = false;
    await stand();
  };
  sichern();
}

// Kein <a download>: Chromes Download-Weg übernimmt die weggeklickte Zertifikatswarnung nicht und
// bricht mit „Netzwerkfehler“ ab; fetch() aus der Seite trägt.
function sichern() {
  const knopf = element<HTMLButtonElement>('sichern');
  const anzeige = element('sicherungsstand');
  knopf.onclick = async () => {
    let ziel: FileSystemFileHandle;
    try {
      // Vor dem ersten await: der Dialog braucht den Klick als Nutzergeste.
      ziel = await (window as any).showSaveFilePicker({ suggestedName: 'fotos.db' });
    } catch {
      return; // Dialog abgebrochen
    }
    knopf.disabled = true;
    await pruefen(element('fotos'), 'Foto-Datenbank', async () => {
      anzeige.textContent = 'Handy legt die Kopie an …';
      const response = await fetch('/fotos.db');
      if (!response.ok || !response.body) return [false, `HTTP ${response.status}`];
      const gesamt = Number(response.headers.get('content-length'));
      let receivedBytes = 0;
      const zaehlen = new TransformStream<Uint8Array, Uint8Array>({
        transform(teil, controller) {
          anzeige.textContent = `${((receivedBytes += teil.length) / 1e6).toFixed(0)} von ${(gesamt / 1e6).toFixed(0)} MB`;
          controller.enqueue(teil);
        },
      });
      await response.body.pipeThrough(zaehlen).pipeTo(await ziel.createWritable());
      return [receivedBytes === gesamt, `${(receivedBytes / 1e6).toFixed(1)} MB gespeichert als ${ziel.name}`];
    });
    anzeige.textContent = '';
    knopf.disabled = false;
  };
}

function netze() {
  const testnetz = element<HTMLInputElement>('testnetz');
  for (const besser of [true, false]) {
    element<HTMLButtonElement>(besser ? 'besser' : 'schlechter').onclick = async () => {
      await pruefen(element('netzstand'), 'Testnetz senden', async () => {
        const datei = testnetz.files?.[0];
        if (!datei) return [false, 'erst eine Datei wählen'];
        const { aktiv } = await holen(fetch, 'leser');
        const { grund } = await senden(fetch, 'leser', new Uint8Array(await datei.arrayBuffer()), testBegleitdaten(aktiv?.netz ?? null, besser));
        return [true, grund ? `Handy warnt: ${grund}` : 'auf dem Handy „Übernehmen“ tippen'];
      });
      await stand();
    };
  }
}

function helfer(): Helfer & { beenden(): void } {
  const worker = new Worker('worker.js');
  const rufen = <T>(nachricht: Nachricht) => new Promise<T>((ok, fehler) => {
    worker.onmessage = ({ data }) => ('fehler' in data ? fehler(new Error(data.fehler)) : ok(data.ergebnis));
    worker.onerror = (event) => fehler(new Error(event.message));
    worker.postMessage(nachricht);
  });
  return {
    vorbereiten: (jpeg) => rufen({ art: 'vorbereiten', jpeg }),
    laden: (patches, targets) => rufen({ art: 'laden', patches, targets }),
    rechne: (auftrag) => rufen({ art: 'schritt', auftrag }),
    beenden: () => worker.terminate(),
  };
}

function ergebnisTabelle(kennzahlen: Kennzahlen) {
  const zeilen: [string, Zaehlung][] = [
    ['klassisch', kennzahlen.klassisch], ...(kennzahlen.aktiv ? [[`aktives Netz`, kennzahlen.aktiv] as [string, Zaehlung]] : []), ['neues Netz', kennzahlen.neu],
  ];
  const tabelle = document.createElement('table');
  tabelle.innerHTML = `<tr><th>${zahl(kennzahlen.fotos)} Fotos</th><th>gelesen</th><th>richtig</th><th>falsch</th><th>still falsch</th></tr>`
    + zeilen.map(([name, zaehlung]) =>
      `<tr><td>${name}</td><td>${zaehlung.gelesen}</td><td>${zaehlung.richtig}</td><td>${zaehlung.falsch}</td><td>${zaehlung.stillFalsch}</td></tr>`).join('');
  element('ergebnis').replaceChildren(tabelle);
}

function training() {
  const knopf = element<HTMLButtonElement>('trainieren');
  const sendeknopf = element<HTMLButtonElement>('senden');
  const anzeige = element('trainingsstand');
  const weg = element<HTMLSelectElement>('weg');
  let ergebnis: Ergebnis | null = null;
  navigator.gpu?.requestAdapter().catch(() => null).then((adapter) => {
    if (adapter) [weg.options[0].disabled, weg.value] = [false, 'gpu'];
  });
  knopf.onclick = async () => {
    knopf.disabled = sendeknopf.disabled = true;
    const start = performance.now();
    // Chrome drosselt einen verborgenen Tab: die verborgene Zeit gehört zur Deutung der Dauer.
    let verborgen = 0, seit = performance.now();
    const sichtbarkeit = () => (document.hidden ? (seit = performance.now()) : (verborgen += performance.now() - seit));
    document.addEventListener('visibilitychange', sichtbarkeit);
    await pruefen(element('training'), 'Training', async () => {
      const ablage = await opfs();
      const { index } = await abgleichen(fetch, ablage, (geladen, gesamt) => (anzeige.textContent = `Fotos: ${geladen} von ${gesamt} geladen`));
      const abgleich = performance.now() - start;
      const { aktiv } = await holen(fetch, 'leser');
      const gpu = weg.value === 'gpu';
      const device = gpu ? await geraet() : null;
      if (gpu && !device) return [false, 'keine GPU über WebGPU; auf CPU umschalten'];
      // ponytail: 8 Worker wie gemessen (tools/training.ts … 8); mehr erst nach eigener Messung der BatchNorm je Worker
      const pool = Array.from({ length: Math.min(8, navigator.hardwareConcurrency || 4) }, helfer);
      try {
        ergebnis = await trainieren({
          index, lesen: ablage.lesen, helfer: pool, seed: (Math.random() * 2 ** 32) >>> 0,
          gpu: device ? (patches, targets, seed, options) => trainGpu(device, patches, targets, seed, options) : undefined,
          aktiv: aktiv && { id: aktiv.netz.id, netz: fromBytes(aktiv.gewichte) }, fortschritt: (text) => (anzeige.textContent = text),
        });
      } finally {
        pool.forEach((worker) => worker.beenden());
        device?.destroy();
      }
      ergebnisTabelle(ergebnis.begleit.kennzahlen);
      if (document.hidden) verborgen += performance.now() - seit;
      const minuten = (milliseconds: number) => (milliseconds / 60000).toFixed(1).replace('.', ',');
      const { vorbereiten, training, messen } = ergebnis.milliseconds;
      return [true, `${zahl(ergebnis.lernfotos)} Fotos gelernt (${zahl(ergebnis.felder)} Ziffernfelder), ${minuten(performance.now() - start)} min: `
        + `Abgleich ${minuten(abgleich)}, Vorbereiten ${minuten(vorbereiten)}, Training auf ${gpu ? 'GPU' : 'CPU'} ${minuten(training)}, Messen ${minuten(messen)} min; `
        + `Tab verborgen ${minuten(verborgen)} min`];
    });
    document.removeEventListener('visibilitychange', sichtbarkeit);
    anzeige.textContent = '';
    knopf.disabled = false;
    sendeknopf.disabled = !ergebnis;
    await stand();
  };
  sendeknopf.onclick = async () => {
    await pruefen(element('training'), 'Senden', async () => {
      const { grund } = await senden(fetch, 'leser', toBytes(ergebnis!.netz), ergebnis!.begleit);
      return [true, grund ? `Handy warnt: ${grund}` : 'auf dem Handy „Übernehmen“ tippen'];
    });
    await stand();
  };
}

document.querySelectorAll<HTMLElement>('nav a').forEach((link) => (link.onclick = () => zeige(link.dataset.seite!)));
element('chip').onclick = () => zeige('verbindung');
dateiwahl();
voraussetzungen();
verbindung().catch((error) => {
  element('kopplung').hidden = false;
  element('ladekreis').hidden = true;
  Object.assign(element('kopplungsfehler'), { hidden: false, textContent: `Handy nicht erreichbar: ${error}. Seite neu laden für einen neuen Versuch.` });
});
archiv();
fotos();
netze();
training();
