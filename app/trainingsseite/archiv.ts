// Archivfotos vom Mac aufs Handy: Die Seite liest die Tabellen, das Handy bekommt die Werte je Foto.
import { KOPFZEILE, type Begleitdaten, type Quelle, type Werte } from '../src/archiv';
import { abrufen } from './fotos';

/** Dateiname → Werte, `null` bei „unlesbar“; Zeilen mit unvollständigen Werten fehlen. Spätere Tabellen gehen vor. */
export function tabellenLesen(tabellen: string[]): Map<string, Werte | null> {
  const labels = new Map<string, Werte | null>();
  for (const text of tabellen) {
    const [kopf, ...zeilen] = text.trim().split(/\r?\n/).map((zeile) => zeile.split(',').map((feld) => feld.trim()));
    if (!['datei', 'sys', 'dia', 'puls'].every((spalte) => kopf.includes(spalte))) throw new Error(`table without columns datei, sys, dia, puls: ${kopf.join(',')}`);
    for (const zeile of zeilen) {
      const datensatz = Object.fromEntries(kopf.map((spalte, i) => [spalte, zeile[i] ?? '']));
      if (!datensatz.datei) continue;
      if (datensatz.unlesbar === 'True') labels.set(datensatz.datei, null);
      else if (datensatz.sys && datensatz.dia && datensatz.puls)
        labels.set(datensatz.datei, [Number(datensatz.sys), Number(datensatz.dia), Number(datensatz.puls)]);
    }
  }
  return labels;
}

export type Bilanz = Record<Quelle, number> & { schonDa: number; abgelehnt: string[]; offen: number };

/**
 * Lädt höchstens `max` Fotos hoch, die das Handy noch nicht hat, nach Namen sortiert und nacheinander. Abbruch und
 * Wiederholung kosten nichts: Was schon da ist, geht nicht noch einmal über das Netz. 422 überspringt das Foto.
 */
export async function hochladen(holen: typeof fetch, fotos: File[], labels: Map<string, Werte | null>, max = Infinity,
  fortschritt?: (hochgeladen: number, gesamt: number) => void): Promise<Bilanz> {
  const vorhanden = new Set<string>(await (await abrufen(holen, '/archiv')).json());
  const jpegs = fotos.filter((datei) => /\.jpe?g$/i.test(datei.name));
  const fehlend = jpegs.filter((datei) => !vorhanden.has(datei.name)).sort((first, second) => (first.name < second.name ? -1 : 1));
  const auswahl = fehlend.slice(0, max);
  const bilanz: Bilanz = {
    tabelle: 0, unlesbar: 0, messpunkt: 0, keine: 0, schonDa: jpegs.length - fehlend.length, abgelehnt: [], offen: fehlend.length - auswahl.length,
  };
  for (const [i, foto] of auswahl.entries()) {
    const kopf: Begleitdaten = { datei: foto.name, nr: i + 1, gesamt: auswahl.length, ...(labels.has(foto.name) && { werte: labels.get(foto.name) }) };
    // Kopfzeilen tragen nur Latin-1; als \u-Escape bleibt das JSON gleich.
    const json = JSON.stringify(kopf).replace(/[\u007f-\uffff]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
    const response = await holen('/archiv', { method: 'PUT', body: foto, headers: { [KOPFZEILE]: json, 'content-type': 'image/jpeg' } });
    if (response.status === 422) bilanz.abgelehnt.push(`${foto.name}: ${(await response.json()).fehler}`);
    else if (response.status === 200) bilanz.schonDa++;
    else if (response.status === 201) bilanz[(await response.json()).quelle as Quelle]++;
    else throw new Error(`PUT /archiv ${foto.name}: HTTP ${response.status} ${await response.text()}`);
    fortschritt?.(i + 1, auswahl.length);
  }
  return bilanz;
}
