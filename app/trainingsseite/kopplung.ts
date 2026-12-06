// Ohne 0/O und 1/I; 32 Zeichen, damit jedes Zufallsbyte gleich wahrscheinlich auf eines fällt.
// Kotlin prüft dasselbe Alphabet (KOPPLUNG in Kopplung.kt).
export const ZEICHEN = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function kopplungscode(zufall: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)) {
  return Array.from(zufall(new Uint8Array(6)), (byte) => ZEICHEN[byte % ZEICHEN.length]).join('');
}
