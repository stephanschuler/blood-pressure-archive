// Worker der Trainingsseite (worker.js): Fotos vorbereiten, Teilschritte des Trainings rechnen.
import { teilschritt } from '../training/training';
import { vorbereiten, type Nachricht } from './lernen';

const scope = self as unknown as { onmessage: (event: MessageEvent<Nachricht>) => void; postMessage(message: unknown): void };
let daten: { patches: Uint8Array; targets: Uint8Array } | null = null;

scope.onmessage = async ({ data: nachricht }) => {
  try {
    if (nachricht.art === 'vorbereiten') scope.postMessage({ ergebnis: vorbereiten(new Uint8Array(await nachricht.jpeg.arrayBuffer())) });
    else if (nachricht.art === 'laden') scope.postMessage({ ergebnis: void (daten = nachricht) });
    else scope.postMessage({ ergebnis: teilschritt(daten!.patches, daten!.targets, nachricht.auftrag) });
  } catch (error) {
    scope.postMessage({ fehler: String(error) });
  }
};
