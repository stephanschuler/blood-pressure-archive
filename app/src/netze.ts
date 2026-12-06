// Netz von der Trainingsseite annehmen: Begleitdaten prüfen, regelVerletzt() an den Kennzahlen, die der Browser gemessen hat.
import type { NetzArt, Netzeintrag } from './datenbank';
import { FORMAT, fromBytes } from './erkennung/ziffernleser';

/** Wie der Archivtest: falsch = gelesen, aber falsch; still falsch = davon ohne Markierung „unsicher“. */
export type Zaehlung = { gelesen: number; richtig: number; falsch: number; stillFalsch: number };
/** Auf dem zurückgehaltenen Satz aus `fotos` Fotos; `aktiv` ist das Netz, das beim Training aktiv war. */
export type Kennzahlen = { fotos: number; klassisch: Zaehlung; aktiv: (Zaehlung & { id: number }) | null; neu: Zaehlung; test?: boolean };
/** Kopfzeile `x-netz` beim Senden, die Gewichte sind der Körper. */
export type Begleitdaten = { zeit: string; bis: number; kennzahlen: Kennzahlen };
export type Vorschlag = Netzeintrag & { kennzahlen: Kennzahlen };

export const KOPFZEILE = 'x-netz';

/** Wirft bei kaputten Gewichten oder Begleitdaten; die Regel prüft erst regelVerletzt(). */
export function vorschlag(art: NetzArt, gewichte: Uint8Array, kopf: string | undefined, app: string): Vorschlag {
  fromBytes(gewichte);
  const { zeit, bis, kennzahlen } = parseBegleitdaten(kopf);
  return { art, zeit, bis, kennzahlen, app, format: FORMAT, gewichte };
}

function parseBegleitdaten(kopf: string | undefined): Begleitdaten {
  if (!kopf) throw new Error(`header ${KOPFZEILE} missing`);
  const begleitdaten = JSON.parse(kopf);
  const zahl = (value: unknown) => Number.isInteger(value) && (value as number) >= 0;
  const zaehlung = (value: any) => value && ['gelesen', 'richtig', 'falsch', 'stillFalsch'].every((key) => zahl(value[key]));
  const kennzahlen = begleitdaten?.kennzahlen;
  const ok = typeof begleitdaten?.zeit === 'string' && !isNaN(Date.parse(begleitdaten.zeit)) && zahl(begleitdaten.bis)
    && kennzahlen && zahl(kennzahlen.fotos) && zaehlung(kennzahlen.klassisch) && zaehlung(kennzahlen.neu)
    && (kennzahlen.aktiv === null || (zaehlung(kennzahlen.aktiv) && zahl(kennzahlen.aktiv.id)));
  if (!ok) throw new Error(`header ${KOPFZEILE} malformed`);
  return begleitdaten;
}

/** Text für den Nutzer, null bei erfüllter Regel: still falsch nicht mehr und gelesen nicht weniger. Warnt nur, sperrt nicht. */
export function regelVerletzt({ klassisch, aktiv, neu }: Kennzahlen, aktiveId: number | null): string | null {
  if (aktiveId !== null && aktiv?.id !== aktiveId) return 'Gemessen gegen ein anderes Netz als das aktive.';
  const [alt, name] = aktiveId === null ? [klassisch, 'das klassische Lesen'] : [aktiv!, 'das aktive Netz'];
  if (neu.stillFalsch > alt.stillFalsch) return `Mehr still falsch als ${name}: ${neu.stillFalsch} statt ${alt.stillFalsch}.`;
  if (neu.gelesen < alt.gelesen) return `Liest weniger als ${name}: ${neu.gelesen} statt ${alt.gelesen}.`;
  return null;
}

export const zaehlungText = (zaehlung: Zaehlung, fotos: number) => `gelesen ${zaehlung.gelesen} von ${fotos} · still falsch ${zaehlung.stillFalsch}`;
