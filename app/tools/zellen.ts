/// <reference types="node" />
// Ziffernfelder je Foto aus dem Display über die Taste nach <ziel>/<datei>.bin, leer ohne Display.
// Aufruf: npx tsx tools/zellen.ts <ordner> <teil> <teile> <ziel>
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { viaButton } from '../src/erkennung/display';
import { decodeJpeg } from '../src/erkennung/image';
import { cells } from '../src/erkennung/ziffernleser';

const [directory, part, parts, targetDirectory] = process.argv.slice(2);
for (const file of readdirSync(directory).filter((name) => name.toLowerCase().endsWith('.jpg')).sort()
  .filter((_, i) => i % Number(parts) === Number(part))) {
  const display = viaButton(decodeJpeg(readFileSync(`${directory}/${file}`)));
  writeFileSync(`${targetDirectory}/${file}.bin`, display ? cells(display) : new Uint8Array(0));
}
