/** Eintrag aus `GET /fotos/index`; `size` = Bytes des JPEG. */
export type Foto = { id: number; zeit: string; sys: number | null; dia: number | null; puls: number | null; size: number };

/** JPEG je Foto-`id`; in der Seite OPFS (`opfs()`), im Test ein Map. */
export type Ablage = {
  ids(): Promise<number[]>;
  schreiben(id: number, jpeg: Blob): Promise<void>;
  loeschen(id: number): Promise<void>;
  lesen(id: number): Promise<Blob>;
};

export type Abgleich = { index: Foto[]; geladen: number; bytes: number; entfernt: number };

/**
 * Bringt die Ablage auf den Stand des Handys: holt fehlende Fotos stapelweise, wirft Fotos hinaus, die das
 * Handy nicht mehr hat. Liegt alles schon da, kostet es nur den Index.
 */
export async function abgleichen(holen: typeof fetch, ablage: Ablage, fortschritt?: (geladen: number, gesamt: number) => void): Promise<Abgleich> {
  const index: Foto[] = await (await abrufen(holen, '/fotos/index')).json();
  const fotos = new Map(index.map((foto) => [foto.id, foto]));
  const vorhanden = new Set(await ablage.ids());
  let entfernt = 0;
  for (const id of vorhanden) {
    if (!fotos.has(id)) {
      await ablage.loeschen(id);
      entfernt++;
    }
  }
  const fehlend = new Set(index.filter((foto) => !vorhanden.has(foto.id)).map((foto) => foto.id));
  const gesamt = fehlend.size;
  let bytes = 0;
  while (fehlend.size) {
    const pfad = `/fotos/batch?ab=${Math.min(...fehlend)}`;
    // Die Typen von react-native überdecken FormData des DOM; zur Laufzeit ist es das des Browsers.
    const teile = (await (await abrufen(holen, pfad)).formData()) as unknown as Pick<globalThis.FormData, 'get'>;
    const vorher = fehlend.size;
    for (const id of [...fehlend]) {
      const jpeg = teile.get(String(id));
      if (jpeg === null) continue;
      if (typeof jpeg === 'string') throw new Error(`${pfad}: part ${id} arrived as text`);
      const { size } = fotos.get(id)!;
      if (jpeg.size !== size) throw new Error(`${pfad}: photo ${id} has ${jpeg.size} bytes, index says ${size}`);
      await ablage.schreiben(id, jpeg);
      fehlend.delete(id);
      bytes += jpeg.size;
    }
    // Sonst fragte die Schleife ewig nach demselben Stapel.
    if (fehlend.size === vorher) throw new Error(`${pfad}: no missing photo in batch`);
    fortschritt?.(gesamt - fehlend.size, gesamt);
  }
  return { index, geladen: gesamt, bytes, entfernt };
}

/** Wirft bei jedem Status außer 200. */
export async function abrufen(holen: typeof fetch, pfad: string) {
  const response = await holen(pfad);
  if (response.status !== 200) throw new Error(`${pfad}: HTTP ${response.status}`);
  return response;
}

/** Kein HTTP-Cache, keine Service Worker auf der Ausnahme fürs Zertifikat: deshalb OPFS. */
export async function opfs(): Promise<Ablage> {
  const ordner = await (await navigator.storage.getDirectory()).getDirectoryHandle('fotos', { create: true });
  return {
    async ids() {
      const ids: number[] = [];
      for await (const name of ordner.keys()) if (/^\d+$/.test(name)) ids.push(Number(name));
      return ids;
    },
    async schreiben(id, jpeg) {
      const datei = await (await ordner.getFileHandle(String(id), { create: true })).createWritable();
      await datei.write(jpeg);
      await datei.close();
    },
    loeschen: (id) => ordner.removeEntry(String(id)),
    lesen: async (id) => (await ordner.getFileHandle(String(id))).getFile(),
  };
}
