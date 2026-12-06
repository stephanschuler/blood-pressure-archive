import { NativeModule, requireNativeModule } from 'expo';

/** `adresse` als „IP:Port“ im WLAN; `null` heißt aus. */
export type Zustand = { adresse: string | null };

/** Header-Namen klein geschrieben; `datei` ist der Körper als `file://`-URI, gelöscht nach der Antwort. */
export type Anfrage = { id: string; method: string; path: string; query: string | null; headers: Record<string, string>; datei: string | null };

/** `json` als Text, sonst `datei` als `file://`-URI; beides fehlt: leerer Körper. */
export type Antwort = { status: number; json?: string; datei?: string };

declare class Lernmodus extends NativeModule<{ onZustand(zustand: Zustand): void; onAnfrage(anfrage: Anfrage): void }> {
  adresse(): string | null;
  /** Anfang des SHA-256-Fingerabdrucks des Zertifikats, Schreibweise wie Chromes Zertifikatsansicht: `"AB 12 …"`. */
  fingerabdruck(): string;
  start(): Promise<string>;
  stop(): void;
  /** Ohne Aufruf wartet die Anfrage bis zum Zeitlimit in Kotlin (120 s). */
  antworten(id: string, antwort: Antwort): void;
}

export default requireNativeModule<Lernmodus>('Lernmodus');
