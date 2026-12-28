import assert from 'node:assert/strict';
import test from 'node:test';
import { isValidEan13, renderEan13Svg } from '../assets/js/barcode-labels.mjs';

test('accepts a known EAN-13 code and renders the 95-module symbol', () => {
  const code = '4006381333931';
  assert.equal(isValidEan13(code), true);
  const svg = renderEan13Svg(code);
  assert.match(svg, /aria-label="Código EAN-13 4006381333931"/);
  assert.equal((svg.match(/<rect /g) || []).length > 20, true);
});

test('rejects invalid check digits, lengths, and non-numeric values', () => {
  assert.equal(isValidEan13('4006381333932'), false);
  assert.equal(isValidEan13('400638133393'), false);
  assert.equal(isValidEan13('40063813339A1'), false);
  assert.throws(() => renderEan13Svg('4006381333932'), /EAN-13 válido/);
});
