import { describe, expect, it } from 'vitest';

import { normalizePostalCode, postalCodeProblem } from '../src/shared/addresses/postal-code.js';

describe('Canadian postal codes', () => {
  it.each([
    ['V6K 1A1', 'V6K 1A1'],
    ['v6k1a1', 'V6K 1A1'],
    ['  v6K   1a1 ', 'V6K 1A1'],
    ['V6 K1 A1', 'V6K 1A1'],
  ])('writes %j as %s', (text, code) => {
    expect(normalizePostalCode(text)).toBe(code);
  });

  it.each(['ABC', 'V6K', 'V6K 1A', 'V6K 1A11', '98101', '', 'D6K 1A1', 'V6O 1A1', 'V6K-1A1'])(
    'refuses %j',
    (text) => {
      expect(normalizePostalCode(text)).toBeNull();
      expect(postalCodeProblem(text, 'BC')).toContain('isn’t a Canadian postal code');
    },
  );

  it.each([
    ['V6K 1A1', 'BC'],
    ['V6K 1A1', 'b.c.'],
    ['v6k1a1', 'British Columbia'],
    ['M5V 2T6', 'Ontario'],
    ['H2X 1Y4', 'Québec'],
    ['X0A 0H0', 'NU'],
    ['X1A 1A1', 'NT'],
    // The province is free text: one we don't recognise is left alone.
    ['V6K 1A1', 'Lower Mainland'],
  ])('accepts %s in %s', (code, province) => {
    expect(postalCodeProblem(code, province)).toBeNull();
  });

  it('names the province a code belongs to when it differs from the one given', () => {
    expect(postalCodeProblem('m5v2t6', 'BC')).toBe(
      'M5V 2T6 is a postal code in ON, but the province is BC. Check both.',
    );
    expect(postalCodeProblem('X0A 0H0', 'BC')).toContain('in NT or NU');
  });
});
