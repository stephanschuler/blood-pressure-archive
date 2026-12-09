import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ZEICHEN, kopplungscode } from '../trainingsseite/kopplung';

test('Alphabet: 32 Zeichen, genau die Klasse aus Kopplung.kt', () => {
  assert.equal(new Set(ZEICHEN).size, 32);
  const kotlin = Array.from({ length: 128 }, (_, charCode) => String.fromCharCode(charCode)).filter((zeichen) => /[A-HJ-NP-Z2-9]/.test(zeichen));
  assert.equal(kotlin.join(''), [...ZEICHEN].sort().join(''));
});

test('Code: sechs Zeichen aus dem Alphabet, Byte modulo 32', () => {
  assert.equal(kopplungscode((bytes) => bytes.fill(33)), 'BBBBBB');
  assert.equal(kopplungscode((bytes) => (bytes.set([0, 31, 32, 63, 224, 255]), bytes)), 'A9A9A9');
  assert.match(kopplungscode(), /^[A-HJ-NP-Z2-9]{6}$/);
});
