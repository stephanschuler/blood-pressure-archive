import { useEffect, useRef, useState } from 'react';

import { hasMesspunkt, insertFoto } from './db';
import type { Reading } from './erkennung/messwerte';
import { discard, jpeg, recognize, type Foto } from './foto';
import type { Messpunkt } from './messung';

export type Offen = { foto: Foto; reading: Reading | null };
/** Ausgang je Foto eines Durchgangs; schonDa: ohne Bestätigung übersprungen, siehe bekannt. */
export type Bilanz = { uebernommen: number; schonDa: number; verworfen: number };
export type Meldung = { titel: string; bilanz: Bilanz };
const LEER: Bilanz = { uebernommen: 0, schonDa: 0, verworfen: 0 };

/** Schon gespeichert, etwa bei einem zweiten Import desselben Fotos: keine Bestätigung nötig. */
const bekannt = (foto: Foto, { values: [sys, dia, puls] }: Reading) =>
  sys !== null && dia !== null && puls !== null && hasMesspunkt({ zeit: foto.zeit.toISOString(), sys, dia, puls });

let fehler: string | null = null;
/** Letzter Fehler der Erkennung oder beim Aufheben eines Fotos seit App-Start: sonst sähe ein Ausfall nur wie schlechtes Lesen aus. */
export const erkennungsfehler = () => fehler;

type Punkt = Omit<Messpunkt, 'id'>;

/**
 * Foto zum Nachlernen aufheben: ein Wert nicht gelesen oder unsicher; mit punkt (übernommen) auch,
 * wenn ein gelesener Wert geändert wurde.
 */
export const behalten = ({ values, uncertain }: Reading, punkt?: Punkt) =>
  values.some((value, i) => value === null || uncertain[i])
  || (!!punkt && [punkt.sys, punkt.dia, punkt.puls].some((confirmedValue, i) => confirmedValue !== values[i]));

/** Ohne punkt (verworfen): ohne Werte, zur Aufnahmezeit. Löscht das Foto erst danach: jpeg() liest es. */
async function aufheben(foto: Foto, punkt?: Punkt) {
  try {
    insertFoto({ zeit: punkt?.zeit ?? foto.zeit.toISOString(), sys: punkt?.sys ?? null, dia: punkt?.dia ?? null, puls: punkt?.puls ?? null, jpeg: await jpeg(foto) });
  } catch (error) {
    fehler = `Foto nicht aufgehoben: ${error}`;
  } finally {
    discard(foto);
  }
}

/** Erkennt alle Fotos sofort und legt sie nacheinander zur Bestätigung vor; onDone nach jedem erledigten. */
export function useQueue(onDone: () => void) {
  const [queue, setQueue] = useState<Foto[]>([]);
  const [gesamt, setGesamt] = useState(0);
  const [offen, setOffen] = useState<Offen | null>(null);
  const [erkannt, setErkannt] = useState(new Set<Foto>());
  const bilanz = useRef(LEER);
  const [meldung, setMeldung] = useState<Meldung | null>(null);
  // Foto in Arbeit; ein Erkennungsergebnis für ein schon verworfenes Foto wird ignoriert
  const active = useRef<Foto | null>(null);
  const readings = useRef(new Map<Foto, Promise<Reading>>());
  const recognizeOnce = (foto: Foto) => {
    let p = readings.current.get(foto);
    if (!p) {
      p = recognize(foto).catch((e) => {
        fehler = String(e);
        return { values: [null, null, null], uncertain: [false, false, false] };
      });
      readings.current.set(foto, p);
      p.then(() => setErkannt((s) => new Set(s).add(foto)));
    }
    return p;
  };

  useEffect(() => {
    queue.forEach(recognizeOnce);
    if (offen || !queue.length) return;
    const foto = queue[0];
    active.current = foto;
    setOffen({ foto, reading: null });
    recognizeOnce(foto).then((reading) => {
      if (active.current !== foto) return;
      if (bekannt(foto, reading)) drop(foto, 'schonDa');
      else setOffen({ foto, reading });
    });
  }, [queue, offen]);

  const drop = (foto: Foto, ausgang: keyof Bilanz, reading: Reading | null = null, punkt?: Punkt) => {
    if (ausgang !== 'schonDa' && reading && behalten(reading, punkt)) aufheben(foto, punkt);
    else discard(foto);
    bilanz.current = { ...bilanz.current, [ausgang]: bilanz.current[ausgang] + 1 };
    if (queue.length === 1) setMeldung({ titel: foto.temporaer ? 'Aufnahme fertig' : 'Import fertig', bilanz: bilanz.current });
    readings.current.delete(foto);
    active.current = null;
    setOffen(null);
    setQueue((q) => q.slice(1));
    onDone();
  };

  return {
    offen,
    nr: gesamt - queue.length + 1,
    gesamt,
    bereit: queue.filter((f) => erkannt.has(f)).length,
    /** punkt: der übernommene Messpunkt, für die Auslöser in behalten(). */
    next: (ausgang: 'uebernommen' | 'verworfen', punkt?: Punkt) => offen && drop(offen.foto, ausgang, offen.reading, punkt),
    meldung,
    quittieren: () => setMeldung(null),
    enqueue: (fotos: Foto[]) => {
      bilanz.current = LEER;
      setMeldung(null);
      setGesamt(fotos.length);
      setErkannt(new Set());
      setQueue(fotos);
    },
  };
}
