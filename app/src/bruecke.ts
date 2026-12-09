// Anfragen aus dem Lern-Modus-Server an Routen in JS verteilen; ohne react-native, damit Node es testet.
import type { Anfrage, Antwort } from '../modules/lernmodus';

export type { Anfrage, Antwort };

/** `json` wird serialisiert; `datei` als `file://`-URI streamt Kotlin, bei `temporaer` löscht es sie danach. */
export type Ergebnis = { status: number; json?: unknown; datei?: string; temporaer?: boolean };

/** `path` muss den ganzen Pfad treffen; Gruppen kommen als `treffer`. */
export type Route = { method: string; path: RegExp; handle: (anfrage: Anfrage, treffer: RegExpExecArray) => Ergebnis | Promise<Ergebnis> };

export async function beantworten(routen: Route[], anfrage: Anfrage): Promise<Antwort> {
  const passend = routen.flatMap((route) => {
    const treffer = route.path.exec(anfrage.path);
    return treffer?.[0] === anfrage.path ? [{ route, treffer }] : [];
  });
  const gefunden = passend.find(({ route }) => route.method === anfrage.method);
  if (!gefunden) return passend.length ? fehler(405, 'Method not allowed') : fehler(404, 'Not found');
  try {
    const { status, json, datei, temporaer } = await gefunden.route.handle(anfrage, gefunden.treffer);
    if (datei !== undefined) return temporaer ? { status, datei, temporaer } : { status, datei };
    return json !== undefined ? { status, json: JSON.stringify(json) } : { status };
  } catch (error) {
    console.error(`${anfrage.method} ${anfrage.path} failed`, error);
    return fehler(500, error instanceof Error ? error.message : String(error));
  }
}

const fehler = (status: number, text: string): Antwort => ({ status, json: JSON.stringify({ fehler: text }) });
