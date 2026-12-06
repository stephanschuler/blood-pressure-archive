import { NativeModule, requireNativeModule } from 'expo';

/** `adresse` als „IP:Port“ im WLAN; `null` heißt aus. */
export type Zustand = { adresse: string | null };

/** Header-Namen klein geschrieben; `datei` ist der Körper als `file://`-URI, gelöscht nach der Antwort. */
export type Anfrage = { id: string; method: string; path: string; query: string | null; headers: Record<string, string>; datei: string | null };

/** `json` als Text, sonst `datei` als `file://`-URI, bei `temporaer` danach gelöscht; beides fehlt: leerer Körper. */
export type Antwort = { status: number; json?: string; datei?: string; temporaer?: boolean };

/** Code, den der Browser zeigt; `null`: Kopplung beendet (beantwortet, Zeitlimit 60 s, Modus aus). */
export type Kopplung = { code: string | null };

declare class Lernmodus extends NativeModule<{ onZustand(zustand: Zustand): void; onAnfrage(anfrage: Anfrage): void; onKopplung(kopplung: Kopplung): void }> {
  adresse(): string | null;
  /** Anfang des SHA-256-Fingerabdrucks des Zertifikats, Schreibweise wie Chromes Zertifikatsansicht: `"AB 12 …"`. */
  fingerabdruck(): string;
  start(): Promise<string>;
  stop(): void;
  /** Ohne Aufruf wartet die Anfrage bis zum Zeitlimit in Kotlin (120 s). */
  antworten(id: string, antwort: Antwort): void;
  /** Zeit-Tags für exifTime() (src/exif.ts); fehlende Tags fehlen. */
  exif(datei: string): Record<string, string>;
  /** Gilt nur für die offene Kopplung mit diesem Code. */
  koppeln(code: string, bestaetigt: boolean): void;
}

export default requireNativeModule<Lernmodus>('Lernmodus');
