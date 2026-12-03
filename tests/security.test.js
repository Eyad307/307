// Regression tests for input handling hardening.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCookies, safeDecode } from '../src/auth.js';

test('safeDecode returns null for malformed percent-encoding instead of throwing', () => {
  assert.equal(safeDecode('%ZZ'), null);
  assert.equal(safeDecode('%E0%A4%A'), null);
  assert.equal(safeDecode('abc%20def'), 'abc def');
});

test('parseCookies tolerates malformed cookie values', () => {
  const c = parseCookies('x3o7a_session=%ZZ; other=ok');
  assert.equal(c.x3o7a_session, null);
  assert.equal(c.other, 'ok');
});
