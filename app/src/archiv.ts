// Archivfotos von der Trainingsseite annehmen: Begleitdaten prüfen, Werte wählen.
export type Werte = [sys: number, dia: number, puls: number];

/** `werte` fehlt: keine Zeile in den Tabellen; `null`: dort „unlesbar“. `nr` von `gesamt` zählt die Seite. */
export type Begleitdaten = { datei: string; werte?: Werte | null; nr: number; gesamt: number };

export type Quelle = 'tabelle' | 'unlesbar' | 'messpunkt' | 'keine';

/** Kopfzeile beim Hochladen, das JPEG ist der Körper. */
export const KOPFZEILE = 'x-foto';

export function parseBegleitdaten(kopf: string | undefined): Begleitdaten {
  if (!kopf) throw new Error(`header ${KOPFZEILE} missing`);
  const begleitdaten = JSON.parse(kopf);
  const zahl = (value: unknown) => Number.isInteger(value) && (value as number) > 0;
  const ok = typeof begleitdaten?.datei === 'string' && /^[^/\\]+$/.test(begleitdaten.datei)
    && zahl(begleitdaten.nr) && zahl(begleitdaten.gesamt) && begleitdaten.nr <= begleitdaten.gesamt
    && (begleitdaten.werte === undefined || begleitdaten.werte === null
      || (Array.isArray(begleitdaten.werte) && begleitdaten.werte.length === 3 && begleitdaten.werte.every(zahl)));
  if (!ok) throw new Error(`header ${KOPFZEILE} malformed`);
  return begleitdaten;
}

/** Werte aus den Tabellen gehen vor, sonst genau ein Messpunkt derselben Zeit, sonst keine. */
export function werteWaehlen({ werte }: Begleitdaten, messpunkte: { sys: number; dia: number; puls: number }[]): { werte: Werte | null; quelle: Quelle } {
  if (werte !== undefined) return { werte, quelle: werte ? 'tabelle' : 'unlesbar' };
  if (messpunkte.length !== 1) return { werte: null, quelle: 'keine' };
  const [{ sys, dia, puls }] = messpunkte;
  return { werte: [sys, dia, puls], quelle: 'messpunkt' };
}
