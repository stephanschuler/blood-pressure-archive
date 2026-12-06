/// <reference types="node" />
// node:sqlite mit der Schnittstelle, die src/datenbank.ts von expo-sqlite erwartet.
import { DatabaseSync } from 'node:sqlite';

import type { Param, Sql } from '../src/datenbank';

/** Mit angehängtem Schema fotos wie in der App; fotos: Pfad der Fotodatei. */
export function memoryDb(fotos = ':memory:'): Sql {
  const d = new DatabaseSync(':memory:');
  d.prepare('ATTACH DATABASE ? AS fotos').run(fotos);
  return {
    execSync: (s) => { d.exec(s); },
    runSync: (s, ...p) => d.prepare(s).run(...p),
    getFirstSync: <T>(s: string, ...p: Param[]) => (d.prepare(s).get(...p) as T | undefined) ?? null,
    getAllSync: <T>(s: string, ...p: Param[]) => d.prepare(s).all(...p) as T[],
    withTransactionSync: (task) => {
      d.exec('BEGIN');
      try { task(); d.exec('COMMIT'); } catch (e) { d.exec('ROLLBACK'); throw e; }
    },
  };
}
