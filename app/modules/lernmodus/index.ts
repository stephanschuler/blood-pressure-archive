import { NativeModule, requireNativeModule } from 'expo';

/** `adresse` als „IP:Port“ im WLAN; `null` heißt aus. */
export type Zustand = { adresse: string | null };

declare class Lernmodus extends NativeModule<{ onZustand(zustand: Zustand): void }> {
  adresse(): string | null;
  /** Anfang des SHA-256-Fingerabdrucks des Zertifikats, Schreibweise wie Chromes Zertifikatsansicht: `"AB 12 …"`. */
  fingerabdruck(): string;
  start(): Promise<string>;
  stop(): void;
}

export default requireNativeModule<Lernmodus>('Lernmodus');
